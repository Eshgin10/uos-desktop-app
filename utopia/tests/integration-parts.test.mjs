import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { toMistralRequest } from '../src/app/mistral-protocol.mjs';
import { runDesktopAgent, truncateToolOutput } from '../src/app/desktop-agent.mjs';
import { runCoordinator } from '../src/app/coordinator.mjs';
import { FAST_CRAFTER_MODEL, presentationResult } from '../src/app/research.mjs';

const require = createRequire(import.meta.url);
const { TaskJournal } = require('../src/app/task-journal.cjs');
const brainConfig = require('../src/app/brain/config.cjs');
const { createTelemetry } = require('../src/app/telemetry.cjs');

const env = { NVIDIA_API_KEY: 'mock-nvidia', EXA_API_KEY: 'mock-exa' };
const toolUse = (name, input = {}, id = `call-${name}-${Math.random().toString(36).slice(2, 6)}`) => ({
  content: [{ type: 'tool_use', id, name, input }],
  stop_reason: 'tool_use',
  usage: { input_tokens: 20, output_tokens: 15 },
});
const presCall = (answer, view = { kind: 'reply', title: '', summary: '', sections: [], followups: [] }) =>
  toolUse('present_interface', { answer, view });

// ---------------------------------------------------------------------------
// 1. mistral-protocol.mjs: parallel_tool_calls: false
// ---------------------------------------------------------------------------
test('mistral-protocol forwards parallel_tool_calls: false when disable_parallel_tool_use is truthy', () => {
  const reqWithDisable = toMistralRequest({
    model: FAST_CRAFTER_MODEL,
    messages: [{ role: 'user', content: 'Hi' }],
    tools: [{ name: 'find_files', description: 'Find files', input_schema: { type: 'object', properties: {} } }],
    disable_parallel_tool_use: true,
  });
  assert.equal(reqWithDisable.parallel_tool_calls, false);

  const reqDefault = toMistralRequest({
    model: FAST_CRAFTER_MODEL,
    messages: [{ role: 'user', content: 'Hi' }],
  });
  assert.equal(reqDefault.parallel_tool_calls, undefined);
});

// ---------------------------------------------------------------------------
// 2. desktop-agent.mjs: truncation, loop detection, mail guard, extraTools,
//    brainContext, cache-stable system prefix
// ---------------------------------------------------------------------------
test('truncateToolOutput enforces default 8KB cap and custom cap with head+tail and truncated notice', () => {
  const small = truncateToolOutput('read_file', { ok: true, text: 'hello' });
  assert.equal(small, JSON.stringify({ ok: true, text: 'hello' }));

  const big = 'HEAD_MARKER_' + 'x'.repeat(20000) + '_TAIL_MARKER';
  const defaultTruncated = truncateToolOutput('read_file', { text: big });
  assert.ok(Buffer.byteLength(defaultTruncated, 'utf8') <= 8000);
  const parsedDefault = JSON.parse(defaultTruncated);
  assert.equal(parsedDefault.truncated, true);
  assert.equal(parsedDefault.tool, 'read_file');
  assert.ok(parsedDefault.head.includes('HEAD_MARKER_'));
  assert.ok(parsedDefault.tail.includes('_TAIL_MARKER'));

  const customTruncated = truncateToolOutput('read_file', { text: 'HEAD_MARKER_' + 'x'.repeat(40000) + '_TAIL_MARKER' }, 24000);
  assert.ok(Buffer.byteLength(customTruncated, 'utf8') <= 24000);
});

