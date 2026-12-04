const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { safeWebURL } = require('./context-store.cjs');

const DEFAULT_PORT = 9223;
const APP_URLS = {
  gmail: 'https://mail.google.com/mail/u/0/#inbox',
  calendar: 'https://calendar.google.com/calendar/u/0/r',
  notion: 'https://www.notion.so',
  slack: 'https://app.slack.com/client',
  discord: 'https://discord.com/app',
  teams: 'https://teams.microsoft.com',
  github: 'https://github.com',
  figma: 'https://www.figma.com',
  spotify: 'https://open.spotify.com',
  telegram: 'https://web.telegram.org/a/',
};

function findChromeExecutable() {
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
    ];
    return candidates.find(p => p && fs.existsSync(p)) || null;
  }
  return null;
}

function isGoogleLoginUrl(url) {
  try {
    const u = new URL(String(url || ''));
    return u.hostname === 'accounts.google.com' || /\/ServiceLogin|\/signin|\/v3\/signin/i.test(u.pathname);
  } catch {
    return false;
  }
}

function buildGmailUrl(query) {
  const q = String(query || '').trim();
  if (!q || /^newer_than:\d+[dh]\s+in:inbox$/i.test(q) || /^in:inbox$/i.test(q)) {
    return 'https://mail.google.com/mail/u/0/#inbox';
  }
  return 'https://mail.google.com/mail/u/0/#search/' + encodeURIComponent(q);
}

function resolveTargetUrl({ app, url } = {}) {
  if (typeof url === 'string' && url.trim()) {
    const safe = safeWebURL(url.trim());
    if (!safe) throw Error('Only HTTP or HTTPS web apps are supported.');
    return safe;
  }
  const key = String(app || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (APP_URLS[key]) return APP_URLS[key];
  throw Error('Specify a web app (gmail, calendar, notion, slack, discord, teams, github, figma) or HTTPS URL.');
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Error('Cancelled.'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Error('Cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

class CdpSession {
  constructor(wsUrl, WebSocketImpl = globalThis.WebSocket) {
    this.wsUrl = wsUrl;
    this.WebSocketImpl = WebSocketImpl;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
  }

  connect(timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      if (typeof this.WebSocketImpl !== 'function') return reject(Error('WebSocket is unavailable.'));
      const ws = new this.WebSocketImpl(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(Error('Timed out connecting to Chrome.'));
      }, timeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(this);
      }, { once: true });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(Error('Could not connect to Chrome.'));
      }, { once: true });
      ws.addEventListener('message', evt => {
        try {
          const msg = JSON.parse(String(evt.data || ''));
          if (msg.id && this.pending.has(msg.id)) {
            const { res, rej, t } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            clearTimeout(t);
            if (msg.error) rej(Error(msg.error.message || 'Chrome command failed.'));
            else res(msg.result);
          }
        } catch {}
      });
      ws.addEventListener('close', () => {
        for (const { rej, t } of this.pending.values()) {
          clearTimeout(t);
          rej(Error('Chrome tab closed.'));
        }
        this.pending.clear();
      });
    });
  }

  send(method, params = {}, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) return reject(Error('Chrome connection is not open.'));
      const id = ++this.seq;
      const t = setTimeout(() => {
        this.pending.delete(id);
        reject(Error('Chrome did not respond in time.'));
      }, timeoutMs);
      this.pending.set(id, { res: resolve, rej: reject, t });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression, timeoutMs = 15000) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    }, timeoutMs);
    if (res?.exceptionDetails) {
      throw Error(res.exceptionDetails.text || 'Page script error.');
    }
    return res?.result?.value;
  }

  close() {
    try { this.ws?.close(); } catch {}
  }
}

class ChromeCdpBridge {
  constructor({ profileDir, port = DEFAULT_PORT, fetchImpl = fetch, WebSocketImpl = globalThis.WebSocket, spawnImpl = spawn, findChrome = findChromeExecutable } = {}) {
    this.profileDir = profileDir;
    this.port = port;
    this.baseUrl = `http://127.0.0.1:${port}`;
    this.fetchImpl = fetchImpl;
    this.WebSocketImpl = WebSocketImpl;
    this.spawnImpl = spawnImpl;
    this.findChrome = findChrome;
    this.lastEmail = '';
    this.recentThreads = [];
  }

