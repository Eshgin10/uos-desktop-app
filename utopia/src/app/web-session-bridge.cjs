const { safeWebURL } = require('./context-store.cjs');

const PARTITION = 'persist:uos-chrome';
const GMAIL_INBOX_URL = 'https://mail.google.com/mail/u/0/#inbox';
const KNOWN_WEB_APPS = {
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

function cleanUserAgent(ua) {
  return String(ua || '')
    .replace(/\s+Electron\/[\d.]+/g, '')
    .replace(/\s+Utopia\/[\d.]+/g, '');
}

function isGoogleSignInUrl(url) {
  try {
    const u = new URL(String(url || ''));
    return u.hostname === 'accounts.google.com' || /\/ServiceLogin|\/signin|\/v3\/signin/i.test(u.pathname);
  } catch {
    return false;
  }
}

function buildGmailListUrl(query) {
  const q = String(query || '').trim();
  if (!q || /^newer_than:\d+[dh]\s+in:inbox$/i.test(q) || /^in:inbox$/i.test(q)) {
    return GMAIL_INBOX_URL;
  }
  return 'https://mail.google.com/mail/u/0/#search/' + encodeURIComponent(q);
}

function resolveAppTarget({ app, url } = {}) {
  if (typeof url === 'string' && url.trim()) {
    const safe = safeWebURL(url.trim());
    if (!safe) throw Error('Only HTTP or HTTPS web app URLs are supported.');
    return safe;
  }
  const key = String(app || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (KNOWN_WEB_APPS[key]) return KNOWN_WEB_APPS[key];
  throw Error('Specify a known web app (gmail, calendar, notion, slack, discord, teams, github, figma) or an HTTPS URL.');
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

class WebSessionBridge {
  constructor({ WebContentsView, session, getOpenView = () => null } = {}) {
    this.WebContentsView = WebContentsView;
    this.session = session;
    this.getOpenView = getOpenView;
    this.bgViews = new Map();
    this.lastGmailEmail = '';
  }

  async hasGoogleSession() {
    try {
      if (!this.session?.fromPartition) return false;
      const ses = this.session.fromPartition(PARTITION);
      const cookies = await ses.cookies.get({ domain: 'google.com' });
      const authNames = new Set(['SID', 'SAPISID', '__Secure-1PSID', '__Secure-3PSID', 'HSID']);
      return Array.isArray(cookies) && cookies.some(c => authNames.has(c?.name) && c?.value);
    } catch {
      return false;
    }
  }

  async gmailStatus() {
    const signedIn = await this.hasGoogleSession();
    return {
      connected: signedIn,
      mode: signedIn ? 'session' : 'none',
      email: this.lastGmailEmail || '',
    };
  }

  ensureWorkerView(key) {
    const existing = this.bgViews.get(key);
    if (existing && !existing.webContents.isDestroyed()) return existing;
    if (!this.WebContentsView) throw Error('Embedded web session is unavailable in this environment.');
    const view = new this.WebContentsView({
      webPreferences: {
        partition: PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const wc = view.webContents;
    if (typeof wc.setAudioMuted === 'function') wc.setAudioMuted(true);
    if (typeof wc.setUserAgent === 'function' && typeof wc.getUserAgent === 'function') {
      wc.setUserAgent(cleanUserAgent(wc.getUserAgent()));
    }
    this.bgViews.set(key, view);
    return view;
  }

  async navigateAndWait(wc, targetUrl, { timeoutMs = 15000, signal } = {}) {
    if (signal?.aborted) throw Error('Cancelled.');
    const current = typeof wc.getURL === 'function' ? wc.getURL() : '';
    const sameBase = current && current.split('#')[0] === targetUrl.split('#')[0];
    if (sameBase && targetUrl.includes('#')) {
      const hash = targetUrl.slice(targetUrl.indexOf('#'));
      await wc.executeJavaScript(`window.location.hash = ${JSON.stringify(hash)}; true;`).catch(() => {});
      await sleep(700, signal);
      return;
    }
    const loadDone = new Promise(resolve => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        wc.removeListener?.('did-finish-load', finish);
        wc.removeListener?.('did-stop-loading', finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      wc.once?.('did-finish-load', finish);
      wc.once?.('did-stop-loading', finish);
    });
    await wc.loadURL(targetUrl).catch(() => {});
    await loadDone;
  }

  async waitForCondition(wc, jsExpr, { timeoutMs = 12000, pollMs = 350, signal } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw Error('Cancelled.');
      const url = typeof wc.getURL === 'function' ? wc.getURL() : '';
      if (isGoogleSignInUrl(url)) return { signInRequired: true, url };
      try {
        const res = await wc.executeJavaScript(jsExpr);
        if (res) return { ready: true, value: res, url };
      } catch {}
      await sleep(pollMs, signal);
    }
    const url = typeof wc.getURL === 'function' ? wc.getURL() : '';
    if (isGoogleSignInUrl(url)) return { signInRequired: true, url };
    return { ready: false, url };
  }

  getGmailWebContents() {
    const openGmail = this.getOpenView('gmail');
    if (openGmail && !openGmail.webContents.isDestroyed()) {
      const u = openGmail.webContents.getURL?.() || '';
      if (u.includes('mail.google.com')) return openGmail.webContents;
    }
    const openChrome = this.getOpenView('chrome');
    if (openChrome && !openChrome.webContents.isDestroyed()) {
      const u = openChrome.webContents.getURL?.() || '';
      if (u.includes('mail.google.com')) return openChrome.webContents;
    }
    return this.ensureWorkerView('gmail').webContents;
  }

  async gmailList({ query = '', maxResults = 15 } = {}, signal) {
    const limit = Math.max(1, Math.min(25, Number(maxResults) || 15));
    const wc = this.getGmailWebContents();
    const targetUrl = buildGmailListUrl(query);
    await this.navigateAndWait(wc, targetUrl, { timeoutMs: 16000, signal });

    const state = await this.waitForCondition(
      wc,
      `Boolean(document.querySelector('tr.zA, [role="main"] [role="row"], [role="main"] .TC'))`,
      { timeoutMs: 13000, signal },
    );

    if (state.signInRequired) {
      return {
        signedIn: false,
        signInRequired: true,
        url: 'https://mail.google.com/',
        source: 'uos-session',
        message: 'Sign in to Gmail once inside UOS Chrome (no API keys needed), then ask me again.',
        count: 0,
        messages: [],
      };
    }

    const extracted = await wc.executeJavaScript(`(() => {
      const titleMatch = (document.title || '').match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,})/);
      const email = titleMatch ? titleMatch[1] : '';
      const rows = Array.from(document.querySelectorAll('tr.zA')).slice(0, ${limit});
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
        const unread = row.classList.contains('zE');
        return {
          id: threadId,
          threadId,
          from: from.slice(0, 180),
          subject: subject.slice(0, 220),
          snippet: snippet.slice(0, 320),
          body: snippet.slice(0, 1200),
          date: date.slice(0, 100),
          unread,
        };
      });
      return { email, messages };
    })()`);

    if (extracted?.email) this.lastGmailEmail = extracted.email;
    const messages = Array.isArray(extracted?.messages) ? extracted.messages : [];
    return {
      signedIn: true,
      source: 'uos-session',
      email: extracted?.email || this.lastGmailEmail || '',
      query: query || 'inbox',
      count: messages.length,
      messages,
      observedAt: new Date().toISOString(),
    };
  }

  async gmailRead({ id, threadId } = {}, signal) {
    const targetId = String(threadId || id || '').trim();
    if (!targetId) throw Error('Provide an email id or threadId from mail_list.');
    const wc = this.getGmailWebContents();

    if (/^row-\d+$/.test(targetId)) {
      const idx = Number(targetId.slice(4));
      await wc.executeJavaScript(`(() => { const rows = document.querySelectorAll('tr.zA'); if (rows[${idx}]) rows[${idx}].click(); })()`);
      await sleep(900, signal);
    } else {
      await this.navigateAndWait(wc, 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(targetId), { timeoutMs: 14000, signal });
    }

    const state = await this.waitForCondition(
      wc,
      `Boolean(document.querySelector('h2.hP, .a3s.aiL, .ii.gt'))`,
      { timeoutMs: 10000, signal },
    );
    if (state.signInRequired) {
      return { signedIn: false, signInRequired: true, message: 'Sign in to Gmail once inside UOS Chrome first.' };
    }

    const detail = await wc.executeJavaScript(`(() => {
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
      const body = bodies.join('\\n\\n---\\n\\n').slice(0, 6000);
      return { subject, from, date, body };
    })()`);

    return {
      id: targetId,
      threadId: targetId,
      source: 'uos-session',
      from: detail?.from || '',
      subject: detail?.subject || '(No subject)',
      date: detail?.date || '',
      body: detail?.body || '',
      observedAt: new Date().toISOString(),
    };
  }

  async gmailSendReply({ threadId, to, subject, body } = {}, signal) {
    const targetId = String(threadId || '').trim();
    const replyText = String(body || '').trim();
    if (!targetId || !replyText) throw Error('Provide threadId and reply body.');
    const wc = this.getGmailWebContents();

    if (/^row-\d+$/.test(targetId)) {
      const idx = Number(targetId.slice(4));
      await wc.executeJavaScript(`(() => { const rows = document.querySelectorAll('tr.zA'); if (rows[${idx}]) rows[${idx}].click(); })()`);
      await sleep(900, signal);
    } else {
      await this.navigateAndWait(wc, 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(targetId), { timeoutMs: 14000, signal });
    }

    const loaded = await this.waitForCondition(
      wc,
      `Boolean(document.querySelector('h2.hP, [aria-label="Reply"], span.ams.bkH'))`,
      { timeoutMs: 10000, signal },
    );
    if (loaded.signInRequired) {
      return { verified: false, signInRequired: true, message: 'Sign in to Gmail once inside UOS Chrome first.' };
    }

    const openedReply = await wc.executeJavaScript(`(() => {
      const existing = document.querySelector('div[role="textbox"][aria-label*="Message Body"], div.Am.Al.editable');
      if (existing) return true;
      const btn = document.querySelector('span.ams.bkH, [role="button"][aria-label="Reply"], [data-tooltip="Reply"]');
      if (btn) { btn.click(); return true; }
      return false;
    })()`);
    if (!openedReply) throw Error('Could not find the Reply button on this email thread.');

    const editorReady = await this.waitForCondition(
      wc,
      `Boolean(document.querySelector('div[role="textbox"][aria-label*="Message Body"], div.Am.Al.editable'))`,
      { timeoutMs: 7000, signal },
    );
    if (!editorReady.ready) throw Error('Gmail reply editor did not open.');

    const sent = await wc.executeJavaScript(`(() => {
      const text = ${JSON.stringify(replyText)};
      const box = document.querySelector('div[role="textbox"][aria-label*="Message Body"], div.Am.Al.editable');
      if (!box) return { ok: false, reason: 'missing_box' };
      box.focus();
      try {
        document.execCommand('selectAll', false, null);
        document.execCommand('insertText', false, text);
      } catch {
        box.innerText = text;
        box.dispatchEvent(new Event('input', { bubbles: true }));
      }
      const sendBtn = document.querySelector('div[role="button"][aria-label^="Send"], div[data-tooltip^="Send"]');
      if (!sendBtn) return { ok: false, reason: 'missing_send' };
      sendBtn.click();
      return { ok: true };
    })()`);
    if (!sent?.ok) throw Error('Could not click Send inside Gmail.');

    const confirmed = await this.waitForCondition(
      wc,
      `(() => {
        const toast = (document.querySelector('.bAq, [role="alert"]')?.textContent || '');
        if (/message sent/i.test(toast)) return true;
        return !document.querySelector('div[role="textbox"][aria-label*="Message Body"]');
      })()`,
      { timeoutMs: 8000, signal },
    );

    return {
      verified: !!confirmed.ready,
      status: confirmed.ready ? 'sent' : 'uncertain',
      threadId: targetId,
      to: String(to || ''),
      subject: String(subject || ''),
      body: replyText,
      source: 'uos-session',
      sentAt: new Date().toISOString(),
    };
  }

  async readWebApp({ app, url } = {}, signal) {
    const targetUrl = resolveAppTarget({ app, url });
    const key = String(app || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '') || 'webapp';
    const openView = this.getOpenView(key) || (key === 'chrome' ? this.getOpenView('chrome') : null);
    const wc = openView && !openView.webContents.isDestroyed()
      ? openView.webContents
      : this.ensureWorkerView(key).webContents;

    const current = typeof wc.getURL === 'function' ? wc.getURL() : '';
    const needLoad = !current || !current.startsWith(new URL(targetUrl).origin);
    if (needLoad) {
      await this.navigateAndWait(wc, targetUrl, { timeoutMs: 15000, signal });
      await sleep(1000, signal);
    }

    const finalUrl = typeof wc.getURL === 'function' ? wc.getURL() : targetUrl;
    if (isGoogleSignInUrl(finalUrl) || /\/login\b|\/signin\b/i.test(finalUrl)) {
      return {
        signedIn: false,
        signInRequired: true,
        url: finalUrl,
        source: 'uos-session',
        message: `Sign in to ${app || new URL(targetUrl).hostname} once inside UOS Chrome, then ask me again.`,
      };
    }

    const page = await wc.executeJavaScript(`(() => {
      const main = document.querySelector('main, [role="main"], article') || document.body;
      const clone = main ? main.cloneNode(true) : null;
      if (clone) {
        clone.querySelectorAll('script,style,noscript,svg,iframe').forEach(n => n.remove());
      }
      const text = ((clone?.innerText || clone?.textContent || '') + '')
        .replace(/[ \\t]+/g, ' ')
        .replace(/\\n{3,}/g, '\\n\\n')
        .trim()
        .slice(0, 12000);
      return { title: (document.title || '').trim(), url: location.href, text };
    })()`);

    return {
      signedIn: true,
      source: 'uos-session',
      title: page?.title || app || targetUrl,
      url: page?.url || finalUrl,
      text: page?.text || '',
      observedAt: new Date().toISOString(),
    };
  }

  destroy() {
    for (const view of this.bgViews.values()) {
      try {
        if (!view.webContents.isDestroyed()) view.webContents.close();
      } catch {}
    }
    this.bgViews.clear();
  }
}

module.exports = {
  WebSessionBridge,
  PARTITION,
  KNOWN_WEB_APPS,
  cleanUserAgent,
  isGoogleSignInUrl,
  buildGmailListUrl,
  resolveAppTarget,
};
