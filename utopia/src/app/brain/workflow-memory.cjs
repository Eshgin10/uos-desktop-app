'use strict';

const { DEFAULT_CONFIG } = require('./config.cjs');
const {
  generateUlid,
  estimateTokens,
  truncateToTokens,
  scrubSensitiveData,
  scrubSensitiveObject,
  normalizeIsoDate,
  tokenizeText,
} = require('./utils.cjs');

const MS_PER_DAY = 86400000;

const WORKFLOW_TO_EVENT_TYPE = {
  travel_booking: 'booking',
  shopping: 'purchase',
  appointment: 'appointment',
  generic: 'decision',
};

const SIGNIFICANT_STATE_KEYS = [
  'options',
  'results',
  'search_results',
  'quotes',
  'candidates',
  'shortlist',
  'comparison',
  'flights',
  'hotels',
  'offers',
  'selected',
  'itinerary',
  'prices',
];

function resolveNowDate(now) {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now;
  if (now !== undefined && now !== null) {
    const parsed = new Date(now);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function parseDateToMs(value, endOfDayIfDateOnly = false) {
  if (!value) return null;
  const iso = normalizeIsoDate(value);
  if (!iso) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const suffix = endOfDayIfDateOnly ? 'T23:59:59.999Z' : 'T00:00:00.000Z';
    const ms = Date.parse(`${iso}${suffix}`);
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function extractTravelDateMs(state) {
  if (!state || typeof state !== 'object') return null;
  const candidates = [
    state.travel_date,
    state.return_date,
    state.departure_date,
    state.flight_date,
    state.trip_date,
    state.end_date,
    state.date,
  ];
  for (const val of candidates) {
    const ms = parseDateToMs(val, false);
    if (ms !== null) return ms;
  }
  return null;
}

function extractAppointmentDateMs(state) {
  if (!state || typeof state !== 'object') return null;
  const candidates = [
    state.appointment_date,
    state.scheduled_at,
    state.appointment_time,
    state.datetime,
    state.date,
  ];
  for (const val of candidates) {
    const ms = parseDateToMs(val, true);
    if (ms !== null) return ms;
  }
  return null;
}

/**
 * Calculate workflow expiration ISO timestamp according to config.cjs TTL policies.
 * - travel_booking: 21d after last touch OR 1d after travel date in state if sooner
 * - shopping: 7d after last touch
 * - appointment: until appointment date passes (fallback 14d after last touch)
 * - generic: 14d after last touch
 * Always capped at created_at + maxLifetimeDays (60d).
 *
 * @param {{ type?: string, ttl_policy?: string, state?: object, created_at: string, last_touched_at: string }} wf
 * @param {object} [config]
 * @returns {string}
 */
function calculateWorkflowExpiresAt(wf, config = DEFAULT_CONFIG) {
  const ttlCfg = (config && config.ttl) || DEFAULT_CONFIG.ttl;
  const policy = wf.ttl_policy || wf.type || 'generic';
  const createdMs = Date.parse(wf.created_at) || Date.now();
  const touchedMs = Date.parse(wf.last_touched_at) || createdMs;
  const maxLifetimeDays = typeof ttlCfg.maxLifetimeDays === 'number' ? ttlCfg.maxLifetimeDays : 60;
  const hardCapMs = createdMs + maxLifetimeDays * MS_PER_DAY;

  let candidateMs;

  if (policy === 'travel_booking') {
    const daysAfterTouch = (ttlCfg.travel_booking && ttlCfg.travel_booking.daysAfterTouch) || 21;
    const daysAfterTravel = (ttlCfg.travel_booking && ttlCfg.travel_booking.daysAfterTravelDate) ?? 1;
    candidateMs = touchedMs + daysAfterTouch * MS_PER_DAY;

    const travelMs = extractTravelDateMs(wf.state);
    if (travelMs !== null) {
      const travelExpiryMs = travelMs + daysAfterTravel * MS_PER_DAY;
      if (travelExpiryMs < candidateMs) {
        candidateMs = travelExpiryMs;
      }
    }
  } else if (policy === 'shopping') {
    const daysAfterTouch = (ttlCfg.shopping && ttlCfg.shopping.daysAfterTouch) || 7;
    candidateMs = touchedMs + daysAfterTouch * MS_PER_DAY;
  } else if (policy === 'appointment') {
    const apptMs = extractAppointmentDateMs(wf.state);
    if (apptMs !== null) {
      candidateMs = apptMs;
    } else {
      const fallbackDays = (ttlCfg.appointment && ttlCfg.appointment.fallbackDaysAfterTouch) || 14;
      candidateMs = touchedMs + fallbackDays * MS_PER_DAY;
    }
  } else {
    const daysAfterTouch = (ttlCfg.generic && ttlCfg.generic.daysAfterTouch) || 14;
    candidateMs = touchedMs + daysAfterTouch * MS_PER_DAY;
  }

  const finalMs = Math.min(candidateMs, hardCapMs);
  return new Date(finalMs).toISOString();
}

/**
 * Determine whether a workflow contains significant data (e.g. search results, options,
 * quotes, shortlist) worth recording as a brief abandoned record on closure/expiry.
 *
 * @param {object} wf
 * @returns {boolean}
 */
function hasSignificantWorkflowData(wf) {
  if (!wf || !wf.state || typeof wf.state !== 'object') return false;
  const state = wf.state;

  for (const key of SIGNIFICANT_STATE_KEYS) {
    const val = state[key];
    if (Array.isArray(val) && val.length > 0) return true;
    if (val && typeof val === 'object' && Object.keys(val).length > 0) return true;
    if (typeof val === 'string' && val.trim().length > 0) return true;
  }

  // Also treat as significant if state has >= 3 non-empty fields (e.g. origin + destination + budget/dates)
  let nonEmptyFields = 0;
  for (const val of Object.values(state)) {
    if (val === null || val === undefined) continue;
    if (typeof val === 'string' && !val.trim()) continue;
    if (Array.isArray(val) && val.length === 0) continue;
    nonEmptyFields += 1;
  }
  return nonEmptyFields >= 3;
}

/**
 * Build a concise, token-bounded summary string from workflow title and state.
 */
function buildWorkflowSummary(title, state, explicitSummary, maxTokens) {
  if (typeof explicitSummary === 'string' && explicitSummary.trim()) {
    return truncateToTokens(scrubSensitiveData(explicitSummary.trim()), maxTokens);
  }

  const parts = [];
  if (title) parts.push(scrubSensitiveData(String(title).trim()));

  if (state && typeof state === 'object') {
    const highlights = [];
    const pickKeys = [
      'origin', 'destination', 'travel_date', 'departure_date', 'return_date',
      'item', 'product', 'budget', 'price', 'provider', 'appointment_date', 'purpose', 'notes',
    ];
    for (const k of pickKeys) {
      const v = state[k];
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        highlights.push(`${k}: ${scrubSensitiveData(String(v).trim())}`);
      }
    }
    for (const listKey of ['options', 'results', 'search_results', 'flights', 'hotels']) {
      if (Array.isArray(state[listKey]) && state[listKey].length > 0) {
        highlights.push(`${listKey}: ${state[listKey].length}`);
      }
    }
    if (highlights.length > 0) {
      parts.push(highlights.join(', '));
    }
  }

  return truncateToTokens(parts.join(' — '), maxTokens);
}

function extractIntentTokens(title, state) {
  const parts = [String(title || '')];
  if (state && typeof state === 'object') {
    const intentFields = [
      'destination', 'origin', 'city', 'country', 'route',
      'item', 'product', 'category', 'brand',
      'provider', 'doctor', 'clinic', 'location', 'subject', 'topic', 'purpose',
    ];
    for (const k of intentFields) {
      if (state[k] !== undefined && state[k] !== null) {
        parts.push(String(state[k]));
      }
    }
  }
  return new Set(tokenizeText(parts.join(' ')));
}

function isMatchingIntent(existing, incomingTitle, incomingState) {
  const normExistingTitle = String(existing.title || '').trim().toLowerCase();
  const normIncomingTitle = String(incomingTitle || '').trim().toLowerCase();
  if (normExistingTitle && normExistingTitle === normIncomingTitle) {
    return true;
  }

  // Check explicit destination / item / provider match in state
  const exState = existing.state && typeof existing.state === 'object' ? existing.state : {};
  const inState = incomingState && typeof incomingState === 'object' ? incomingState : {};

  if (exState.destination && inState.destination) {
    const exDest = String(exState.destination).trim().toLowerCase();
    const inDest = String(inState.destination).trim().toLowerCase();
    if (exDest && exDest === inDest) {
      // If both specify origins and they differ, check whether they still overlap strongly
      if (!exState.origin || !inState.origin ||
        String(exState.origin).trim().toLowerCase() === String(inState.origin).trim().toLowerCase()) {
        return true;
      }
    }
  }

  if (exState.item && inState.item &&
    String(exState.item).trim().toLowerCase() === String(inState.item).trim().toLowerCase()) {
    return true;
  }
  if (exState.product && inState.product &&
    String(exState.product).trim().toLowerCase() === String(inState.product).trim().toLowerCase()) {
    return true;
  }

  // Keyword overlap coefficient
  const exTokens = extractIntentTokens(existing.title, exState);
  const inTokens = extractIntentTokens(incomingTitle, inState);
  if (exTokens.size === 0 || inTokens.size === 0) return false;

  let shared = 0;
  for (const t of inTokens) {
    if (exTokens.has(t)) shared += 1;
  }

  const minSize = Math.min(exTokens.size, inTokens.size);
  const overlapCoeff = shared / minSize;
  const jaccard = shared / (exTokens.size + inTokens.size - shared);

  return (shared >= 2 && overlapCoeff >= 0.5) || jaccard >= 0.5;
}

function expandTokensWithSynonyms(tokens, synonymsMap) {
  const expanded = new Set(tokens);
  if (!synonymsMap || typeof synonymsMap !== 'object') return expanded;
  for (const tok of tokens) {
    const syns = synonymsMap[tok];
    if (Array.isArray(syns)) {
      for (const s of syns) expanded.add(String(s).toLowerCase());
    }
  }
  return expanded;
}

function writeLayerCRecord(storage, userId, recordInput, addRecordFn, nowIso) {
  if (typeof addRecordFn === 'function') {
    const res = addRecordFn(storage, userId, recordInput, { now: nowIso });
    if (res && typeof res === 'object') {
      if (res.data && res.data.record) return res.data.record;
      if (res.record) return res.record;
      if (res.record_id) return res;
    }
    return res;
  }

  // Fallback direct insert when no addRecordFn callback is supplied
  const rec = {
    record_id: recordInput.record_id || generateUlid(Date.parse(nowIso) || Date.now()),
    event_type: recordInput.event_type || 'other',
    title: scrubSensitiveData(String(recordInput.title || 'Workflow outcome')).slice(0, 140),
    summary: scrubSensitiveData(String(recordInput.summary || '')),
    occurred_at: recordInput.occurred_at || nowIso,
    recorded_at: nowIso,
    entities: Array.isArray(recordInput.entities) ? recordInput.entities : [],
    tags: Array.isArray(recordInput.tags) ? recordInput.tags : [],
    metadata: scrubSensitiveObject(recordInput.metadata || {}),
    importance: typeof recordInput.importance === 'number' ? recordInput.importance : 0.6,
    source: recordInput.source || 'workflow',
    workflow_id: recordInput.workflow_id || null,
  };
  return storage.insertRecord(userId, rec);
}

function extractWorkflowEntities(wf) {
  const entities = [];
  const state = wf && wf.state && typeof wf.state === 'object' ? wf.state : {};
  const keys = ['origin', 'destination', 'city', 'country', 'airline', 'hotel', 'provider', 'vendor', 'item', 'product'];
  for (const k of keys) {
    const val = state[k];
    if (typeof val === 'string' && val.trim()) {
      entities.push(val.trim());
    }
  }
  return Array.from(new Set(entities));
}

/**
 * Layer B: Create a workflow, or update an existing active workflow of the same type
 * with matching intent instead of creating a duplicate.
 */
function createWorkflow(storage, userId, input, opts = {}) {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'validation_error', message: 'Workflow input must be an object.' };
  }

  if (input.idempotency_key) {
    const cached = storage.getIdempotent(userId, input.idempotency_key);
    if (cached) return cached;
  }

  const cfg = (opts && opts.config) || storage.config || DEFAULT_CONFIG;
  const validTypes = Array.isArray(cfg.workflowTypes) ? cfg.workflowTypes : DEFAULT_CONFIG.workflowTypes;
  const type = input.type ? String(input.type).trim() : 'generic';
  if (!validTypes.includes(type)) {
    return {
      ok: false,
      error: 'validation_error',
      message: `Invalid workflow type "${type}". Must be one of: ${validTypes.join(', ')}.`,
    };
  }

  const title = typeof input.title === 'string' ? scrubSensitiveData(input.title.trim()) : '';
  if (!title) {
    return { ok: false, error: 'validation_error', message: 'Workflow title is required.' };
  }

  const ttlPolicy = input.ttl_policy ? String(input.ttl_policy).trim() : type;
  const state = scrubSensitiveObject(input.state && typeof input.state === 'object' ? input.state : {});
  const maxItemTokens = (cfg.budgets && cfg.budgets.workflowItem) || 150;
  const nowDate = resolveNowDate(opts.now);
  const nowIso = nowDate.toISOString();

  // Duplicate prevention: search active/waiting workflows of the same type for matching intent
  const existingList = storage.listWorkflows(userId, {
    statuses: ['active', 'waiting_on_user'],
    type,
  }) || [];

  const match = existingList.find((wf) => wf.expires_at > nowIso && isMatchingIntent(wf, title, state));

  const result = storage.transaction(() => {
    if (match) {
      const mergedState = {
        ...(match.state && typeof match.state === 'object' ? match.state : {}),
        ...state,
      };
      const summary = buildWorkflowSummary(title || match.title, mergedState, input.summary, maxItemTokens);
      const expiresAt = calculateWorkflowExpiresAt({
        type: match.type,
        ttl_policy: input.ttl_policy || match.ttl_policy,
        state: mergedState,
        created_at: match.created_at,
        last_touched_at: nowIso,
      }, cfg);

      const updated = storage.updateWorkflow(userId, match.workflow_id, {
        title: title || match.title,
        state: mergedState,
        summary,
        ttl_policy: input.ttl_policy || match.ttl_policy,
        updated_at: nowIso,
        last_touched_at: nowIso,
        expires_at: expiresAt,
      });

      const res = {
        ok: true,
        data: {
          workflow: updated,
          created: false,
          deduplicated: true,
        },
      };
      if (input.idempotency_key) {
        storage.saveIdempotent(userId, input.idempotency_key, res);
      }
      return res;
    }

    const workflowId = generateUlid(nowDate.getTime());
    const summary = buildWorkflowSummary(title, state, input.summary, maxItemTokens);
    const expiresAt = calculateWorkflowExpiresAt({
      type,
      ttl_policy: ttlPolicy,
      state,
      created_at: nowIso,
      last_touched_at: nowIso,
    }, cfg);

    const created = storage.createWorkflow(userId, {
      workflow_id: workflowId,
      type,
      title,
      status: 'active',
      state,
      summary,
      ttl_policy: ttlPolicy,
      created_at: nowIso,
      updated_at: nowIso,
      last_touched_at: nowIso,
      expires_at: expiresAt,
      last_asked_at: null,
    });

    const res = {
      ok: true,
      data: {
        workflow: created,
        created: true,
        deduplicated: false,
      },
    };
    if (input.idempotency_key) {
      storage.saveIdempotent(userId, input.idempotency_key, res);
    }
    return res;
  });

  return result;
}