  isValidGmailThreadId(id) {
    const s = String(id || '').trim();
    return /^[a-f0-9]{12,24}$/i.test(s) || /^FMfcg[A-Za-z0-9_-]{10,}$/.test(s);
  }

  findCachedThreadId({ threadId, to, subject } = {}) {
    if (this.isValidGmailThreadId(threadId)) return String(threadId).trim();
    const toLow = String(to || '').toLowerCase().trim();
    const emailMatch = toLow.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
    const emailNeedle = emailMatch ? emailMatch[0] : toLow;
    const subjLow = String(subject || '').replace(/^re:\s*/i, '').toLowerCase().trim();
    for (const m of this.recentThreads) {
      if (!this.isValidGmailThreadId(m.threadId)) continue;
      const fromLow = String(m.from || '').toLowerCase();
      const mSubj = String(m.subject || '').replace(/^re:\s*/i, '').toLowerCase().trim();
      if (emailNeedle && fromLow.includes(emailNeedle) && (!subjLow || mSubj.includes(subjLow) || subjLow.includes(mSubj))) {
        return m.threadId;
      }
    }
    for (const m of this.recentThreads) {
      if (!this.isValidGmailThreadId(m.threadId)) continue;
      const fromLow = String(m.from || '').toLowerCase();
      const mSubj = String(m.subject || '').replace(/^re:\s*/i, '').toLowerCase().trim();
      if ((emailNeedle && fromLow.includes(emailNeedle)) || (subjLow && mSubj === subjLow)) {
        return m.threadId;
      }
    }
    return '';
  }

  async isRunning() {
    try {
      const r = await this.fetchImpl(`${this.baseUrl}/json/version`, { signal: AbortSignal.timeout(1500) });
      if (!r.ok) return { running: false };
      const data = await r.json();
      return { running: true, browser: data.Browser || 'Chrome' };
    } catch {
      return { running: false };
    }
  }

