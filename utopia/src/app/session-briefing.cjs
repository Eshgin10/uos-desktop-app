'use strict';

function withTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Timed out')), Math.max(50, Number(ms) || 2500));
  });
  return Promise.race([Promise.resolve().then(() => promise), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function buildGreeting(nowDate, firstName) {
  const hour = nowDate.getHours();
  const base = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const cleanName = typeof firstName === 'string' ? firstName.trim() : '';
  return cleanName ? `${base}, ${cleanName}` : base;
}

function formatDue(dueAt, nowDate) {
  if (!dueAt) return '';
  const dueMs = Date.parse(dueAt);
  if (!Number.isFinite(dueMs)) return '';
  const due = new Date(dueMs);
  const nowMs = nowDate.getTime();
  const timeStr = due.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const sameDay =
    due.getFullYear() === nowDate.getFullYear() &&
    due.getMonth() === nowDate.getMonth() &&
    due.getDate() === nowDate.getDate();

  if (dueMs < nowMs) {
    return sameDay ? `Overdue (${timeStr})` : `Overdue (${due.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })})`;
  }
  if (sameDay) {
    return `Due today at ${timeStr}`;
  }
  const tomorrow = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + 1);
  const isTomorrow =
    due.getFullYear() === tomorrow.getFullYear() &&
    due.getMonth() === tomorrow.getMonth() &&
    due.getDate() === tomorrow.getDate();
  if (isTomorrow) {
    return `Due tomorrow at ${timeStr}`;
  }
  return `Due ${due.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

function buildSubjectsPreview(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return '';
  const parts = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    const subj = String(msg.subject || '').trim();
    const from = String(msg.from || '').trim();
    const label = subj || from;
    if (label) parts.push(label);
    if (parts.length >= 3) break;
  }
  return parts.join(' · ').slice(0, 140);
}

const PRIMARY_UNREAD_QUERY = 'in:inbox category:primary is:unread newer_than:2d';

async function fetchUnreadMail({ gmail, chromeCdp, mailTimeoutMs }) {
  try {
    const oauthStatus = typeof gmail?.status === 'function' ? gmail.status() : null;
    if (oauthStatus?.connected && typeof gmail.listMessages === 'function') {
      const res = await withTimeout(
        gmail.listMessages({ query: PRIMARY_UNREAD_QUERY, maxResults: 5 }),
        mailTimeoutMs,
      );
      return res;
    }

    if (chromeCdp && typeof chromeCdp.status === 'function') {
      const st = await withTimeout(chromeCdp.status(), mailTimeoutMs);
      if (st?.running && st?.connected) {
        const listFn =
          typeof chromeCdp.gmailList === 'function'
            ? chromeCdp.gmailList.bind(chromeCdp)
            : typeof chromeCdp.listGmail === 'function'
              ? chromeCdp.listGmail.bind(chromeCdp)
              : null;
        if (listFn) {
          const res = await withTimeout(
            listFn({ query: PRIMARY_UNREAD_QUERY, maxResults: 5 }),
            mailTimeoutMs,
          );
          return res;
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function buildSessionBriefing({
  brain = null,
  brainUserId = 'local-user',
  store = null,
  gmail = null,
  chromeCdp = null,
  now = new Date(),
  mailTimeoutMs = 2500,
} = {}) {
  const rawDate = now instanceof Date ? now : new Date(now);
  const nowDate = Number.isFinite(rawDate.getTime()) ? rawDate : new Date();

  let firstName = '';
  try {
    const fact = brain?.getFact?.(brainUserId, 'first_name');
    if (fact && typeof fact.value === 'string') {
      firstName = fact.value.trim();
    }
  } catch {
    firstName = '';
  }

  const greeting = buildGreeting(nowDate, firstName);
  const items = [];

const NOISE_SENDER_RE = /\b(no-?reply|donotreply|notifications?|mailer-daemon|newsletter|marketing|updates?@|news@|promo|alerts?@|info@|support@|automated)\b/i;
const NOISE_SUBJECT_RE = /\b(someone who you may know|in your feed|order shipped|tracking number|preview is ready|unsubscribe|cashback|days left|off your|special offer|receipt for your|verify your email|security alert|digest)\b/i;

function isActionableEmail(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.unread === false) return false;
  const from = String(msg.from || '');
  const subject = String(msg.subject || '');
  if (NOISE_SENDER_RE.test(from)) return false;
  if (NOISE_SUBJECT_RE.test(subject)) return false;
  return Boolean(subject.trim() || from.trim());
}

  // 1. Recent Primary unread emails (guarded by mailTimeoutMs, never auto-launching Chrome)
  const mailRes = await fetchUnreadMail({ gmail, chromeCdp, mailTimeoutMs });
  if (mailRes && typeof mailRes === 'object') {
    const rawMessages = Array.isArray(mailRes.messages) ? mailRes.messages : [];
    const messages = rawMessages.filter(isActionableEmail);
    const unreadCount = messages.length;
    if (unreadCount > 0) {
      items.push({
        kind: 'mail',
        badge: 'Mail',
        title:
          unreadCount === 1
            ? 'You have 1 new unread email'
            : `You have ${unreadCount} new unread emails`,
        detail: buildSubjectsPreview(messages),
        actionPrompt: 'Check my recent Primary unread emails and summarize what needs a reply.',
      });
    }
  }

  // 2. Active Brain workflows (up to 3)
  try {
    if (brain && typeof brain.getActiveWorkflows === 'function') {
      const wfRes = brain.getActiveWorkflows(brainUserId, { maxItems: 3 });
      const rawWorkflows = Array.isArray(wfRes)
        ? wfRes
        : Array.isArray(wfRes?.workflows)
          ? wfRes.workflows
          : [];
      const activeWorkflows = rawWorkflows
        .filter(wf => wf && (!wf.status || wf.status === 'active' || wf.status === 'waiting'))
        .slice(0, 3);
      for (const wf of activeWorkflows) {
        const title = String(wf.title || 'Untitled workflow').trim();
        items.push({
          kind: 'workflow',
          badge: 'In progress',
          title,
          detail: String(wf.summary || '').trim().slice(0, 140),
          actionPrompt: `Let's continue my task: ${title}`,
          workflowId: wf.workflow_id,
        });
      }
    }
  } catch {
    // Ignore Brain errors so briefing remains resilient
  }

  // 3. Open reminders / tasks (sorted by dueAt asc, up to 3)
  try {
    const reminders = Array.isArray(store?.data?.reminders) ? store.data.reminders : [];
    const openReminders = reminders
      .filter(r => r && !r.done && r.status !== 'done' && typeof r.title === 'string' && r.title.trim())
      .sort((a, b) => {
        const aMs = Date.parse(a.dueAt);
        const bMs = Date.parse(b.dueAt);
        const aValid = Number.isFinite(aMs);
        const bValid = Number.isFinite(bMs);
        if (aValid && bValid) return aMs - bMs;
        if (aValid) return -1;
        if (bValid) return 1;
        return 0;
      })
      .slice(0, 3);

    for (const r of openReminders) {
      const title = r.title.trim();
      items.push({
        kind: 'task',
        badge: 'Task',
        title,
        detail: formatDue(r.dueAt, nowDate),
        actionPrompt: `Help me complete my task: ${title}`,
      });
    }
  } catch {
    // Ignore reminder errors
  }

  const hasPending = items.length > 0;
  const idleHeadlines = [
    "What's up?",
    "What's on your mind?",
    'What are we working on today?',
  ];
  const headline = hasPending
    ? "Here's what's waiting for you today."
    : idleHeadlines[nowDate.getMinutes() % idleHeadlines.length];
  const suggestions = [];

  return {
    greeting,
    headline,
    hasPending,
    items,
    suggestions,
  };
}

module.exports = { buildSessionBriefing };
