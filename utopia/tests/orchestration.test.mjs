import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/app/presentation.js';
import {
  answerChat,
  ROUTER_MODEL,
  FAST_CRAFTER_MODEL,
  DEEP_CRAFTER_MODEL,
} from '../src/app/research.mjs';

test('presentation parser coerces numeric strings in chart series and preserves stats', () => {
  const raw = JSON.stringify({
    answer: 'Warmwind grew quickly across key metrics.',
    view: {
      kind: 'chart',
      title: 'Q1 Sales',
      summary: 'Units sold by fruit.',
      unit: 'units',
      stats: [
        { value: '€450K', label: 'ARR', meta: 'Aug 2026' },
        { value: '90,000', label: 'Registrations' },
        { value: '€1.5M', label: 'Seed Round' },
        { value: '10,000', label: 'Target Users' },
        { value: 'ignored', label: 'Fifth item capped' },
      ],
      series: [
        { label: 'Apples', value: '45' },
        { label: 'Bananas', value: '€30' },
        { label: 'Cherries', value: '1,200' },
        { label: 'Bad', value: 'not-a-number' },
      ],
      sections: [],
      followups: ['Compare Q2'],
    },
  });
  const parsed = globalThis.UtopiaPresentation.parse(raw);
  assert.equal(parsed.view?.kind, 'chart');
  assert.equal(parsed.view.series.length, 3);
  assert.deepEqual(
    parsed.view.series.map(s => [s.label, s.value]),
    [['Apples', 45], ['Bananas', 30], ['Cherries', 1200]],
  );
  assert.equal(parsed.view.stats?.length, 4);
  assert.deepEqual(parsed.view.stats[0], { value: '€450K', label: 'ARR', meta: 'Aug 2026' });
});

const ENV = { NVIDIA_API_KEY: 'managed-by-utopia', EXA_API_KEY: 'managed-by-utopia' };

test('orchestrator takes direct_reply fast path on greetings using only ROUTER_MODEL', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url: String(url), model: body.model, toolChoice: body.tool_choice });
    return Response.json({
      content: [{
        type: 'tool_use',
        id: 'route-1',
        name: 'route_request',
        input: {
          mode: 'direct_reply',
          directAnswer: 'Hi there! What can I help you with today?',
          needsSearch: false,
          layout: 'reply',
          numbersFirst: false,
          layoutBrief: 'Brief greeting.',
        },
      }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 10, output_tokens: 15 },
    });
  };
  const res = await answerChat(
    { research: true, messages: [{ role: 'user', content: 'Hi!' }] },
    ENV,
    { fetchImpl },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, ROUTER_MODEL);
  assert.equal(res.research, false);
  assert.equal(res.view?.kind, 'reply');
  assert.match(res.answer, /Hi there/);
});

test('orchestrator routes everyday chart to FAST_CRAFTER_MODEL via present_interface', async () => {
  const models = [];
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    models.push(body.model);
    if (models.length === 1) {
      return Response.json({
        content: [{
          type: 'tool_use',
          id: 'route-2',
          name: 'route_request',
          input: {
            mode: 'visual_fast',
            needsSearch: false,
            layout: 'chart',
            numbersFirst: true,
            layoutBrief: 'Draw a bar chart of Q1 fruit sales.',
          },
        }],
        stop_reason: 'tool_use',
        usage: { input_tokens: 10, output_tokens: 20 },
      });
    }
    return Response.json({
      content: [{
        type: 'tool_use',
        id: 'pres-2',
        name: 'present_interface',
        input: {
          answer: 'Cherries led Q1 sales at 60 units.',
          view: {
            kind: 'chart',
            title: 'Q1 Sales',
            summary: 'Fruit sales comparison.',
            unit: 'units',
            series: [
              { label: 'Apples', value: 45 },
              { label: 'Bananas', value: 30 },
              { label: 'Cherries', value: 60 },
            ],
            sections: [],
            followups: ['Compare Q2'],
          },
        },
      }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 30, output_tokens: 40 },
    });
  };
  const res = await answerChat(
    { research: true, messages: [{ role: 'user', content: 'Chart Q1 sales: Apples 45, Bananas 30, Cherries 60' }] },
    ENV,
    { fetchImpl },
  );
  assert.deepEqual(models, [ROUTER_MODEL, FAST_CRAFTER_MODEL]);
  assert.equal(res.view?.kind, 'chart');
  assert.equal(res.view.series.length, 3);
});

