// Fixed, bounded workspace adapters for the user's real signed-in Chrome browser.
// Runs only after the user clicks "Allow UOS across my Chrome apps" once.
// Never accepts arbitrary scripts, selectors, or password fields from the model.

const WORKSPACE_APP_URLS = {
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

async function workspaceAllowed() {
  try {
    const { workspaceEnabled } = await chrome.storage.local.get('workspaceEnabled');
    if (!workspaceEnabled) return false;
    return await chrome.permissions.contains({ origins: ['https://*/*'] });
  } catch {
    return false;
  }
}

function isGoogleLoginUrl(url) {
  try {
    const u = new URL(String(url || ''));
    return u.hostname === 'accounts.google.com' || /\/ServiceLogin|\/signin|\/v3\/signin/i.test(u.pathname);
  } catch {
    return false;
  }
}

function gmailTargetUrl(query) {
  const q = String(query || '').trim();
  if (!q || /^newer_than:\d+[dh]\s+in:inbox$/i.test(q) || /^in:inbox$/i.test(q)) {
    return 'https://mail.google.com/mail/u/0/#inbox';
  }
  return 'https://mail.google.com/mail/u/0/#search/' + encodeURIComponent(q);
}

function resolveWorkspaceUrl({ app, url } = {}) {
  if (typeof url === 'string' && url.trim()) {
    const u = new URL(url.trim());
    if (u.protocol !== 'https:') throw Error('Only HTTPS web apps are supported.');
    return u.href;
  }
  const key = String(app || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (WORKSPACE_APP_URLS[key]) return WORKSPACE_APP_URLS[key];
  throw Error('Specify a web app (gmail, calendar, notion, slack, discord, teams, github, figma) or HTTPS URL.');
}

async function waitTabComplete(tabId, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'complete' && tab.url && tab.url !== 'about:blank') return tab;
    await pause(300);
  }
  return await chrome.tabs.get(tabId);
}

async function openOrReuseTab(originPrefix, targetUrl) {
  const tabs = await chrome.tabs.query({ url: originPrefix + '/*' });
  const existing = tabs.find(t => Number.isInteger(t.id));
  if (existing) {
    const current = existing.url || '';
    if (targetUrl && current !== targetUrl) {
      if (current.split('#')[0] === targetUrl.split('#')[0] && targetUrl.includes('#')) {
        const hash = targetUrl.slice(targetUrl.indexOf('#'));
        await chrome.scripting.executeScript({
          target: { tabId: existing.id },
          args: [hash],
          func: h => { window.location.hash = h; },
        }).catch(() => {});
        await pause(700);
      } else {
        await chrome.tabs.update(existing.id, { url: targetUrl });
        await waitTabComplete(existing.id, 15000);
      }
    }
    return { tabId: existing.id, created: false };
  }
  const tab = await chrome.tabs.create({ url: targetUrl, active: false });
  if (!Number.isInteger(tab?.id)) throw Error('Chrome could not open a background tab.');
  await waitTabComplete(tab.id, 16000);
  return { tabId: tab.id, created: true };
}

async function waitScriptCheck(tabId, checkFn, timeoutMs = 13000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId);
    if (isGoogleLoginUrl(tab.url)) return { signInRequired: true, url: tab.url };
    try {
      const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: checkFn });
      if (res?.result) return { ready: true, value: res.result, url: tab.url };
    } catch {}
    await pause(400);
  }
  const tab = await chrome.tabs.get(tabId);
  if (isGoogleLoginUrl(tab.url)) return { signInRequired: true, url: tab.url };
  return { ready: false, url: tab.url };
}

