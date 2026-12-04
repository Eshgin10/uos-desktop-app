'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { buildSessionBriefing } = require('../src/app/session-briefing.cjs');
const { createBrain } = require('../src/app/brain/index.cjs');

test('(a) empty state returns casual headline and no static suggestions', async () => {
  const res = await buildSessionBriefing({
    now: new Date(2026, 4, 15, 10, 0, 0),
  });

  assert.equal(res.greeting, 'Good morning');
  assert.ok(["What's up?", "What's on your mind?", 'What are we working on today?'].includes(res.headline));
  assert.equal(res.hasPending, false);
  assert.deepEqual(res.items, []);
  assert.deepEqual(res.suggestions, []);
});

test('(b) combines unread mails, active Brain workflows, and open reminders with actionPrompts', async () => {
  const now = new Date(2026, 4, 15, 14, 30, 0);
  const brain = createBrain({ dbPath: ':memory:' });
  try {
    brain.createWorkflow('local-user', {
      type: 'travel_booking',
      title: 'Book flights to Berlin',
      summary: 'Comparing Lufthansa and EasyJet morning departures for June 12.',
    });
    brain.createWorkflow('local-user', {
      type: 'shopping',
      title: 'Compare standing desks',
      summary: 'Shortlisted Uplift V2 and FlexiSpot E7.',
    });

    const gmail = {
      status: () => ({ connected: true }),
      listMessages: async ({ query, maxResults }) => {
        assert.equal(query, 'in:inbox category:primary is:unread newer_than:2d');
        assert.equal(maxResults, 5);
        return {
          count: 3,
          messages: [
            { id: 'm1', subject: 'Q2 Budget Review', from: 'alex@example.com' },
            { id: 'm2', subject: 'Flight confirmation', from: 'air@example.com' },
            { id: 'm3', subject: 'Design feedback', from: 'sam@example.com' },
          ],
        };
      },
    };

    const store = {
      data: {
        reminders: [
          {
            id: 'r-done',
            title: 'Already finished task',
            dueAt: new Date(2026, 4, 15, 15, 0, 0).toISOString(),
            done: true,
          },
          {
            id: 'r-status-done',
            title: 'Status done task',
            dueAt: new Date(2026, 4, 15, 15, 30, 0).toISOString(),
            done: false,
            status: 'done',
          },
          {
            id: 'r-later',
            title: 'Submit tax documents',
            dueAt: new Date(2026, 4, 20, 9, 0, 0).toISOString(),
            done: false,
          },
          {
            id: 'r-soonest',
            title: 'Call dentist',
            dueAt: new Date(2026, 4, 15, 16, 0, 0).toISOString(),
            done: false,
          },
          {
            id: 'r-mid',
            title: 'Send invoice',
            dueAt: new Date(2026, 4, 16, 11, 0, 0).toISOString(),
            done: false,
          },
          {
            id: 'r-fourth',
            title: 'Renew gym membership',
            dueAt: new Date(2026, 4, 25, 9, 0, 0).toISOString(),
            done: false,
          },
        ],
      },
    };

    const res = await buildSessionBriefing({
      brain,
      brainUserId: 'local-user',
      store,
      gmail,
      now,
    });

    assert.equal(res.greeting, 'Good afternoon');
    assert.equal(res.headline, "Here's what's waiting for you today.");
    assert.equal(res.hasPending, true);
    assert.deepEqual(res.suggestions, []);

    const mailItems = res.items.filter(i => i.kind === 'mail');
    assert.equal(mailItems.length, 1);
    assert.equal(mailItems[0].badge, 'Mail');
    assert.equal(mailItems[0].title, 'You have 3 new unread emails');
    assert.match(mailItems[0].detail, /Q2 Budget Review/);
    assert.equal(
      mailItems[0].actionPrompt,
      'Check my recent Primary unread emails and summarize what needs a reply.',
    );

    const wfItems = res.items.filter(i => i.kind === 'workflow');
    assert.equal(wfItems.length, 2);
    for (const wf of wfItems) {
      assert.equal(wf.badge, 'In progress');
      assert.ok(wf.workflowId);
      assert.equal(wf.actionPrompt, `Let's continue my task: ${wf.title}`);
    }

    const taskItems = res.items.filter(i => i.kind === 'task');
    assert.equal(taskItems.length, 3);
    assert.deepEqual(
      taskItems.map(t => t.title),
      ['Call dentist', 'Send invoice', 'Submit tax documents'],
    );
    for (const t of taskItems) {
      assert.equal(t.badge, 'Task');
      assert.equal(t.actionPrompt, `Help me complete my task: ${t.title}`);
      assert.ok(t.detail.length > 0);
    }
  } finally {
    brain.close();
  }
});