  async listPages() {
    const r = await this.fetchImpl(`${this.baseUrl}/json/list`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return [];
    const list = await r.json();
    return Array.isArray(list) ? list.filter(t => t.type === 'page' && t.webSocketDebuggerUrl) : [];
  }

  async status() {
    const live = await this.isRunning();
    const hasProfile = !!(this.profileDir && fs.existsSync(this.profileDir));
    if (!live.running) {
      return { connected: false, running: false, hasProfile, gmailSignedIn: false, email: this.lastEmail || '' };
    }
    const pages = await this.listPages().catch(() => []);
    const gmailTab = pages.find(p => /^https:\/\/mail\.google\.com\//i.test(p.url || ''));
    const titleEmail = gmailTab?.title?.match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/)?.[1] || '';
    if (titleEmail) this.lastEmail = titleEmail;
    return {
      connected: true,
      running: true,
      hasProfile,
      tabsCount: pages.length,
      gmailSignedIn: !!gmailTab && !isGoogleLoginUrl(gmailTab.url),
      email: this.lastEmail || '',
    };
  }

  async launch({ url = 'https://mail.google.com/', headless = false } = {}) {
    const live = await this.isRunning();
    if (live.running) {
      if (!headless) {
        const pages = await this.listPages().catch(() => []);
        const existing = pages.find(p => (p.url || '').startsWith(new URL(url).origin));
        if (!existing) {
          await this.fetchImpl(`${this.baseUrl}/json/new?${encodeURIComponent(url)}`, { method: 'PUT', signal: AbortSignal.timeout(4000) }).catch(() => {});
        } else {
          await this.fetchImpl(`${this.baseUrl}/json/activate/${existing.id}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
        }
      }
      return { ok: true, connected: true, alreadyRunning: true };
    }
    const exe = this.findChrome();
    if (!exe) throw Error('Google Chrome was not found on this computer. Install Chrome first.');
    if (this.profileDir) fs.mkdirSync(this.profileDir, { recursive: true });
    const args = [
      `--user-data-dir=${this.profileDir}`,
      `--remote-debugging-port=${this.port}`,
      '--remote-debugging-address=127.0.0.1',
      '--no-first-run',
      '--no-default-browser-check',
      ...(headless ? ['--headless=new', '--disable-gpu', '--window-size=1280,900'] : []),
      url,
    ];
    const child = this.spawnImpl(exe, args, { detached: true, stdio: 'ignore', windowsHide: headless });
    child.unref?.();
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline) {
      const check = await this.isRunning();
      if (check.running) return { ok: true, connected: true, alreadyRunning: false };
      await sleep(300);
    }
    return { ok: true, connected: false, message: 'Chrome is opening. Wait a second, sign in, and click Continue.' };
  }

  async minimizeWindow() {
    try {
      const pages = await this.listPages();
      const first = pages[0];
      if (!first?.webSocketDebuggerUrl) return;
      const cdp = new CdpSession(first.webSocketDebuggerUrl, this.WebSocketImpl);
      await cdp.connect(3000);
      try {
        const winInfo = await cdp.send('Browser.getWindowForTarget', { targetId: first.id }, 3000).catch(() => null);
        if (winInfo?.windowId !== undefined) {
          await cdp.send('Browser.setWindowBounds', { windowId: winInfo.windowId, bounds: { windowState: 'minimized' } }, 3000).catch(() => {});
        }
      } finally {
        cdp.close();
      }
    } catch {}
  }

  async ensureRunning(fallbackUrl = 'https://mail.google.com/') {
    const live = await this.isRunning();
    if (live.running) return true;
    const hasProfile = !!(this.profileDir && fs.existsSync(this.profileDir));
    if (!hasProfile) return false;
    const res = await this.launch({ url: fallbackUrl, headless: true });
    return !!res.connected;
  }

  async withPage(originPrefix, targetUrl, fn, signal) {
    const pages = await this.listPages();
    let target = pages.find(p => (p.url || '').startsWith(originPrefix));
    let created = false;
    if (!target) {
      const r = await this.fetchImpl(`${this.baseUrl}/json/new?${encodeURIComponent(targetUrl)}`, { method: 'PUT', signal: AbortSignal.timeout(6000) });
      if (!r.ok) throw Error('Chrome could not open a tab.');
      target = await r.json();
      created = true;
    }
    const cdp = new CdpSession(target.webSocketDebuggerUrl, this.WebSocketImpl);
    await cdp.connect();
    try {
      await cdp.send('Page.enable');
      if (!created && targetUrl) {
        const cur = await cdp.eval('location.href').catch(() => '');
        if (cur && cur !== targetUrl) {
          if (cur.split('#')[0] === targetUrl.split('#')[0] && targetUrl.includes('#')) {
            const hash = targetUrl.slice(targetUrl.indexOf('#'));
            await cdp.eval(`window.location.hash = ${JSON.stringify(hash)}; true;`);
            await sleep(1600, signal);
          } else {
            await cdp.send('Page.navigate', { url: targetUrl });
            await sleep(1800, signal);
          }
        }
      } else {
        await sleep(1400, signal);
      }
      return await fn(cdp);
    } finally {
      cdp.close();
      if (created && target?.id) {
        await this.fetchImpl(`${this.baseUrl}/json/close/${target.id}`, { signal: AbortSignal.timeout(2500) }).catch(() => {});
      }
    }
  }

  async waitFor(cdp, jsCheck, { timeoutMs = 13000, pollMs = 400, signal } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw Error('Cancelled.');
      const url = await cdp.eval('location.href').catch(() => '');
      if (isGoogleLoginUrl(url)) return { signInRequired: true, url };
      const ok = await cdp.eval(jsCheck).catch(() => false);
      if (ok) return { ready: true, url };
      await sleep(pollMs, signal);
    }
    const url = await cdp.eval('location.href').catch(() => '');
    if (isGoogleLoginUrl(url)) return { signInRequired: true, url };
    return { ready: false, url };
  }

  async gmailList({ query = '', maxResults = 15 } = {}, signal) {
    if (!await this.ensureRunning('https://mail.google.com/')) {
      return {
        signedIn: false,
        signInRequired: true,
        setupRequired: true,
        source: 'chrome-cdp',
        message: 'Click "Connect Chrome" in the Finish setup window first so UOS can check your Gmail.',
        count: 0,
        messages: [],
      };
    }
    const limit = Math.max(1, Math.min(25, Number(maxResults) || 15));
    const targetUrl = buildGmailUrl(query);
    return this.withPage('https://mail.google.com', targetUrl, async cdp => {
      const state = await this.waitFor(
        cdp,
        `(() => {
          const rows = Array.from(document.querySelectorAll('tr.zA')).filter(r => r.offsetParent !== null);
          if (rows.length > 0) return true;
          const empty = Array.from(document.querySelectorAll('[role="main"] .TC')).some(el => el.offsetParent !== null);
          return empty;
        })()`,
        { timeoutMs: 14000, signal },
      );
      if (state.signInRequired) {
        return {
          signedIn: false,
          signInRequired: true,
          source: 'chrome-cdp',
          message: 'Sign in to Gmail in the Chrome window that opened, then ask me again.',
          count: 0,
          messages: [],
        };
      }
      const data = await cdp.eval(`(() => {
        const titleMatch = (document.title || '').match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,})/);
        const email = titleMatch ? titleMatch[1] : '';
        const rows = Array.from(document.querySelectorAll('tr.zA')).filter(r => r.offsetParent !== null).slice(0, ${limit});
        const messages = rows.map((row, idx) => {
          const senderEl = row.querySelector('span[email], .yW span[email], .zF, .yP');
          const senderEmail = senderEl?.getAttribute?.('email') || '';
          const senderName = (senderEl?.getAttribute?.('name') || senderEl?.textContent || '').trim();
          const from = senderName && senderEmail && senderName !== senderEmail
            ? senderName + ' <' + senderEmail + '>'
            : (senderName || senderEmail || 'Unknown sender');
          const subjectEl = row.querySelector('.bog, .bqe, [data-thread-id]');
          const subject = (subjectEl?.textContent || '').trim() || '(No subject)';
          const snippetEl = row.querySelector('.y2');
          const snippet = (snippetEl?.textContent || '').replace(/^\\s*[-–—]\\s*/, '').trim();
          const dateEl = row.querySelector('.xW span[title], .xW span');
          const date = (dateEl?.getAttribute?.('title') || dateEl?.textContent || '').trim();
          const legacyHolder = row.querySelector('[data-legacy-thread-id]') || row;
          const threadId = legacyHolder.getAttribute?.('data-legacy-thread-id')
            || row.querySelector('[data-thread-id]')?.getAttribute?.('data-thread-id')?.replace(/^#thread-[fa]:/, '')
            || ('row-' + idx);
          return {
            id: threadId,
            threadId,
            from: from.slice(0, 180),
            subject: subject.slice(0, 220),
            snippet: snippet.slice(0, 320),
            body: snippet.slice(0, 1200),
            date: date.slice(0, 100),
            unread: row.classList.contains('zE'),
          };
        });
        return { email, messages };
      })()`);
      if (data?.email) this.lastEmail = data.email;
      const messages = Array.isArray(data?.messages) ? data.messages : [];
      if (messages.length) this.recentThreads = messages.slice(0, 30);
      return {
        signedIn: true,
        source: 'chrome-cdp',
        email: data?.email || this.lastEmail || '',
        query: query || 'inbox',
        count: messages.length,
        messages,
        observedAt: new Date().toISOString(),
      };
    }, signal);
  }

  async gmailRead({ id, threadId } = {}, signal) {
    const targetId = String(threadId || id || '').trim();
    if (!targetId) throw Error('Provide an email id or threadId from mail_list.');
    if (!await this.ensureRunning('https://mail.google.com/')) {
      return { signedIn: false, signInRequired: true, setupRequired: true, message: 'Click "Connect Chrome" in Finish setup first.' };
    }
    const targetUrl = /^row-\d+$/.test(targetId)
      ? 'https://mail.google.com/mail/u/0/#inbox'
      : 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(targetId);
    return this.withPage('https://mail.google.com', targetUrl, async cdp => {
      if (/^row-\d+$/.test(targetId)) {
        await this.waitFor(cdp, `Boolean(document.querySelector('tr.zA'))`, { timeoutMs: 10000, signal });
        const idx = Number(targetId.slice(4));
        await cdp.eval(`(() => { const rows = document.querySelectorAll('tr.zA'); if (rows[${idx}]) rows[${idx}].click(); true; })()`);
        await sleep(900, signal);
      }
      const state = await this.waitFor(cdp, `Boolean(document.querySelector('h2.hP, .a3s.aiL, .ii.gt'))`, { timeoutMs: 11000, signal });
      if (state.signInRequired) return { signedIn: false, signInRequired: true, source: 'chrome-cdp', message: 'Sign in to Gmail in Chrome first.' };
      const detail = await cdp.eval(`(() => {
        const subject = (document.querySelector('h2.hP')?.textContent || '').trim() || '(No subject)';
        const senderEl = document.querySelector('span.gD');
        const senderName = (senderEl?.getAttribute?.('name') || senderEl?.textContent || '').trim();
        const senderEmail = senderEl?.getAttribute?.('email') || '';
        const from = senderName && senderEmail && senderName !== senderEmail
          ? senderName + ' <' + senderEmail + '>'
          : (senderName || senderEmail || '');
        const date = (document.querySelector('span.g3')?.getAttribute?.('title') || document.querySelector('span.g3')?.textContent || '').trim();
        const bodies = Array.from(document.querySelectorAll('.a3s.aiL, .ii.gt'))
          .map(el => (el.innerText || el.textContent || '').trim())
          .filter(Boolean);
        return { subject, from, date, body: bodies.join('\\n\\n---\\n\\n').slice(0, 6000) };
      })()`);
      return {
        id: targetId,
        threadId: targetId,
        source: 'chrome-cdp',
        from: detail?.from || '',
        subject: detail?.subject || '(No subject)',
        date: detail?.date || '',
        body: detail?.body || '',
        observedAt: new Date().toISOString(),
      };
    }, signal);
  }

  async cdpClickCenter(cdp, selectorExpr) {
    const rect = await cdp.eval(`(() => {
      const el = ${selectorExpr};
      if (!el || el.offsetParent === null) return null;
      el.scrollIntoView?.({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
    })()`);
    if (!rect) return false;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y, button: 'none' }).catch(() => {});
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
    return true;
  }

  async gmailComposeAndSend({ to, subject, body }, signal) {
    const emailAddr = String(to || '').match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i)?.[0] || String(to || '').trim();
    if (!emailAddr) throw Error('Provide a valid recipient email address.');
    const safeSubject = String(subject || '').trim() || String(body || '').trim().split(/\s+/).slice(0, 6).join(' ').slice(0, 60) || 'Message';
    const composeUrl = 'https://mail.google.com/mail/u/0/?view=cm&fs=1'
      + '&to=' + encodeURIComponent(emailAddr)
      + '&su=' + encodeURIComponent(safeSubject)
      + '&body=' + encodeURIComponent(String(body || ''));

    const r = await this.fetchImpl(`${this.baseUrl}/json/new?${encodeURIComponent(composeUrl)}`, { method: 'PUT', signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw Error('Chrome could not open Gmail Compose.');
    const target = await r.json();
    const cdp = new CdpSession(target.webSocketDebuggerUrl, this.WebSocketImpl);
    await cdp.connect();
    try {
      await cdp.send('Page.enable');
      const ready = await this.waitFor(
        cdp,
        `Boolean(Array.from(document.querySelectorAll('div[role="button"].aoO')).find(el => el.offsetParent !== null) && Array.from(document.querySelectorAll('div[role="textbox"][aria-label*="Message Body"], div.Am.Al.editable')).find(el => el.offsetParent !== null))`,
        { timeoutMs: 14000, signal },
      );
      if (ready.signInRequired) return { verified: false, signInRequired: true, source: 'chrome-cdp', message: 'Sign in to Gmail in Chrome first.' };
      if (!ready.ready) throw Error('Gmail Compose did not finish loading.');

      await sleep(500, signal);
      // Ensure body text is present in the editor (in case Gmail hydrated slowly).
      await cdp.eval(`(() => {
        const box = Array.from(document.querySelectorAll('div[role="textbox"][aria-label*="Message Body"], div.Am.Al.editable')).find(el => el.offsetParent !== null);
        if (!box) return false;
        const desired = ${JSON.stringify(String(body || '').trim())};
        if (!(box.innerText || '').trim() && desired) {
          box.focus();
          try { document.execCommand('insertText', false, desired); } catch { box.innerText = desired; box.dispatchEvent(new Event('input', { bubbles: true })); }
        }
        return true;
      })()`);
      await sleep(300, signal);

      const clicked = await this.cdpClickCenter(
        cdp,
        `Array.from(document.querySelectorAll('div[role="button"].aoO, div[role="button"][aria-label^="Send"], div[role="button"][data-tooltip^="Send"]')).find(el => el.offsetParent !== null)`,
      );
      if (!clicked) throw Error('Could not click Send in Gmail Compose.');

      const confirmed = await this.waitFor(
        cdp,
        `(() => {
          const toasts = Array.from(document.querySelectorAll('.bAq, [role="alert"]')).map(e => e.textContent || '').join(' ');
          if (/message sent|sending/i.test(toasts)) return true;
          return !Array.from(document.querySelectorAll('div[role="button"].aoO')).some(el => el.offsetParent !== null);
        })()`,
        { timeoutMs: 10000, signal },
      );
      await sleep(700, signal);
      return {
        verified: !!confirmed.ready,
        status: confirmed.ready ? 'sent' : 'uncertain',
        threadId: 'composed-' + Date.now(),
        to: emailAddr,
        subject: String(subject || ''),
        body: String(body || ''),
        source: 'chrome-cdp',
        sentAt: new Date().toISOString(),
      };
    } finally {
      cdp.close();
      if (target?.id) {
        await this.fetchImpl(`${this.baseUrl}/json/close/${target.id}`, { signal: AbortSignal.timeout(2500) }).catch(() => {});
      }
    }
  }

  async gmailSendReply({ threadId, to, subject, body } = {}, signal) {
    const replyText = String(body || '').trim();
    if (!replyText) throw Error('Provide reply body.');
    if (!await this.ensureRunning('https://mail.google.com/')) {
      return { verified: false, signInRequired: true, setupRequired: true, message: 'Click "Connect Chrome" in Finish setup first.' };
    }
    let resolvedId = this.findCachedThreadId({ threadId, to, subject });
    if (!resolvedId) {
      const emailAddr = String(to || '').match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i)?.[0] || '';
      const searchQ = emailAddr || String(subject || '').replace(/^re:\s*/i, '').trim();
      if (searchQ) {
        const listed = await this.gmailList({ query: searchQ, maxResults: 10 }, signal).catch(() => null);
        if (listed?.signInRequired) return { verified: false, signInRequired: true, source: 'chrome-cdp', message: 'Sign in to Gmail in Chrome first.' };
        resolvedId = this.findCachedThreadId({ threadId, to, subject });
      }
    }

    // If no existing thread matches the recipient/subject, compose and send a fresh email via Gmail's official ?view=cm&fs=1 URL!
    if (!resolvedId) {
      return this.gmailComposeAndSend({ to, subject, body: replyText }, signal);
    }

    const targetUrl = 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(resolvedId);
    return this.withPage('https://mail.google.com', targetUrl, async cdp => {
      const loaded = await this.waitFor(
        cdp,
        `Boolean(Array.from(document.querySelectorAll('h2.hP, span.ams.bkH, [role="button"][aria-label*="Reply"]')).find(el => el.offsetParent !== null))`,
        { timeoutMs: 12000, signal },
      );
      if (loaded.signInRequired) return { verified: false, signInRequired: true, source: 'chrome-cdp', message: 'Sign in to Gmail in Chrome first.' };

      const opened = await cdp.eval(`(() => {
        const vis = sel => Array.from(document.querySelectorAll(sel)).find(el => el.offsetParent !== null);
        if (vis('div[role="textbox"][aria-label*="Message Body"], div.Am.Al.editable')) return true;
        const btn = vis('span.ams.bkH, [role="button"][aria-label="Reply"], [role="button"][aria-label^="Reply"], [data-tooltip^="Reply"]');
        if (btn) { btn.click(); return true; }
        return false;
      })()`);
      if (!opened) throw Error('Could not open the Reply editor in Gmail.');

      const editorReady = await this.waitFor(
        cdp,
        `Boolean(Array.from(document.querySelectorAll('div[role="textbox"][aria-label*="Message Body"], div.Am.Al.editable')).find(el => el.offsetParent !== null))`,
        { timeoutMs: 7000, signal },
      );
      if (!editorReady.ready) throw Error('Gmail reply editor did not open.');

      const typed = await cdp.eval(`(() => {
        const vis = sel => Array.from(document.querySelectorAll(sel)).find(el => el.offsetParent !== null);
        const text = ${JSON.stringify(replyText)};
        const box = vis('div[role="textbox"][aria-label*="Message Body"], div.Am.Al.editable');
        if (!box) return false;
        box.focus();
        try {
          document.execCommand('selectAll', false, null);
          document.execCommand('insertText', false, text);
        } catch {
          box.innerText = text;
          box.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return true;
      })()`);
      if (!typed) throw Error('Could not fill the Gmail reply editor.');
      await sleep(300, signal);

      const clicked = await this.cdpClickCenter(
        cdp,
        `Array.from(document.querySelectorAll('div[role="button"].aoO, div[role="button"][aria-label^="Send"], div[role="button"][data-tooltip^="Send"]')).find(el => el.offsetParent !== null)`,
      );
      if (!clicked) throw Error('Could not click Send in Gmail.');

      const confirmed = await this.waitFor(
        cdp,
        `(() => {
          const toasts = Array.from(document.querySelectorAll('.bAq, [role="alert"]')).map(e => e.textContent || '').join(' ');
          if (/message sent/i.test(toasts)) return true;
          return !Array.from(document.querySelectorAll('div[role="textbox"][aria-label*="Message Body"], div.Am.Al.editable')).some(el => el.offsetParent !== null);
        })()`,
        { timeoutMs: 10000, signal },
      );
      return {
        verified: !!confirmed.ready,
        status: confirmed.ready ? 'sent' : 'uncertain',
        threadId: resolvedId,
        to: String(to || ''),
        subject: String(subject || ''),
        body: replyText,
        source: 'chrome-cdp',
        sentAt: new Date().toISOString(),
      };
    }, signal);
  }

  async readWebApp({ app, url } = {}, signal) {
    const targetUrl = resolveTargetUrl({ app, url });
    if (!await this.ensureRunning(targetUrl)) {
      return {
        signedIn: false,
        signInRequired: true,
        setupRequired: true,
        source: 'chrome-cdp',
        message: 'Click "Connect Chrome" in the Finish setup window first.',
      };
    }
    const origin = new URL(targetUrl).origin;
    return this.withPage(origin, targetUrl, async cdp => {
      await sleep(1000, signal);
      const curUrl = await cdp.eval('location.href').catch(() => targetUrl);
      if (isGoogleLoginUrl(curUrl) || /\/login\b|\/signin\b/i.test(curUrl)) {
        return {
          signedIn: false,
          signInRequired: true,
          url: curUrl,
          source: 'chrome-cdp',
          message: `Sign in to ${app || new URL(targetUrl).hostname} in Chrome first, then ask me again.`,
        };
      }
      const page = await cdp.eval(`(() => {
        const main = document.querySelector('main, [role="main"], article') || document.body;
        const clone = main ? main.cloneNode(true) : null;
        if (clone) clone.querySelectorAll('script,style,noscript,svg,iframe').forEach(n => n.remove());
        const text = ((clone?.innerText || clone?.textContent || '') + '')
          .replace(/[ \\t]+/g, ' ')
          .replace(/\\n{3,}/g, '\\n\\n')
          .trim()
          .slice(0, 12000);
        return { title: (document.title || '').trim(), url: location.href, text };
      })()`);
      return {
        signedIn: true,
        source: 'chrome-cdp',
        title: page?.title || app || targetUrl,
        url: page?.url || curUrl,
        text: page?.text || '',
        observedAt: new Date().toISOString(),
      };
    }, signal);
  }
}

module.exports = {
  ChromeCdpBridge,
  CdpSession,
  findChromeExecutable,
  isGoogleLoginUrl,
  buildGmailUrl,
  resolveTargetUrl,
};