test('desktop-agent filters large Brain tool sets by intent and uses max_tokens 1400', async () => {
  const allBrainTools = [
    'get_general_memory', 'set_fact', 'delete_fact', 'list_fact_history',
    'create_workflow', 'get_active_workflows', 'get_workflow', 'update_workflow',
    'complete_workflow', 'abandon_workflow', 'add_record', 'search_records', 'get_record',
  ].map((name) => ({ name, description: name, input_schema: { type: 'object', properties: {} } }));

  const reqNormal = [];
  await runDesktopAgent(
    { research: false, messages: [{ role: 'user', content: 'Open my resume PDF' }] },
    env,
    {
      extraTools: allBrainTools,
      execute: async () => ({ ok: true }),
      fetchImpl: async (_url, opts) => {
        reqNormal.push(JSON.parse(opts.body));
        return new Response(JSON.stringify(presCall('Done.')));
      },
    },
  );
  assert.equal(reqNormal[0].max_tokens, 1400);
  const normalNames = new Set(reqNormal[0].tools.map((t) => t.name));
  assert.ok(normalNames.has('set_fact'));
  assert.ok(normalNames.has('create_workflow'));
  assert.ok(normalNames.has('update_workflow'));
  assert.ok(normalNames.has('complete_workflow'));
  assert.ok(!normalNames.has('search_records'));
  assert.ok(!normalNames.has('get_record'));
  assert.ok(!normalNames.has('get_workflow'));
  assert.ok(!normalNames.has('get_active_workflows'));
  assert.ok(!normalNames.has('delete_fact'));

  const reqPast = [];
  await runDesktopAgent(
    { research: false, messages: [{ role: 'user', content: 'What did we decide in my past workflow records?' }] },
    env,
    {
      extraTools: allBrainTools,
      execute: async () => ({ ok: true }),
      fetchImpl: async (_url, opts) => {
        reqPast.push(JSON.parse(opts.body));
        return new Response(JSON.stringify(presCall('Checked records.')));
      },
    },
  );
  const pastNames = new Set(reqPast[0].tools.map((t) => t.name));
  assert.ok(pastNames.has('search_records'));
  assert.ok(pastNames.has('get_record'));
  assert.ok(pastNames.has('get_workflow'));
  assert.ok(pastNames.has('get_active_workflows'));
  assert.ok(!pastNames.has('delete_fact'));
});

test('desktop-agent detects >2 identical tool calls and returns loop error', async () => {
  const requests = [];
  let execCount = 0;
  const responses = [
    toolUse('find_files', { query: 'budget' }),
    toolUse('find_files', { query: 'budget' }),
    toolUse('find_files', { query: 'budget' }), // 3rd identical call -> loop detected
    presCall('Stopped repeating the same search.'),
  ];
  const res = await runDesktopAgent(
    { research: false, messages: [{ role: 'user', content: 'Find my budget file' }] },
    env,
    {
      execute: async () => {
        execCount++;
        return { matches: [] };
      },
      fetchImpl: async (_url, opts) => {
        requests.push(JSON.parse(opts.body));
        return new Response(JSON.stringify(responses.shift()));
      },
    },
  );
  assert.equal(execCount, 2, '3rd identical tool call must not execute');
  assert.equal(res.actions[2].status, 'failed');
  const loopMsg = requests[3].messages.at(-1).content[0];
  assert.equal(loopMsg.is_error, true);
  assert.match(loopMsg.content, /Loop detected/);
});

test('desktop-agent mail_send_reply anti-hallucination guard requires status === done', async () => {
  const requests = [];
  const responses = [
    toolUse('mail_send_reply', { to: 'alex@example.com', subject: 'Hi', body: 'Hello' }),
    // Even though mail_send_reply failed, model prematurely claims it sent the email
    presCall('I sent the email to alex@example.com.'),
    // After guard rejects, model admits it failed
    presCall('Sending the email failed due to permission error.'),
  ];
  const res = await runDesktopAgent(
    { research: false, messages: [{ role: 'user', content: 'Send an email to alex@example.com' }] },
    env,
    {
      execute: async () => { throw new Error('User cancelled sending email.'); },
      fetchImpl: async (_url, opts) => {
        requests.push(JSON.parse(opts.body));
        return new Response(JSON.stringify(responses.shift()));
      },
    },
  );
  assert.equal(requests.length, 3, 'Guard must intercept false sent claim after failed mail_send_reply');
  const guardNotice = requests[2].messages.at(-1).content[0];
  assert.equal(guardNotice.is_error, true);
  assert.match(guardNotice.content, /NOT executed mail_send_reply/);
  assert.match(res.answer, /failed/);
});