test('(c) personal greeting uses first_name from Brain and respects time-of-day boundaries', async () => {
  const brain = createBrain({ dbPath: ':memory:' });
  try {
    brain.setFact('local-user', { key: 'first_name', value: 'Eshgin', explicit: true });

    const morning = await buildSessionBriefing({
      brain,
      now: new Date(2026, 4, 15, 8, 15, 0),
    });
    assert.equal(morning.greeting, 'Good morning, Eshgin');

    const afternoon = await buildSessionBriefing({
      brain,
      now: new Date(2026, 4, 15, 12, 0, 0),
    });
    assert.equal(afternoon.greeting, 'Good afternoon, Eshgin');

    const evening = await buildSessionBriefing({
      brain,
      now: new Date(2026, 4, 15, 18, 0, 0),
    });
    assert.equal(evening.greeting, 'Good evening, Eshgin');
  } finally {
    brain.close();
  }
});

test('(d) slow or failing mail client times out cleanly without blocking workflows or reminders', async () => {
  const slowGmail = {
    status: () => ({ connected: true }),
    listMessages: () => new Promise(() => {}), // never resolves
  };

  const failingGmail = {
    status: () => ({ connected: true }),
    listMessages: async () => {
      throw new Error('Network down');
    },
  };

  const mockBrain = {
    getFact: () => null,
    getActiveWorkflows: () => ({
      workflows: [
        {
          workflow_id: 'wf-1',
          title: 'Plan team offsite',
          status: 'active',
          summary: 'Collecting venue quotes.',
        },
      ],
    }),
  };

  const store = {
    data: {
      reminders: [
        {
          id: 'r1',
          title: 'Water plants',
          dueAt: new Date(2026, 4, 15, 19, 0, 0).toISOString(),
          done: false,
        },
      ],
    },
  };

  const started = Date.now();
  const slowRes = await buildSessionBriefing({
    brain: mockBrain,
    store,
    gmail: slowGmail,
    now: new Date(2026, 4, 15, 17, 0, 0),
    mailTimeoutMs: 80,
  });
  const elapsed = Date.now() - started;

  assert.ok(elapsed < 1000, `Expected quick timeout, took ${elapsed}ms`);
  assert.equal(slowRes.hasPending, true);
  assert.equal(slowRes.items.filter(i => i.kind === 'mail').length, 0);
  assert.equal(slowRes.items.filter(i => i.kind === 'workflow').length, 1);
  assert.equal(slowRes.items.filter(i => i.kind === 'task').length, 1);

  const failRes = await buildSessionBriefing({
    brain: mockBrain,
    store,
    gmail: failingGmail,
    now: new Date(2026, 4, 15, 17, 0, 0),
    mailTimeoutMs: 200,
  });
  assert.equal(failRes.hasPending, true);
  assert.equal(failRes.items.filter(i => i.kind === 'mail').length, 0);
  assert.equal(failRes.items.filter(i => i.kind === 'workflow').length, 1);
  assert.equal(failRes.items.filter(i => i.kind === 'task').length, 1);
});

test('(e) closed Chrome CDP does NOT launch Chrome or list mail; open Chrome CDP fetches unread mail', async () => {
  let launchCalled = false;
  let ensureCalled = false;
  let listCalled = false;

  const closedChrome = {
    status: async () => ({ running: false, connected: false, hasProfile: true }),
    launch: async () => {
      launchCalled = true;
      return { ok: true };
    },
    ensureRunning: async () => {
      ensureCalled = true;
      return true;
    },
    gmailList: async () => {
      listCalled = true;
      return { count: 2, messages: [] };
    },
    listGmail: async () => {
      listCalled = true;
      return { count: 2, messages: [] };
    },
  };

  const closedRes = await buildSessionBriefing({
    chromeCdp: closedChrome,
    now: new Date(2026, 4, 15, 9, 0, 0),
  });

  assert.equal(launchCalled, false);
  assert.equal(ensureCalled, false);
  assert.equal(listCalled, false);
  assert.equal(closedRes.hasPending, false);
  assert.equal(closedRes.items.length, 0);

  const openChrome = {
    status: async () => ({ running: true, connected: true, hasProfile: true }),
    gmailList: async ({ query, maxResults }) => {
      assert.equal(query, 'in:inbox category:primary is:unread newer_than:2d');
      assert.equal(maxResults, 5);
      return {
        count: 1,
        messages: [{ id: 't1', subject: 'Interview invite', from: 'hr@acme.com' }],
      };
    },
  };

  const openRes = await buildSessionBriefing({
    chromeCdp: openChrome,
    now: new Date(2026, 4, 15, 9, 0, 0),
  });

  assert.equal(openRes.hasPending, true);
  assert.equal(openRes.items.length, 1);
  assert.equal(openRes.items[0].kind, 'mail');
  assert.equal(openRes.items[0].title, 'You have 1 new unread email');
  assert.equal(openRes.items[0].detail, 'Interview invite');
});