/**
 * Layer B: Return compact summaries ONLY ({ workflow_id, type, title, status, summary })
 * for active/waiting_on_user workflows relevant to relevance_hint.
 * Enforces max 3 items, ~150 tokens per item, and <= 450 tokens total.
 */
function getActiveWorkflows(storage, userId, opts = {}) {
  const cfg = (opts && opts.config) || storage.config || DEFAULT_CONFIG;
  const maxItemsCap = (cfg.budgets && cfg.budgets.maxWorkflows) || 3;
  const maxItems = typeof opts.maxItems === 'number' && opts.maxItems > 0
    ? Math.min(opts.maxItems, maxItemsCap)
    : maxItemsCap;
  const maxItemTokens = (cfg.budgets && cfg.budgets.workflowItem) || 150;
  const maxTokens = typeof opts.maxTokens === 'number' && opts.maxTokens > 0
    ? opts.maxTokens
    : (cfg.budgets && cfg.budgets.workflows) || 450;

  const nowIso = resolveNowDate(opts.now).toISOString();
  const active = (storage.listWorkflows(userId, { statuses: ['active', 'waiting_on_user'] }) || [])
    .filter((wf) => !wf.expires_at || wf.expires_at > nowIso);

  if (active.length === 0) {
    return { workflows: [], total_tokens: 0, count: 0 };
  }

  const hint = typeof opts.relevance_hint === 'string' ? opts.relevance_hint.trim() : '';
  let ranked;

  if (hint) {
    const hintTokens = tokenizeText(hint);
    const expandedHint = expandTokensWithSynonyms(hintTokens, cfg.synonyms);

    const scored = active.map((wf) => {
      const wfText = `${wf.type} ${wf.title} ${wf.summary}`;
      const wfTokens = new Set(tokenizeText(wfText));
      let matches = 0;
      for (const tok of expandedHint) {
        if (wfTokens.has(tok)) {
          matches += hintTokens.includes(tok) ? 2 : 1;
        }
      }
      return { wf, score: matches };
    });

    const relevant = scored.filter((s) => s.score > 0);
    relevant.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(b.wf.last_touched_at || '').localeCompare(String(a.wf.last_touched_at || ''));
    });
    ranked = relevant.map((s) => s.wf);
  } else {
    ranked = active;
  }

  const selected = [];
  let totalTokens = 0;

  for (const wf of ranked) {
    if (selected.length >= maxItems) break;

    const remainingBudget = maxTokens - totalTokens;
    if (remainingBudget <= 10) break;

    const itemBudget = Math.min(maxItemTokens, remainingBudget);
    const headerStr = `[${wf.type}] ${wf.title} (${wf.status}): `;
    const headerTokens = estimateTokens(headerStr);
    const summaryBudget = Math.max(10, itemBudget - headerTokens);
    const compactSummary = truncateToTokens(wf.summary || '', summaryBudget);

    const item = {
      workflow_id: wf.workflow_id,
      type: wf.type,
      title: wf.title,
      status: wf.status,
      summary: compactSummary,
    };

    const itemTokens = estimateTokens(`${headerStr}${compactSummary}`);
    if (totalTokens + itemTokens > maxTokens) {
      // Tighten summary once more to guarantee strict <= maxTokens cap
      const strictSummaryBudget = maxTokens - totalTokens - headerTokens;
      if (strictSummaryBudget <= 0) break;
      item.summary = truncateToTokens(wf.summary || '', strictSummaryBudget);
      const tightTokens = estimateTokens(`${headerStr}${item.summary}`);
      if (totalTokens + tightTokens > maxTokens) break;
      totalTokens += tightTokens;
      selected.push(item);
    } else {
      totalTokens += itemTokens;
      selected.push(item);
    }
  }

  return {
    workflows: selected,
    total_tokens: totalTokens,
    count: selected.length,
  };
}