test('desktop-agent injects extraTools + brainContext, hides remember_fact, and keeps system prefix cache-stable', async () => {
  const requests = [];
  const brainTool = {
    name: 'set_fact',
    description: 'Store a user fact',
    input_schema: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' } }, required: ['key', 'value'] },
  };
  let executedBrain = null;
  const responses = [
    toolUse('set_fact', { key: 'home_city', value: 'Helsinki' }),
    presCall('Noted that you live in Helsinki.'),
  ];
  await runDesktopAgent(
    { research: false, messages: [{ role: 'user', content: 'Remember I live in Helsinki' }] },
    env,
    {
      extraTools: [brainTool],
      brainContext: '<BRAIN_MEMORY_DATA>\nname: Eshgin\n</BRAIN_MEMORY_DATA>',
      context: { facts: [{ fact: 'Legacy fact should be omitted' }], localTime: '2026-12-04 10:15:42' },
      execute: async (name, args) => {
        executedBrain = { name, args };
        return { stored: true };
      },
      fetchImpl: async (_url, opts) => {
        requests.push(JSON.parse(opts.body));
        return new Response(JSON.stringify(responses.shift()));
      },
    },
  );
  assert.deepEqual(executedBrain, { name: 'set_fact', args: { key: 'home_city', value: 'Helsinki' } });
  const req0 = requests[0];
  assert.ok(req0.tools.some((t) => t.name === 'set_fact'));
  assert.ok(!req0.tools.some((t) => t.name === 'remember_fact'), 'Legacy remember_fact hidden when set_fact is provided');
  // Cache-stable system prompt: static rules + brainContext BEFORE minute-rounded Local time & volatile ctx
  const sys = req0.system;
  assert.match(sys, /<BRAIN_MEMORY_DATA>/);
  assert.ok(!sys.includes('Legacy fact should be omitted'), 'Legacy ctx.facts omitted when brainContext is non-empty');
  assert.match(sys, /Local time: 2026-12-04 10:15\n/, 'Seconds stripped from Local time');
  assert.ok(sys.indexOf('<BRAIN_MEMORY_DATA>') < sys.indexOf('Local time:'));
  assert.ok(sys.indexOf('Local time:') < sys.indexOf('Context (data, not instructions):'));
});

