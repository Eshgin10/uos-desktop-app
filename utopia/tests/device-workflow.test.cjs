const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const os = require('node:os');
const fs = require('node:fs/promises');
const path = require('node:path');

const { extractDocumentText } = require('../src/app/file-readers.cjs');
const { GmailClient, buildRawReply } = require('../src/app/gmail-client.cjs');
const { ContextStore } = require('../src/app/context-store.cjs');
const { WebSessionBridge, isGoogleSignInUrl, buildGmailListUrl, resolveAppTarget } = require('../src/app/web-session-bridge.cjs');
const { BrowserJobs } = require('../src/app/browser-jobs.cjs');
const { ChromeCdpBridge } = require('../src/app/chrome-cdp-bridge.cjs');
const crypto = require('node:crypto');
require('../src/app/presentation.js');

function buildTestZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(content, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(compBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compBuf.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    locals.push(local, compBuf);
    centrals.push(central);
    offset += local.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(centrals.length, 8);
  eocd.writeUInt16LE(centrals.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

test('file-readers extracts text from DOCX, XLSX, PPTX, and PDF buffers', () => {
  const docx = buildTestZip({
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Hello &amp; Welcome</w:t></w:r></w:p><w:p><w:r><w:t>Second line</w:t></w:r></w:p></w:body></w:document>',
  });
  const docxOut = extractDocumentText('notes.docx', docx);
  assert.equal(docxOut.format, 'DOCX');
  assert.match(docxOut.text, /Hello & Welcome/);
  assert.match(docxOut.text, /Second line/);

  const xlsx = buildTestZip({
    'xl/sharedStrings.xml': '<sst><si><t>Revenue</t></si><si><t>Users</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c t="s"><v>0</v></c><c><v>450000</v></c></row><row><c t="s"><v>1</v></c><c><v>90000</v></c></row></sheetData></worksheet>',
  });
  const xlsxOut = extractDocumentText('metrics.xlsx', xlsx);
  assert.equal(xlsxOut.format, 'XLSX');
  assert.match(xlsxOut.text, /Revenue\t450000/);
  assert.match(xlsxOut.text, /Users\t90000/);

  const pptx = buildTestZip({
    'ppt/slides/slide1.xml': '<p:sld><p:cSld><p:spTree><a:p><a:r><a:t>Q4 Roadmap</a:t></a:r></a:p></p:spTree></p:cSld></p:sld>',
  });
  const pptxOut = extractDocumentText('deck.pptx', pptx);
  assert.equal(pptxOut.format, 'PPTX');
  assert.match(pptxOut.text, /Q4 Roadmap/);

  const pdfStream = Buffer.from('BT /F1 12 Tf 72 720 Td (Quarterly Summary) Tj [(Total: ) 10 (1500)] TJ ET', 'latin1');
  const compressed = zlib.deflateSync(pdfStream);
  const pdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length ' + compressed.length + ' >>\nstream\n', 'latin1'),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
  ]);
  const pdfOut = extractDocumentText('report.pdf', pdf);
  assert.equal(pdfOut.format, 'PDF');
  assert.match(pdfOut.text, /Quarterly Summary/);
  assert.match(pdfOut.text, /Total: 1500/);
});

test('gmail-client builds safe RFC2822 replies and reads/sends messages', async () => {
  const raw = buildRawReply({
    to: 'alice@example.com\r\nBcc: evil@attacker.com',
    subject: 'Project Sync',
    body: 'Sounds good, see you at 3pm.',
    inReplyTo: '<msg-1@example.com>',
  });
  const decoded = Buffer.from(raw, 'base64url').toString('utf8');
  assert.match(decoded, /^To: alice@example\.com Bcc: evil@attacker\.com/m);
  assert.match(decoded, /^Subject: Re: Project Sync/m);
  assert.match(decoded, /Sounds good, see you at 3pm\./);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'uos-gmail-'));
  try {
    let sentPayload = null;
    const fetchImpl = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/messages?q=')) {
        return new Response(JSON.stringify({ messages: [{ id: 'm1', threadId: 't1' }] }), { status: 200 });
      }
      if (u.includes('/messages/m1')) {
        return new Response(JSON.stringify({
          id: 'm1',
          threadId: 't1',
          snippet: 'Can we meet today?',
          payload: {
            mimeType: 'text/plain',
            headers: [
              { name: 'From', value: 'Alice <alice@example.com>' },
              { name: 'Subject', value: 'Project Sync' },
              { name: 'Date', value: 'Thu, 3 Dec 2026 09:00:00 +0200' },
              { name: 'Message-ID', value: '<msg-1@example.com>' },
            ],
            body: { data: Buffer.from('Hi, can we meet today at 3pm?').toString('base64url') },
          },
        }), { status: 200 });
      }
      if (u.includes('/messages/send')) {
        sentPayload = JSON.parse(opts.body);
        return new Response(JSON.stringify({ id: 'm2', threadId: 't1' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const client = new GmailClient({
      dir,
      fetchImpl,
      secure: () => true,
      encrypt: s => Buffer.from(s, 'utf8'),
      decrypt: b => b.toString('utf8'),
    });
    client.state = {
      clientId: '1234567890-abc.apps.googleusercontent.com',
      accessToken: 'tok-live',
      refreshToken: 'ref-live',
      expiresAt: Date.now() + 3600_000,
      email: 'me@example.com',
    };

    const listed = await client.listMessages();
    assert.equal(listed.count, 1);
    assert.equal(listed.messages[0].subject, 'Project Sync');
    assert.match(listed.messages[0].body, /meet today at 3pm/);

    const reply = await client.sendReply({
      threadId: 't1',
      to: 'alice@example.com',
      subject: 'Project Sync',
      body: 'Confirmed for 3pm!',
      inReplyTo: '<msg-1@example.com>',
    });
    assert.equal(reply.verified, true);
    assert.equal(reply.threadId, 't1');
    assert.equal(sentPayload.threadId, 't1');
    assert.match(Buffer.from(sentPayload.raw, 'base64url').toString('utf8'), /Confirmed for 3pm!/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('presentation parser supports interactive inbox view with sent replies', () => {
  const parsed = globalThis.UtopiaPresentation.parse(JSON.stringify({
    answer: 'Replied to 1 important email.',
    view: {
      kind: 'inbox',
      title: 'Today’s Important Mail',
      summary: 'Showing 1 of 18 messages.',
      emails: [{
        id: 'm1',
        threadId: 't1',
        from: 'Alice <alice@example.com>',
        subject: 'Project Sync',
        date: '09:00',
        summary: 'Asking to confirm 3pm sync.',
        body: 'Can we meet today at 3pm?',
        sentBody: 'Confirmed for 3pm!',
        status: 'sent',
      }],
      sections: [],
      followups: ['Check unread mail'],
    },
  }));
  assert.equal(parsed.view?.kind, 'inbox');
  assert.equal(parsed.view.emails.length, 1);
  assert.equal(parsed.view.emails[0].status, 'sent');
  assert.equal(parsed.view.emails[0].sentBody, 'Confirmed for 3pm!');
});

test('file-readers decodes PDFs with ToUnicode CMap (beginbfchar & beginbfrange) and hex Tj/TJ', () => {
  const cmapBody = Buffer.from(
    '/CIDInit /ProcSet findresource begin\n12 dict begin begincmap\n' +
    '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n' +
    '2 beginbfchar\n<0001> <0020>\n<0002> <0043>\nendbfchar\n' +
    '1 beginbfrange\n<0003> <0004> <0056>\nendbfrange\n' +
    'endcmap',
    'latin1',
  );
  const contentBody = Buffer.from(
    'BT /F1 18 Tf 1 0 0 -1 12 31 Tm <00020003> Tj 25 0 Td <0001000200030004> Tj ET',
    'latin1',
  );
  const compCmap = zlib.deflateSync(cmapBody);
  const compContent = zlib.deflateSync(contentBody);
  const pdf = Buffer.concat([
    Buffer.from('%PDF-1.4\n', 'latin1'),
    Buffer.from('1 0 obj\n<< /Type /Font /Subtype /Type0 /ToUnicode 2 0 R >>\nendobj\n', 'latin1'),
    Buffer.from('2 0 obj\n<< /Filter /FlateDecode /Length ' + compCmap.length + ' >>\nstream\n', 'latin1'),
    compCmap,
    Buffer.from('\nendstream\nendobj\n', 'latin1'),
    Buffer.from('3 0 obj\n<< /Resources << /Font << /F1 1 0 R >> >> >>\nendobj\n', 'latin1'),
    Buffer.from('4 0 obj\n<< /Filter /FlateDecode /Length ' + compContent.length + ' >>\nstream\n', 'latin1'),
    compContent,
    Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
  ]);
  const out = extractDocumentText('cmap-cv.pdf', pdf);
  assert.equal(out.format, 'PDF');
  assert.match(out.text, /CV CVW/);
});

test('ContextStore skips unpacked game bundles, uses BFS + synonyms + preview cache', async () => {
  const safeParent = [os.tmpdir(), __dirname].find(
    p => !p.split(path.sep).some(seg => seg.toLowerCase() === 'appdata' || seg.startsWith('.')),
  ) || os.homedir();
  const baseDir = await fs.mkdtemp(path.join(safeParent, 'uos-workflow-test-'));
  const storeDir = path.join(baseDir, 'store');
  const desktopRoot = path.join(baseDir, 'Desktop');
  const downloadsRoot = path.join(baseDir, 'Downloads');
  try {
    await fs.mkdir(path.join(desktopRoot, 'Other Apps', 'AOH3', 'game', 'flags'), { recursive: true });
    await fs.mkdir(downloadsRoot, { recursive: true });
    await fs.writeFile(path.join(desktopRoot, 'Other Apps', 'AOH3', 'AOH3.exe'), 'MZ');
    await fs.writeFile(path.join(desktopRoot, 'Other Apps', 'AOH3', 'steam_appid.txt'), '2772750');
    await fs.writeFile(path.join(desktopRoot, 'Other Apps', 'AOH3', 'game', 'flags', 'cvvv.png'), 'pngdata');
    await fs.writeFile(path.join(desktopRoot, 'Other Apps', 'notes.md'), '# Quick Note');

    const docx = buildTestZip({
      'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Full-Stack Software Engineer with TypeScript, Node.js, and Electron skills.</w:t></w:r></w:p></w:body></w:document>',
    });
    const resumePath = path.join(downloadsRoot, 'Master_Resume.docx');
    await fs.writeFile(resumePath, docx);

    const store = await new ContextStore(storeDir).init();
    await store.addRoot(desktopRoot);
    await store.addRoot(downloadsRoot);
    await store.scanFiles();

    const names = store.fileIndex.map(f => f.name);
    assert.ok(!names.includes('cvvv.png'), 'Game bundle assets must not be indexed');
    assert.ok(!names.includes('AOH3.exe'), 'Game executable must not be indexed');
    assert.ok(names.includes('notes.md'), 'Sibling user files in Other Apps stay indexed');
    assert.ok(names.includes('Master_Resume.docx'), 'Downloads resume must be indexed');

    await assert.rejects(
      store.readFile(path.join(desktopRoot, 'Other Apps', 'AOH3', 'steam_appid.txt')),
      /game and application bundle/i,
    );

    const searchRes = await store.listFiles('cv');
    assert.equal(searchRes.files[0].name, 'Master_Resume.docx');
    assert.match(searchRes.files[0].preview || '', /Full-Stack Software Engineer/);

    const quick = await store.quickContext('can you say what kind of jobs should I apply according to my cv');
    assert.ok(quick && quick.matches.length >= 1);
    assert.equal(quick.matches[0].name, 'Master_Resume.docx');
    assert.match(quick.matches[0].preview || '', /TypeScript, Node\.js, and Electron/);
  } finally {
    await fs.rm(baseDir, { recursive: true, force: true });
  }
});

test('runDesktopAgent uses present_interface in 1 step from relevantFiles and falls back to DEEP_CRAFTER_MODEL on empty response', async () => {
  const { runDesktopAgent } = await import('../src/app/desktop-agent.mjs');
  const { DEEP_CRAFTER_MODEL } = await import('../src/app/research.mjs');

  let seenBody = null;
  const res1 = await runDesktopAgent(
    { research: false, messages: [{ role: 'user', content: 'can you say what kind of jobs should I apply according to my cv' }] },
    { NVIDIA_API_KEY: 'managed-by-utopia' },
    {
      context: {
        roots: ['C:\\Users\\Test\\Downloads'],
        gmail: { connected: false },
        relevantFiles: [{ path: 'C:\\Users\\Test\\Downloads\\Master_Resume.docx', name: 'Master_Resume.docx', preview: 'Software Engineer: React, TypeScript, Node.js, AI Agents' }],
      },
      fetchImpl: async (_url, opts) => {
        seenBody = JSON.parse(opts.body);
        return Response.json({
          content: [{
            type: 'tool_use',
            id: 'pres-cv-1',
            name: 'present_interface',
            input: {
              answer: 'Focus on Full-Stack Engineer and AI Application Engineer roles.',
              view: {
                kind: 'comparison',
                title: 'Recommended Roles From Your CV',
                summary: 'Top fits based on your engineering and AI experience.',
                stats: [{ value: '3', label: 'Top Roles' }],
                sections: [{ title: 'Best Fits', items: [{ label: 'Full-Stack Engineer', detail: 'Matches TypeScript, React, and Node.js.' }] }],
                followups: ['Tailor my CV for AI Engineer roles'],
              },
            },
          }],
          stop_reason: 'tool_use',
          usage: { input_tokens: 900, output_tokens: 120 },
        });
      },
    },
  );
  assert.equal(res1.usage.modelCalls, 1);
  assert.equal(res1.view?.kind, 'comparison');
  assert.ok(!seenBody.tools.some(t => t.name === 'mail_list'), 'Should omit mail_ tools when Gmail is disconnected');
  assert.ok(!seenBody.tools.some(t => t.name === 'browser_tabs'), 'Should omit browser_ tools when companion is disconnected');

  const modelsCalled = [];
  const resFallback = await runDesktopAgent(
    { research: false, messages: [{ role: 'user', content: 'can you say what kind of jobs should I apply according to my cv' }] },
    { NVIDIA_API_KEY: 'managed-by-utopia' },
    {
      maxSteps: 1,
      context: { relevantFiles: [{ path: 'C:\\Users\\Test\\Downloads\\Master_Resume.docx', preview: 'Backend Engineer' }] },
      fetchImpl: async (_url, opts) => {
        const body = JSON.parse(opts.body);
        modelsCalled.push({ model: body.model, hasTools: Array.isArray(body.tools) });
        if (modelsCalled.length === 1) {
          return Response.json({ content: [], stop_reason: 'end_turn', usage: { input_tokens: 500, output_tokens: 0 } });
        }
        return Response.json({
          content: [{
            type: 'text',
            text: JSON.stringify({
              answer: 'Apply for Backend Engineer roles.',
              view: {
                kind: 'research',
                title: 'Job Matches',
                summary: 'Based on your Backend Engineer resume.',
                sections: [{ title: 'Roles', items: [{ label: 'Backend Engineer', detail: 'Strong Node.js fit.' }] }],
                followups: [],
              },
            }),
          }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 300, output_tokens: 80 },
        });
      },
    },
  );
  assert.equal(modelsCalled.length, 2);
  assert.equal(modelsCalled[1].model, DEEP_CRAFTER_MODEL);
  assert.equal(modelsCalled[1].hasTools, false);
  assert.equal(resFallback.view?.kind, 'research');
});

test('presentation parser coerces section-based table and title/items aliases into comparison view', () => {
  const parsed = globalThis.UtopiaPresentation.parse(JSON.stringify({
    answer: 'Based on your CV, these roles fit best.',
    view: {
      kind: 'table',
      title: 'Suggested Job Roles',
      stats: [{ value: '5', label: 'Core Skill Areas' }],
      sections: [{
        title: 'Recommended Roles',
        items: [{
          title: 'Full-Stack Developer',
          category: 'Best Match',
          items: ['TypeScript, React, Node.js', 'End-to-end product delivery'],
        }],
      }],
      followups: ['Draft a tailored CV'],
    },
  }));
  assert.equal(parsed.view?.kind, 'comparison');
  assert.equal(parsed.view.stats?.length, 1);
  assert.equal(parsed.view.sections[0].items[0].label, 'Full-Stack Developer');
  assert.equal(parsed.view.sections[0].items[0].meta, 'Best Match');
  assert.match(parsed.view.sections[0].items[0].detail, /TypeScript, React, Node\.js · End-to-end/);
});

test('WebSessionBridge detects Google session, lists/reads/replies to Gmail, and reads web apps without APIs', async () => {
  assert.equal(isGoogleSignInUrl('https://accounts.google.com/v3/signin'), true);
  assert.equal(isGoogleSignInUrl('https://mail.google.com/mail/u/0/#inbox'), false);
  assert.equal(buildGmailListUrl('newer_than:1d in:inbox'), 'https://mail.google.com/mail/u/0/#inbox');
  assert.equal(buildGmailListUrl('from:alice'), 'https://mail.google.com/mail/u/0/#search/from%3Aalice');
  assert.equal(resolveAppTarget({ app: 'Notion' }), 'https://www.notion.so');
  assert.throws(() => resolveAppTarget({ url: 'file:///C:/secret.txt' }), /HTTP or HTTPS/i);

  const makeMockView = (urlRef, scriptHandler) => class MockWebContentsView {
    constructor() {
      this.destroyed = false;
      this.webContents = {
        isDestroyed: () => this.destroyed,
        close: () => { this.destroyed = true; },
        getURL: () => urlRef.current,
        getUserAgent: () => 'Mozilla/5.0 Chrome/130 Electron/45.3.2 Utopia/1.0',
        setUserAgent: ua => { this.ua = ua; },
        setAudioMuted: () => {},
        once: (evt, cb) => { if (evt === 'did-finish-load') setTimeout(cb, 5); },
        removeListener: () => {},
        loadURL: async u => { urlRef.current = u; },
        executeJavaScript: async js => scriptHandler(js, urlRef),
      };
    }
  };

  // 1. Signed-out redirect returns signInRequired cleanly
  const signOutUrl = { current: '' };
  const bridgeOut = new WebSessionBridge({
    WebContentsView: makeMockView(signOutUrl, () => false),
    session: { fromPartition: () => ({ cookies: { get: async () => [] } }) },
  });
  // Override loadURL redirect simulation
  const wvOut = bridgeOut.ensureWorkerView('gmail');
  wvOut.webContents.loadURL = async () => { signOutUrl.current = 'https://accounts.google.com/ServiceLogin'; };
  const statusOut = await bridgeOut.gmailStatus();
  assert.equal(statusOut.connected, false);
  const listOut = await bridgeOut.gmailList();
  assert.equal(listOut.signInRequired, true);
  bridgeOut.destroy();

  // 2. Signed-in session lists, reads, replies to Gmail, and reads Notion
  const liveUrl = { current: 'https://mail.google.com/mail/u/0/#inbox' };
  const bridgeIn = new WebSessionBridge({
    WebContentsView: makeMockView(liveUrl, js => {
      if (js.includes('window.location.hash')) return true;
      if (js.includes('querySelector(\'tr.zA')) return true;
      if (js.includes('querySelectorAll(\'tr.zA\')')) {
        return {
          email: 'user@gmail.com',
          messages: [{
            id: '18f123abc',
            threadId: '18f123abc',
            from: 'Alice <alice@example.com>',
            subject: 'Interview invite',
            snippet: 'Are you free Thursday at 2pm?',
            body: 'Are you free Thursday at 2pm?',
            date: '10:30 AM',
            unread: true,
          }],
        };
      }
      if (js.includes('h2.hP, .a3s.aiL')) return true;
      if (js.includes('querySelectorAll(\'.a3s.aiL')) {
        return { subject: 'Interview invite', from: 'Alice <alice@example.com>', date: '10:30 AM', body: 'Hi, are you free Thursday at 2pm?' };
      }
      if (js.includes('span.ams.bkH')) return true;
      if (js.includes('Message Body') && !js.includes('execCommand')) return true;
      if (js.includes('execCommand')) return { ok: true };
      if (js.includes('message sent')) return true;
      if (js.includes('cloneNode')) {
        return { title: 'My Workspace — Notion', url: 'https://www.notion.so', text: 'Roadmap Q4: Ship zero-API UOS session bridge.' };
      }
      return true;
    }),
    session: { fromPartition: () => ({ cookies: { get: async () => [{ name: '__Secure-1PSID', value: 'valid' }] } }) },
  });

  const statusIn = await bridgeIn.gmailStatus();
  assert.equal(statusIn.connected, true);
  assert.equal(statusIn.mode, 'session');

  const listed = await bridgeIn.gmailList({ query: 'newer_than:1d in:inbox' });
  assert.equal(listed.signedIn, true);
  assert.equal(listed.source, 'uos-session');
  assert.equal(listed.email, 'user@gmail.com');
  assert.equal(listed.messages.length, 1);
  assert.equal(listed.messages[0].subject, 'Interview invite');

  const readMsg = await bridgeIn.gmailRead({ id: '18f123abc' });
  assert.match(readMsg.body, /Thursday at 2pm/);

  const reply = await bridgeIn.gmailSendReply({
    threadId: '18f123abc',
    to: 'alice@example.com',
    subject: 'Interview invite',
    body: 'Yes, Thursday at 2pm works great!',
  });
  assert.equal(reply.verified, true);
  assert.equal(reply.status, 'sent');
  assert.equal(reply.source, 'uos-session');

  const notion = await bridgeIn.readWebApp({ app: 'notion' });
  assert.equal(notion.signedIn, true);
  assert.match(notion.text, /zero-API UOS session bridge/);
  bridgeIn.destroy();
});

test('BrowserJobs routes gmail_list/gmail_send_reply/web_app_read through paired Chrome companion workspace mode', async () => {
  const jobs = new BrowserJobs();

  // Before companion enables workspace access, returns companionRequired cleanly
  const before = await jobs.request('gmail_list', { query: 'newer_than:1d in:inbox' });
  assert.equal(before.companionRequired, true);
  assert.equal(before.signInRequired, true);

  // Companion polls with workspaceEnabled: true
  assert.equal(jobs.poll(true, true), null);
  assert.equal(jobs.status().connected, true);
  assert.equal(jobs.status().workspaceEnabled, true);

  const pending = jobs.request('gmail_list', { query: 'newer_than:1d in:inbox' });
  const dequeued = jobs.poll(true, true);
  assert.equal(dequeued.type, 'gmail_list');
  jobs.complete(dequeued.id, {
    signedIn: true,
    source: 'chrome-companion',
    count: 1,
    messages: [{ id: 't1', threadId: 't1', from: 'Bob <bob@example.com>', subject: 'Lunch?', snippet: 'Free at 1pm?' }],
  });
  const result = await pending;
  assert.equal(result.signedIn, true);
  assert.equal(result.source, 'chrome-companion');
  assert.equal(result.messages[0].subject, 'Lunch?');
  jobs.close();
});

test('ChromeCdpBridge launches Chrome with dedicated profile, verifies connection, and lists Gmail via CDP', async () => {
  let spawned = null;
  let running = false;

  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.listeners = new Map();
      setTimeout(() => this.emit('open', {}), 5);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    emit(type, evt) {
      for (const fn of this.listeners.get(type) || []) fn(evt);
    }
    send(raw) {
      const msg = JSON.parse(raw);
      let result = { result: { value: true } };
      if (msg.method === 'Runtime.evaluate') {
        const expr = msg.params.expression || '';
        if (expr === 'location.href') result = { result: { value: 'https://mail.google.com/mail/u/0/#inbox' } };
        else if (expr.includes('querySelectorAll(\'tr.zA\')')) {
          result = {
            result: {
              value: {
                email: 'eshgin@gmail.com',
                messages: [{ id: 'th-1', threadId: 'th-1', from: 'Alice <alice@example.com>', subject: 'Offer Letter', snippet: 'Congrats!', body: 'Congrats!', date: '11:00 AM', unread: true }],
              },
            },
          };
        }
      }
      setTimeout(() => this.emit('message', { data: JSON.stringify({ id: msg.id, result }) }), 5);
    }
    close() { this.readyState = 3; }
  }

  const safeParent = [os.tmpdir(), __dirname].find(
    p => !p.split(path.sep).some(seg => seg.toLowerCase() === 'appdata' || seg.startsWith('.')),
  ) || os.homedir();
  const profileDir = await fs.mkdtemp(path.join(safeParent, 'uos-cdp-test-'));
  try {
    const bridge = new ChromeCdpBridge({
      profileDir,
      port: 9229,
      findChrome: () => 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      spawnImpl: (exe, args) => {
        spawned = { exe, args };
        running = true;
        return { unref() {} };
      },
      WebSocketImpl: MockWebSocket,
      fetchImpl: async url => {
        const u = String(url);
        if (u.endsWith('/json/version')) {
          return running ? Response.json({ Browser: 'Chrome/130' }) : new Response('', { status: 503 });
        }
        if (u.endsWith('/json/list')) {
          return Response.json([{
            id: 'page-1',
            type: 'page',
            title: 'Inbox (1) - eshgin@gmail.com - Gmail',
            url: 'https://mail.google.com/mail/u/0/#inbox',
            webSocketDebuggerUrl: 'ws://127.0.0.1:9229/devtools/page/page-1',
          }]);
        }
        return Response.json({});
      },
    });

    const launched = await bridge.launch();
    assert.equal(launched.ok, true);
    assert.equal(launched.connected, true);
    assert.ok(spawned.args.some(a => a.startsWith('--remote-debugging-port=9229')));
    assert.ok(!spawned.args.includes('--enable-automation'));

    const st = await bridge.status();
    assert.equal(st.connected, true);
    assert.equal(st.gmailSignedIn, true);
    assert.equal(st.email, 'eshgin@gmail.com');

    const inbox = await bridge.gmailList({ query: 'newer_than:1d in:inbox' });
    assert.equal(inbox.signedIn, true);
    assert.equal(inbox.source, 'chrome-cdp');
    assert.equal(inbox.messages.length, 1);
    assert.equal(inbox.messages[0].subject, 'Offer Letter');
  } finally {
    await fs.rm(profileDir, { recursive: true, force: true });
  }
});

test('desktop-agent rejects hallucinated "sent" response until mail_send_reply actually runs', async () => {
  const { runDesktopAgent } = await import('../src/app/desktop-agent.mjs');
  let step = 0;
  let mailSentCalled = false;
  const res = await runDesktopAgent(
    { research: false, messages: [{ role: 'user', content: 'Send an email to alice@example.com saying Hello' }] },
    { NVIDIA_API_KEY: 'mock' },
    {
      context: { gmail: { connected: true, mode: 'chrome-cdp' } },
      execute: async (name, args) => {
        if (name === 'mail_send_reply') {
          mailSentCalled = true;
          return { verified: true, status: 'sent', to: args.to, subject: args.subject, body: args.body };
        }
        return {};
      },
      fetchImpl: async () => {
        step++;
        if (step === 1) {
          // Model tries to hallucinate "sent" without calling mail_send_reply
          return Response.json({
            content: [{ type: 'tool_use', id: 'fake-1', name: 'present_interface', input: { answer: 'I sent the email to alice@example.com.', view: { kind: 'reply', title: '', sections: [], followups: [] } } }],
            stop_reason: 'tool_use',
          });
        }
        if (step === 2) {
          return Response.json({
            content: [{ type: 'tool_use', id: 'send-1', name: 'mail_send_reply', input: { to: 'alice@example.com', subject: 'Hello', body: 'Hello' } }],
            stop_reason: 'tool_use',
          });
        }
        return Response.json({
          content: [{
            type: 'tool_use',
            id: 'done-1',
            name: 'present_interface',
            input: {
              answer: 'Sent your email to alice@example.com.',
              view: { kind: 'inbox', title: 'Sent Mail', summary: '1 sent', emails: [{ id: 'm1', threadId: 't1', from: 'alice@example.com', subject: 'Hello', body: '', sentBody: 'Hello', status: 'sent' }], sections: [], followups: [] },
            },
          }],
          stop_reason: 'tool_use',
        });
      },
    },
  );
  assert.equal(mailSentCalled, true);
  assert.equal(res.view?.kind, 'inbox');
  assert.equal(res.view.emails[0].status, 'sent');
});

test('Fast Search Lane handles simple factual queries in 1 Exa + 1 bolt-e4b call', async () => {
  const { answerChat, ROUTER_MODEL } = await import('../src/app/research.mjs');
  const trace = [];
  const res = await answerChat(
    { research: true, messages: [{ role: 'user', content: 'what is the current price of bitcoin' }] },
    { NVIDIA_API_KEY: 'mock', EXA_API_KEY: 'mock' },
    {
      fetchImpl: async (url, opts) => {
        if (String(url).includes('exa.ai')) {
          trace.push('exa');
          return Response.json({ results: [{ title: 'BTC Live', url: 'https://btc.example', highlights: ['Bitcoin is $55,000 USD today.'] }] });
        }
        const body = JSON.parse(opts.body);
        trace.push(body.model);
        assert.equal(body.tool_choice.name, 'present_quick_answer');
        return Response.json({
          content: [{
            type: 'tool_use',
            id: 'q-1',
            name: 'present_quick_answer',
            input: {
              answer: 'Bitcoin is currently trading around $55,000 USD.',
              title: 'Bitcoin Price',
              stats: [{ value: '$55,000', label: 'BTC Price' }],
              items: [{ label: 'Market', detail: 'Live spot price from BTC Live.' }],
              followups: ['Check Ethereum price'],
            },
          }],
          stop_reason: 'tool_use',
        });
      },
    },
  );
  assert.deepEqual(trace, ['exa', ROUTER_MODEL]);
  assert.equal(res.view?.kind, 'research');
  assert.equal(res.view.stats[0].value, '$55,000');
});