/**
 * Layer B: Fetch full workflow state by ID, optionally touching/extending TTL.
 */
function getWorkflow(storage, userId, input, opts = {}) {
  const workflowId = input && input.workflow_id ? String(input.workflow_id).trim() : '';
  if (!workflowId) {
    return { ok: false, error: 'validation_error', message: 'workflow_id is required.' };
  }

  const wf = storage.getWorkflow(userId, workflowId);
  if (!wf) {
    return { ok: false, error: 'not_found', message: `Workflow "${workflowId}" not found.` };
  }

  const touch = Boolean(input.touch);
  if (touch && (wf.status === 'active' || wf.status === 'waiting_on_user')) {
    const cfg = (opts && opts.config) || storage.config || DEFAULT_CONFIG;
    const nowIso = resolveNowDate(opts.now).toISOString();
    const expiresAt = calculateWorkflowExpiresAt({
      type: wf.type,
      ttl_policy: wf.ttl_policy,
      state: wf.state,
      created_at: wf.created_at,
      last_touched_at: nowIso,
    }, cfg);

    const updated = storage.updateWorkflow(userId, workflowId, {
      updated_at: nowIso,
      last_touched_at: nowIso,
      expires_at: expiresAt,
    });
    return { ok: true, data: { workflow: updated } };
  }

  return { ok: true, data: { workflow: wf } };
}