test('orchestrator searches Exa and routes deep synthesis to DEEP_CRAFTER_MODEL', async () => {
  const trace = [];
  const fetchImpl = async (url, opts) => {
    const u = String(url);
    const body = JSON.parse(opts.body);
    if (u.includes('api.exa.ai')) {
      trace.push('exa');
      return Response.json({
        results: [{ title: 'Warmwind Growth', url: 'https://warmwind.example/news', highlights: ['€450,000 ARR and 90,000 registrations'] }],
        reranked: true,
      });
    }
    trace.push(body.model);
    if (trace.length === 1) {
      return Response.json({
        content: [{
          type: 'tool_use',
          id: 'route-3',
          name: 'route_request',
          input: {
            mode: 'visual_deep',
            needsSearch: true,
            searchQuery: 'Warmwind funding ARR users 2026',
            searchObjective: 'Find Warmwind funding, ARR, and user counts',
            layout: 'research',
            numbersFirst: true,
            layoutBrief: 'Lead with KPI stats for ARR, funding, and registrations.',
          },
        }],
        stop_reason: 'tool_use',
        usage: { input_tokens: 15, output_tokens: 25 },
      });
    }
    return Response.json({
      content: [{
        type: 'tool_use',
        id: 'pres-3',
        name: 'present_interface',
        input: {
          answer: 'Warmwind reached €450K ARR with 90,000 registrations.',
          view: {
            kind: 'research',
            title: 'Warmwind Overview',
            summary: 'Key traction and funding milestones.',
            stats: [
              { value: '€450K', label: 'ARR' },
              { value: '90,000', label: 'Registrations' },
            ],
            sections: [{ title: 'Highlights', items: [{ label: 'Traction', detail: 'Rapid growth in 2026.' }] }],
            followups: ['Compare Warmwind with competitors'],
          },
        },
      }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 40, output_tokens: 50 },
    });
  };
  const res = await answerChat(
    { research: true, messages: [{ role: 'user', content: 'Analyze Warmwind traction and funding' }] },
    ENV,
    { fetchImpl },
  );
  assert.deepEqual(trace, [ROUTER_MODEL, 'exa', DEEP_CRAFTER_MODEL]);
  assert.equal(res.research, true);
  assert.equal(res.sources.length, 1);
  assert.equal(res.view?.stats?.length, 2);
});

test('orchestrator escalates from FAST_CRAFTER_MODEL to DEEP_CRAFTER_MODEL on invalid view', async () => {
  const models = [];
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    models.push(body.model);
    if (models.length === 1) {
      return Response.json({
        content: [{
          type: 'tool_use',
          id: 'route-4',
          name: 'route_request',
          input: { mode: 'visual_fast', needsSearch: false, layout: 'diagram', numbersFirst: false, layoutBrief: 'Draw photosynthesis diagram.' },
        }],
        stop_reason: 'tool_use',
        usage: { input_tokens: 10, output_tokens: 15 },
      });
    }
    if (models.length === 2 || models.length === 3) {
      // Simulate fast crafter (initial + cheap repair) returning broken/empty diagram
      return Response.json({
        content: [{ type: 'tool_use', id: 'bad-4', name: 'present_interface', input: { answer: 'Photosynthesis converts light.', view: { kind: 'diagram', title: 'Photosynthesis', nodes: [], edges: [], sections: [], followups: [] } } }],
        stop_reason: 'tool_use',
        usage: { input_tokens: 20, output_tokens: 20 },
      });
    }
    return Response.json({
      content: [{
        type: 'tool_use',
        id: 'good-4',
        name: 'present_interface',
        input: {
          answer: 'Plants convert sunlight into glucose.',
          view: {
            kind: 'diagram',
            title: 'Photosynthesis',
            summary: 'Energy conversion in leaves.',
            nodes: [
              { id: 'sun', label: 'Sunlight', detail: 'Absorbed by chlorophyll.' },
              { id: 'glucose', label: 'Glucose', detail: 'Stored chemical energy.' },
            ],
            edges: [{ from: 'sun', to: 'glucose', label: 'Powers conversion' }],
            sections: [],
            followups: ['Explain Calvin cycle'],
          },
        },
      }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 30, output_tokens: 40 },
    });
  };
  const res = await answerChat(
    { research: true, messages: [{ role: 'user', content: 'Draw photosynthesis diagram' }] },
    ENV,
    { fetchImpl },
  );
  assert.deepEqual(models, [ROUTER_MODEL, FAST_CRAFTER_MODEL, FAST_CRAFTER_MODEL, DEEP_CRAFTER_MODEL]);
  assert.equal(res.view?.kind, 'diagram');
  assert.equal(res.view.nodes.length, 2);
});

test('orchestrator never calls Exa when research is false', async () => {
  let exaCalled = false;
  const fetchImpl = async (url, opts) => {
    if (String(url).includes('api.exa.ai')) { exaCalled = true; return Response.json({ results: [] }); }
    const body = JSON.parse(opts.body);
    if (body.model === ROUTER_MODEL) {
      return Response.json({
        content: [{
          type: 'tool_use',
          id: 'route-5',
          name: 'route_request',
          input: { mode: 'visual_fast', needsSearch: true, searchQuery: 'ignored', searchObjective: 'ignored', layout: 'table', numbersFirst: true, layoutBrief: 'Make a table.' },
        }],
        stop_reason: 'tool_use',
        usage: { input_tokens: 10, output_tokens: 15 },
      });
    }
    return Response.json({
      content: [{
        type: 'tool_use',
        id: 'pres-5',
        name: 'present_interface',
        input: {
          answer: 'Here is a table.',
          view: { kind: 'table', title: 'Comparison', summary: 'Key traits.', columns: ['A', 'B'], rows: [['1', '2']], sections: [], followups: [] },
        },
      }],
      stop_reason: 'tool_use',
      usage: { input_tokens: 20, output_tokens: 20 },
    });
  };
  const res = await answerChat(
    { research: false, messages: [{ role: 'user', content: 'Compare A and B' }] },
    ENV,
    { fetchImpl },
  );
  assert.equal(exaCalled, false);
  assert.equal(res.view?.kind, 'table');
});