async function workspaceGmailList(args = {}) {
  const limit = Math.max(1, Math.min(25, Number(args.maxResults) || 15));
  const targetUrl = gmailTargetUrl(args.query);
  const { tabId, created } = await openOrReuseTab('https://mail.google.com', targetUrl);
  try {
    const state = await waitScriptCheck(
      tabId,
      () => Boolean(document.querySelector('tr.zA, [role="main"] [role="row"], [role="main"] .TC')),
      14000,
    );
    if (state.signInRequired) {
      return {
        signedIn: false,
        signInRequired: true,
        source: 'chrome-companion',
        message: 'Sign in to Gmail in Chrome first, then ask me again.',
        count: 0,
        messages: [],
      };
    }
    const [extracted] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [limit],
      func: maxCount => {
        const titleMatch = (document.title || '').match(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/);
        const email = titleMatch ? titleMatch[1] : '';
        const rows = Array.from(document.querySelectorAll('tr.zA')).slice(0, maxCount);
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
          const snippet = (snippetEl?.textContent || '').replace(/^\s*[-–—]\s*/, '').trim();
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
      },
    });
    const data = extracted?.result || { email: '', messages: [] };
    return {
      signedIn: true,
      source: 'chrome-companion',
      email: data.email || '',
      query: args.query || 'inbox',
      count: data.messages.length,
      messages: data.messages,
      observedAt: new Date().toISOString(),
    };
  } finally {
    if (created) try { await chrome.tabs.remove(tabId); } catch {}
  }
}

async function workspaceGmailRead(args = {}) {
  const targetId = String(args.threadId || args.id || '').trim();
  if (!targetId) throw Error('Provide an email id or threadId from mail_list.');
  const targetUrl = /^row-\d+$/.test(targetId)
    ? 'https://mail.google.com/mail/u/0/#inbox'
    : 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(targetId);
  const { tabId, created } = await openOrReuseTab('https://mail.google.com', targetUrl);
  try {
    if (/^row-\d+$/.test(targetId)) {
      await waitScriptCheck(tabId, () => Boolean(document.querySelector('tr.zA')), 10000);
      const idx = Number(targetId.slice(4));
      await chrome.scripting.executeScript({
        target: { tabId },
        args: [idx],
        func: i => { const rows = document.querySelectorAll('tr.zA'); if (rows[i]) rows[i].click(); },
      });
      await pause(900);
    }
    const state = await waitScriptCheck(tabId, () => Boolean(document.querySelector('h2.hP, .a3s.aiL, .ii.gt')), 11000);
    if (state.signInRequired) return { signedIn: false, signInRequired: true, source: 'chrome-companion', message: 'Sign in to Gmail in Chrome first.' };

    const [extracted] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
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
        return { subject, from, date, body: bodies.join('\n\n---\n\n').slice(0, 6000) };
      },
    });
    const detail = extracted?.result || {};
    return {
      id: targetId,
      threadId: targetId,
      source: 'chrome-companion',
      from: detail.from || '',
      subject: detail.subject || '(No subject)',
      date: detail.date || '',
      body: detail.body || '',
      observedAt: new Date().toISOString(),
    };
  } finally {
    if (created) try { await chrome.tabs.remove(tabId); } catch {}
  }
}