/**
 * Layer B: Update an active workflow (supports full state overwrite, keeps summary synced,
 * extends TTL capped at 60d, enforces soft-close waiting_on_user 1-ask/7-days rule).
 */
function updateWorkflow(storage, userId, input, opts = {}) {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'validation_error', message: 'Update input must be an object.' };
  }

  if (input.idempotency_key) {
    const cached = storage.getIdempotent(userId, input.idempotency_key);
    if (cached) return cached;
  }

  const workflowId = input.workflow_id ? String(input.workflow_id).trim() : '';
  if (!workflowId) {
    return { ok: false, error: 'validation_error', message: 'workflow_id is required.' };
  }

  const existing = storage.getWorkflow(userId, workflowId);
  if (!existing) {
    return { ok: false, error: 'not_found', message: `Workflow "${workflowId}" not found.` };
  }

  const cfg = (opts && opts.config) || storage.config || DEFAULT_CONFIG;
  const nowDate = resolveNowDate(opts.now);
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();

  let nextStatus = existing.status;
  let nextLastAskedAt = existing.last_asked_at;

  if (input.status !== undefined) {
    const requestedStatus = String(input.status).trim();
    if (requestedStatus === 'completed' || requestedStatus === 'abandoned') {
      return {
        ok: false,
        error: 'validation_error',
        message: `Use ${requestedStatus === 'completed' ? 'complete_workflow' : 'abandon_workflow'} to close a workflow.`,
      };
    }
    if (requestedStatus !== 'active' && requestedStatus !== 'waiting_on_user') {
      return {
        ok: false,
        error: 'validation_error',
        message: `Invalid status "${requestedStatus}" for update_workflow. Allowed: active, waiting_on_user.`,
      };
    }

    if (requestedStatus === 'waiting_on_user') {
      const intervalDays = (cfg.ttl && cfg.ttl.softCloseAskIntervalDays) || 7;
      const intervalMs = intervalDays * MS_PER_DAY;
      if (existing.last_asked_at) {
        const lastAskedMs = Date.parse(existing.last_asked_at);
        if (Number.isFinite(lastAskedMs) && nowMs - lastAskedMs < intervalMs) {
          const nextAllowedAt = new Date(lastAskedMs + intervalMs).toISOString();
          return {
            ok: false,
            error: 'soft_close_rate_limited',
            data: {
              workflow_id: workflowId,
              last_asked_at: existing.last_asked_at,
              next_allowed_at: nextAllowedAt,
            },
            message: `Soft-close rule: cannot set waiting_on_user / ask user more than once per ${intervalDays} days for workflow "${workflowId}".`,
          };
        }
      }
      nextLastAskedAt = nowIso;
    }

    nextStatus = requestedStatus;
  }

  const nextTitle = input.title !== undefined
    ? scrubSensitiveData(String(input.title).trim()) || existing.title
    : existing.title;

  // Full state overwrite when state is provided
  const nextState = input.state !== undefined
    ? scrubSensitiveObject(input.state && typeof input.state === 'object' ? input.state : {})
    : existing.state;

  const maxItemTokens = (cfg.budgets && cfg.budgets.workflowItem) || 150;
  let nextSummary = existing.summary;
  if (input.summary !== undefined) {
    nextSummary = truncateToTokens(scrubSensitiveData(String(input.summary).trim()), maxItemTokens);
  } else if (input.state !== undefined || input.title !== undefined) {
    nextSummary = buildWorkflowSummary(nextTitle, nextState, null, maxItemTokens);
  }

  const nextExpiresAt = calculateWorkflowExpiresAt({
    type: existing.type,
    ttl_policy: existing.ttl_policy,
    state: nextState,
    created_at: existing.created_at,
    last_touched_at: nowIso,
  }, cfg);

  const result = storage.transaction(() => {
    const updated = storage.updateWorkflow(userId, workflowId, {
      title: nextTitle,
      status: nextStatus,
      state: nextState,
      summary: nextSummary,
      updated_at: nowIso,
      last_touched_at: nowIso,
      expires_at: nextExpiresAt,
      last_asked_at: nextLastAskedAt,
    });

    const res = { ok: true, data: { workflow: updated } };
    if (input.idempotency_key) {
      storage.saveIdempotent(userId, input.idempotency_key, res);
    }
    return res;
  });

  return result;
}