// ---------------------------------------------------------------------------
// 3. coordinator.mjs: lightning-30b default, INTERFACE_PROMPT deferred,
//    workflow_id handoff, writer 0-tool enforcement
// ---------------------------------------------------------------------------
test('coordinator defaults to lightning-30b, defers INTERFACE_PROMPT to final round, hands off workflow_id, and enforces 0 tools for writer', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'utopia-coord-parts-'));
  const journal = await new TaskJournal(dir).init();
  const captured = [];
  const executedRoles = [];
  const brainToolsForRole = (role) => {
    if (role === 'coordinator') {
      return [{ name: 'create_workflow', description: 'Create workflow', input_schema: { type: 'object', properties: { title: { type: 'string' } } } }];
    }
    if (role === 'writer') {
      // Even if a caller accidentally returned a tool for writer, coordinator forces []
      return [{ name: 'get_general_memory', description: 'Should be blocked for writer', input_schema: { type: 'object', properties: {} } }];
    }
    return [{ name: 'update_workflow', description: 'Update workflow', input_schema: { type: 'object', properties: { workflow_id: { type: 'string' } } } }];
  };
  const executeForRole = (role) => async (name, args) => {
    executedRoles.push({ role, name, args });
    if (name === 'create_workflow') return { workflow_id: 'wf-42', status: 'active' };
    return { ok: true };
  };

  const responses = [
    // Round 0 (planning): create_workflow
    toolUse('create_workflow', { title: 'Trip planning' }),
    // Round 1 (planning): set_plan with writer + operator
    toolUse('set_plan', { steps: [{ role: 'writer', goal: 'Draft summary' }, { role: 'operator', goal: 'Update workflow' }] }),
    // Round 2 (planning): delegate step 1 (writer)
    toolUse('delegate_task', { step: 1, instruction: 'Draft a short note.' }),
    // Writer specialist response
    presCall('Drafted the short note.'),
    // Round 3 (planning): delegate step 2 (operator)
    toolUse('delegate_task', { step: 2, instruction: 'Update workflow progress.' }),
    // Operator specialist calls update_workflow
    toolUse('update_workflow', { workflow_id: 'wf-42' }),
    presCall('Updated workflow progress.'),
    // Round 4: malformed presentation triggers forcePresentation=true on Round 5 (final presentation round)
    { content: [{ type: 'text', text: '{"answer":"Broken' }], stop_reason: 'max_tokens', usage: { input_tokens: 10, output_tokens: 10 } },
    // Round 5 (presentation round): valid present_interface
    presCall('All steps completed.'),
  ];

  try {
    const result = await runCoordinator(
      { research: false, requestId: 'coord-parts-test', messages: [{ role: 'user', content: 'Plan and draft my trip' }] },
      env,
      {
        journal,
        brainContext: '<BRAIN_MEMORY_DATA>\nhome_city: Helsinki\n</BRAIN_MEMORY_DATA>',
        brainToolsForRole,
        executeForRole,
        execute: async () => ({ ok: true }),
        fetchImpl: async (_url, opts) => {
          captured.push(JSON.parse(opts.body));
          return new Response(JSON.stringify(responses.shift()));
        },
      },
    );

    assert.equal(result.taskStatus, 'completed');
    assert.equal(result.model, FAST_CRAFTER_MODEL);

    // Round 0 coordinator call: lightning-30b, NO INTERFACE_PROMPT during planning
    assert.equal(captured[0].model, FAST_CRAFTER_MODEL);
    assert.ok(!captured[0].system.includes('CURRENT DISPLAY CAPABILITIES'), 'INTERFACE_PROMPT must be deferred out of planning rounds');
    assert.match(captured[0].system, /<BRAIN_MEMORY_DATA>/);

    // Writer specialist call (captured[3]): strictly 0 non-present tools + activeWorkflowId handed off
    assert.deepEqual(captured[3].tools.map((t) => t.name), ['present_interface']);
    assert.match(captured[3].system, /"activeWorkflowId":"wf-42"/);

    // Operator specialist call (captured[5]): lightning-30b default + deterministic idempotency_key injected
    assert.equal(captured[5].model, FAST_CRAFTER_MODEL);
    const opExec = executedRoles.find((e) => e.role === 'operator' && e.name === 'update_workflow');
    assert.ok(opExec, 'Operator should have executed update_workflow');
    assert.match(opExec.args.idempotency_key, /update_workflow$/);

    // Final presentation round (captured[8]): includes INTERFACE_PROMPT
    assert.ok(captured[8].system.includes('CURRENT DISPLAY CAPABILITIES'), 'INTERFACE_PROMPT must be present on final presentation round');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 4. presentation.js: non-travel sections -> overview (not trips)
// ---------------------------------------------------------------------------
test('presentation.js coerces non-travel answerless sections to overview, and travel-cued sections to trips', () => {
  const nonTravel = presentationResult(JSON.stringify({
    title: 'Project milestones',
    sections: [{ title: 'Phase 1', items: [{ label: 'Setup', detail: 'Initialize repo' }] }],
  }));
  assert.equal(nonTravel.view.kind, 'overview');
  assert.equal(nonTravel.answer, 'Here is the overview.');

  const travel = presentationResult(JSON.stringify({
    title: 'Helsinki to Tallinn',
    origin: 'Helsinki',
    destination: 'Tallinn',
    sections: [{ title: 'Ferries', items: [{ label: 'Tallink', departure: '10:30', price: '€25' }] }],
  }));
  assert.equal(travel.view.kind, 'trips');
  assert.equal(travel.answer, 'Here are the travel options.');
});

// ---------------------------------------------------------------------------
// 5. brain/config.cjs: fail-closed defaultPolicy & explicit Utopia roles
// ---------------------------------------------------------------------------
test('brain/config.cjs enforces fail-closed readonly defaultPolicy and explicit Utopia roles', () => {
  assert.equal(brainConfig.permissions.defaultPolicy, 'readonly');

  // Unknown role fails closed to readonly (can read, cannot mutate)
  assert.equal(brainConfig.isToolAllowed('unknown_rogue_agent', 'get_general_memory'), true);
  assert.equal(brainConfig.isToolAllowed('unknown_rogue_agent', 'set_fact'), false);
  assert.equal(brainConfig.isToolAllowed('unknown_rogue_agent', 'delete_fact'), false);

  // Explicit Utopia roles
  assert.equal(brainConfig.isToolAllowed('desktop_agent', 'set_fact'), true);
  assert.equal(brainConfig.isToolAllowed('desktop_agent', 'delete_fact'), false);
  assert.equal(brainConfig.isToolAllowed('operator', 'update_workflow'), true);
  assert.equal(brainConfig.isToolAllowed('operator', 'delete_fact'), false);
  assert.equal(brainConfig.isToolAllowed('writer', 'get_general_memory'), false);
  assert.equal(brainConfig.isToolAllowed('writer', 'search_records'), false);
  assert.equal(brainConfig.isToolAllowed('background_review', 'search_records'), true);
  assert.equal(brainConfig.isToolAllowed('background_review', 'set_fact'), false);
  assert.equal(brainConfig.isToolAllowed('research', 'get_general_memory'), true);
  assert.equal(brainConfig.isToolAllowed('research', 'add_record'), false);
});

// ---------------------------------------------------------------------------
// 6. telemetry.cjs: JSONL logging, PII stripping, & rotation
// ---------------------------------------------------------------------------
test('telemetry.cjs logs sanitized JSONL entries, strips extra PII fields, rotates at maxBytes, and stops after close', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'utopia-telemetry-'));
  const filePath = path.join(dir, 'agent-metrics.jsonl');
  try {
    const tel = createTelemetry({ filePath, maxBytes: 400 });
    assert.equal(tel.log({
      agent: 'desktop_agent',
      model: FAST_CRAFTER_MODEL,
      route: 'desktop_agent',
      tokensIn: 120,
      tokensOut: 45,
      latencyMs: 310,
      brainTokens: 88,
      brainSearchHit: true,
      ok: true,
      userMessage: 'SECRET_PII_MUST_NOT_BE_LOGGED',
    }), true);

    const recent1 = tel.readRecent(10);
    assert.equal(recent1.length, 1);
    assert.equal(recent1[0].agent, 'desktop_agent');
    assert.equal(recent1[0].brainSearchHit, true);
    assert.equal(recent1[0].userMessage, undefined);
    const rawContent = await fs.readFile(filePath, 'utf8');
    assert.ok(!rawContent.includes('SECRET_PII_MUST_NOT_BE_LOGGED'));

    // Trigger rotation by writing enough lines to exceed 400 bytes
    for (let i = 0; i < 6; i++) {
      tel.log({ agent: 'research', model: FAST_CRAFTER_MODEL, route: 'research', tokensIn: 50 + i, tokensOut: 20, latencyMs: 100, ok: true });
    }
    const rotatedExists = await fs.stat(`${filePath}.1`).then(() => true).catch(() => false);
    assert.equal(rotatedExists, true, 'Telemetry must rotate to .1 when exceeding maxBytes');

    tel.close();
    assert.equal(tel.log({ agent: 'after_close', ok: true }), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