async function workspaceGmailSendReply(args = {}) {
  const targetId = String(args.threadId || '').trim();
  const replyText = String(args.body || '').trim();
  if (!targetId || !replyText) throw Error('Provide threadId and reply body.');
  const targetUrl = /^row-\d+$/.test(targetId)
    ? 'https://mail.google.com/mail/u/0/#inbox'
    : 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(targetId);
  const { tabId, created } = await openOrReuseTab('https://mail.google.com', targetUrl);
  try {
    if (/^row-\d+$/.test(targetId)) {
      await waitScriptCheck(tabId, () => Boolean(document.querySelector('tr.zA')), 10000);
      const idx = Number(targetId.slice(4));
      await chrome.scripting.executeScript({
        target: { tabId },
        args: [idx],
        func: i => { const rows = document.querySelectorAll('tr.zA'); if (rows[i]) rows[i].click(); },
      });
      await pause(900);
    }
    const loaded = await waitScriptCheck(tabId, () => Boolean(document.querySelector('h2.hP, [aria-label="Reply"], span.ams.bkH')), 11000);
    if (loaded.signInRequired) return { verified: false, signInRequired: true, source: 'chrome-companion', message: 'Sign in to Gmail in Chrome first.' };

    const [opened] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        if (document.querySelector('div[role="textbox"][aria-label*="Message Body"], div.Am.Al.editable')) return true;
        const btn = document.querySelector('span.ams.bkH, [role="button"][aria-label="Reply"], [data-tooltip="Reply"]');
        if (btn) { btn.click(); return true; }
        return false;
      },
    });
    if (!opened?.result) throw Error('Could not open the Reply editor in Gmail.');

    const editorReady = await waitScriptCheck(
      tabId,
      () => Boolean(document.querySelector('div[role="textbox"][aria-label*="Message Body"], div.Am.Al.editable')),
      7000,
    );
    if (!editorReady.ready) throw Error('Gmail reply editor did not open.');

    const [sent] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [replyText],
      func: text => {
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
      },
    });
    if (!sent?.result?.ok) throw Error('Could not click Send in Gmail.');

    const confirmed = await waitScriptCheck(
      tabId,
      () => {
        const toast = document.querySelector('.bAq, [role="alert"]')?.textContent || '';
        if (/message sent/i.test(toast)) return true;
        return !document.querySelector('div[role="textbox"][aria-label*="Message Body"]');
      },
      9000,
    );
    return {
      verified: !!confirmed.ready,
      status: confirmed.ready ? 'sent' : 'uncertain',
      threadId: targetId,
      to: String(args.to || ''),
      subject: String(args.subject || ''),
      body: replyText,
      source: 'chrome-companion',
      sentAt: new Date().toISOString(),
    };
  } finally {
    if (created) try { await chrome.tabs.remove(tabId); } catch {}
  }
}

async function workspaceWebAppRead(args = {}) {
  const targetUrl = resolveWorkspaceUrl(args);
  const origin = new URL(targetUrl).origin;
  const { tabId, created } = await openOrReuseTab(origin, targetUrl);
  try {
    await pause(1000);
    const tab = await chrome.tabs.get(tabId);
    if (isGoogleLoginUrl(tab.url) || /\/login\b|\/signin\b/i.test(tab.url || '')) {
      return {
        signedIn: false,
        signInRequired: true,
        url: tab.url,
        source: 'chrome-companion',
        message: `Sign in to ${args.app || new URL(targetUrl).hostname} in Chrome first, then ask me again.`,
      };
    }
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const main = document.querySelector('main, [role="main"], article') || document.body;
        const clone = main ? main.cloneNode(true) : null;
        if (clone) clone.querySelectorAll('script,style,noscript,svg,iframe').forEach(n => n.remove());
        const text = ((clone?.innerText || clone?.textContent || '') + '')
          .replace(/[ \t]+/g, ' ')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
          .slice(0, 12000);
        return { title: (document.title || '').trim(), url: location.href, text };
      },
    });
    const page = res?.result || {};
    return {
      signedIn: true,
      source: 'chrome-companion',
      title: page.title || args.app || targetUrl,
      url: page.url || tab.url || targetUrl,
      text: page.text || '',
      observedAt: new Date().toISOString(),
    };
  } finally {
    if (created) try { await chrome.tabs.remove(tabId); } catch {}
  }
}

async function runWorkspaceJob(job) {
  if (!await workspaceAllowed()) {
    return {
      signedIn: false,
      signInRequired: true,
      companionRequired: true,
      source: 'chrome-companion',
      message: 'Open the Utopia Companion in Chrome and click "Allow UOS across my Chrome apps" once.',
    };
  }
  await activeJob(job.id);
  if (job.type === 'gmail_list') return workspaceGmailList(job.args);
  if (job.type === 'gmail_read') return workspaceGmailRead(job.args);
  if (job.type === 'gmail_send_reply') return workspaceGmailSendReply(job.args);
  if (job.type === 'web_app_read') return workspaceWebAppRead(job.args);
  throw Error('Unsupported workspace job.');
}