/**
 * Layer B: Complete a workflow -> write Layer C Record summarizing outcome,
 * delete temporary workflow row, and keep a 7-day tombstone.
 */
function completeWorkflow(storage, userId, input, opts = {}) {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'validation_error', message: 'Complete input must be an object.' };
  }

  if (input.idempotency_key) {
    const cached = storage.getIdempotent(userId, input.idempotency_key);
    if (cached) return cached;
  }

  const workflowId = input.workflow_id ? String(input.workflow_id).trim() : '';
  if (!workflowId) {
    return { ok: false, error: 'validation_error', message: 'workflow_id is required.' };
  }

  const existing = storage.getWorkflow(userId, workflowId);
  if (!existing) {
    return { ok: false, error: 'not_found', message: `Workflow "${workflowId}" not found.` };
  }

  const cfg = (opts && opts.config) || storage.config || DEFAULT_CONFIG;
  const nowDate = resolveNowDate(opts.now);
  const nowIso = nowDate.toISOString();
  const tombstoneDays = (cfg.ttl && cfg.ttl.tombstoneDays) || 7;
  const purgeAfter = new Date(nowDate.getTime() + tombstoneDays * MS_PER_DAY).toISOString();

  const recSpec = input.record && typeof input.record === 'object' ? input.record : {};
  const defaultEventType = WORKFLOW_TO_EVENT_TYPE[existing.type] || 'other';
  const recordInput = {
    event_type: recSpec.event_type || defaultEventType,
    title: recSpec.title || existing.title,
    summary: recSpec.summary || existing.summary || `Completed ${existing.title}`,
    occurred_at: recSpec.occurred_at || nowIso,
    entities: Array.isArray(recSpec.entities) && recSpec.entities.length > 0
      ? recSpec.entities
      : extractWorkflowEntities(existing),
    tags: Array.isArray(recSpec.tags) ? recSpec.tags : [existing.type, 'completed'],
    metadata: {
      ...(recSpec.metadata && typeof recSpec.metadata === 'object' ? recSpec.metadata : {}),
      closure_reason: input.closure_reason || 'completed',
    },
    importance: typeof recSpec.importance === 'number' ? recSpec.importance : 0.7,
    source: recSpec.source || 'workflow_completion',
    workflow_id: workflowId,
  };

  const result = storage.transaction(() => {
    const createdRecord = writeLayerCRecord(storage, userId, recordInput, input.addRecordFn, nowIso);
    const recordId = createdRecord && createdRecord.record_id ? createdRecord.record_id : null;

    storage.deleteWorkflow(userId, workflowId);

    const tombstone = storage.upsertTombstone(userId, {
      workflow_id: workflowId,
      type: existing.type,
      title: existing.title,
      closure_reason: input.closure_reason || 'completed',
      final_status: 'completed',
      record_id: recordId,
      closed_at: nowIso,
      purge_after: purgeAfter,
    });

    const res = {
      ok: true,
      data: {
        workflow_id: workflowId,
        status: 'completed',
        record: createdRecord,
        record_id: recordId,
        tombstone,
      },
    };

    if (input.idempotency_key) {
      storage.saveIdempotent(userId, input.idempotency_key, res);
    }
    return res;
  });

  return result;
}

/**
 * Layer B: Abandon a workflow -> optionally write a short abandoned record if significant
 * (or explicitly requested), delete temporary state, and store a 7-day tombstone.
 */
function abandonWorkflow(storage, userId, input, opts = {}) {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'validation_error', message: 'Abandon input must be an object.' };
  }

  if (input.idempotency_key) {
    const cached = storage.getIdempotent(userId, input.idempotency_key);
    if (cached) return cached;
  }

  const workflowId = input.workflow_id ? String(input.workflow_id).trim() : '';
  if (!workflowId) {
    return { ok: false, error: 'validation_error', message: 'workflow_id is required.' };
  }

  const existing = storage.getWorkflow(userId, workflowId);
  if (!existing) {
    return { ok: false, error: 'not_found', message: `Workflow "${workflowId}" not found.` };
  }

  const cfg = (opts && opts.config) || storage.config || DEFAULT_CONFIG;
  const nowDate = resolveNowDate(opts.now);
  const nowIso = nowDate.toISOString();
  const tombstoneDays = (cfg.ttl && cfg.ttl.tombstoneDays) || 7;
  const purgeAfter = new Date(nowDate.getTime() + tombstoneDays * MS_PER_DAY).toISOString();

  const shouldWriteRecord = input.writeRecord === true
    || (input.writeRecord === undefined && hasSignificantWorkflowData(existing));

  const result = storage.transaction(() => {
    let createdRecord = null;
    let recordId = null;

    if (shouldWriteRecord) {
      const reason = input.closure_reason ? ` (${input.closure_reason})` : '';
      const recordInput = {
        event_type: WORKFLOW_TO_EVENT_TYPE[existing.type] || 'other',
        title: `Abandoned: ${existing.title}`,
        summary: truncateToTokens(
          `Abandoned workflow "${existing.title}"${reason}. ${existing.summary || ''}`.trim(),
          60
        ),
        occurred_at: nowIso,
        entities: extractWorkflowEntities(existing),
        tags: ['abandoned', existing.type],
        metadata: {
          closure_reason: input.closure_reason || 'abandoned',
          abandoned: true,
        },
        importance: 0.25,
        source: 'workflow_abandoned',
        workflow_id: workflowId,
      };
      createdRecord = writeLayerCRecord(storage, userId, recordInput, input.addRecordFn, nowIso);
      recordId = createdRecord && createdRecord.record_id ? createdRecord.record_id : null;
    }

    storage.deleteWorkflow(userId, workflowId);

    const tombstone = storage.upsertTombstone(userId, {
      workflow_id: workflowId,
      type: existing.type,
      title: existing.title,
      closure_reason: input.closure_reason || 'abandoned',
      final_status: 'abandoned',
      record_id: recordId,
      closed_at: nowIso,
      purge_after: purgeAfter,
    });

    const res = {
      ok: true,
      data: {
        workflow_id: workflowId,
        status: 'abandoned',
        record: createdRecord,
        record_id: recordId,
        tombstone,
      },
    };

    if (input.idempotency_key) {
      storage.saveIdempotent(userId, input.idempotency_key, res);
    }
    return res;
  });

  return result;
}

module.exports = {
  calculateWorkflowExpiresAt,
  hasSignificantWorkflowData,
  createWorkflow,
  getActiveWorkflows,
  getWorkflow,
  updateWorkflow,
  completeWorkflow,
  abandonWorkflow,
};
