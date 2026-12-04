'use strict';

const { DEFAULT_CONFIG } = require('./config.cjs');
const {
  generateUlid,
  scrubSensitiveData,
  scrubSensitiveObject,
  normalizeIsoDate,
} = require('./utils.cjs');

/**
 * Enforce a maximum word count on text without mid-word cuts.
 * @param {string} text
 * @param {number} maxWords
 * @returns {string}
 */
function enforceWordLimit(text, maxWords) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  if (!maxWords || maxWords <= 0) return cleaned;
  const words = cleaned.split(' ');
  if (words.length <= maxWords) return cleaned;
  return words.slice(0, maxWords).join(' ').replace(/[,;:\-]+$/, '').trim();
}

/**
 * Parse an ISO date or timestamp string into UTC epoch milliseconds.
 * @param {string} isoStr
 * @returns {number|null}
 */
function parseIsoMs(isoStr) {
  if (!isoStr) return null;
  const s = String(isoStr).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const ms = Date.parse(`${s}T00:00:00.000Z`);
    return Number.isNaN(ms) ? null : ms;
  }
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Format UTC epoch ms as YYYY-MM-DD.
 * @param {number} ms
 * @returns {string}
 */
function msToYmd(ms) {
  const d = new Date(ms);
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Resolve user's timezone from explicit opts or stored general_facts.
 * @param {object} storage
 * @param {string} userId
 * @param {string} [explicitTz]
 * @returns {string}
 */
function resolveTimezone(storage, userId, explicitTz) {
  if (typeof explicitTz === 'string' && explicitTz.trim()) {
    return explicitTz.trim();
  }
  try {
    if (storage && typeof storage.getFact === 'function') {
      const tzFact = storage.getFact(userId, 'timezone');
      if (tzFact && tzFact.value) return String(tzFact.value).trim();
    }
  } catch {
    // Fallback to UTC
  }
  return 'UTC';
}

/**
 * Normalize and scrub a string array (entities or tags).
 * @param {any} arr
 * @returns {string[]}
 */
function sanitizeStringArray(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const cleaned = scrubSensitiveData(String(item || '')).replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

/**
 * Check if two entity lists have at least one overlapping entity (case-insensitive).
 * @param {string[]} entitiesA
 * @param {string[]} entitiesB
 * @returns {boolean}
 */
function hasOverlappingEntities(entitiesA, entitiesB) {
  if (!Array.isArray(entitiesA) || !Array.isArray(entitiesB)) return false;
  if (entitiesA.length === 0 || entitiesB.length === 0) return false;
  const setA = new Set(entitiesA.map((e) => String(e).trim().toLowerCase()).filter(Boolean));
  for (const raw of entitiesB) {
    const norm = String(raw).trim().toLowerCase();
    if (!norm) continue;
    if (setA.has(norm)) return true;
  }
  return false;
}

/**
 * Validate event_type against the controlled vocabulary in config.cjs.
 * @param {string} eventType
 * @param {object} config
 * @returns {string}
 */
function validateEventType(eventType, config) {
  const allowed = (config && config.eventTypes) || DEFAULT_CONFIG.eventTypes;
  if (eventType === undefined || eventType === null || String(eventType).trim() === '') {
    return 'other';
  }
  const normalized = String(eventType).trim().toLowerCase();
  if (!allowed.includes(normalized)) {
    throw new Error(`Invalid event_type "${eventType}". Allowed values: ${allowed.join(', ')}`);
  }
  return normalized;
}

/**
 * Layer C: Add a permanent, append-only Record.
 * - Validates controlled event_type
 * - Scrubs/masks sensitive PII (card numbers, passwords, CVV, SSN, passport)
 * - Enforces title <= 12 words and summary <= 60 words
 * - Normalizes relative/absolute occurred_at to ISO 8601 in user's timezone
 * - Generates ULID record_id
 * - Deduplicates against active records with same event_type + overlapping entities + occurred_at within 24h
 *   by creating a superseding record (supersedes_id) instead of a duplicate
 * - Atomically indexes record_entities and FTS/BM25 terms via storage.insertRecord
 * - Supports idempotency_key
 *
 * @param {object} storage
 * @param {string} userId
 * @param {object} input
 * @param {{ now?: Date|string, timezone?: string, config?: object }} [opts]
 * @returns {object}
 */
function addRecord(storage, userId, input, opts = {}) {
  if (!storage) throw new Error('storage is required');
  if (typeof userId !== 'string' || !userId.trim()) {
    throw new Error('userId is required and must be a non-empty string');
  }
  if (!input || typeof input !== 'object') {
    throw new Error('Record input must be an object');
  }

  const uid = userId.trim();
  const config = opts.config || storage.config || DEFAULT_CONFIG;
  const maxTitleWords = (config.records && config.records.maxTitleWords) || DEFAULT_CONFIG.records.maxTitleWords;
  const maxSummaryWords = (config.records && config.records.maxSummaryWords) || DEFAULT_CONFIG.records.maxSummaryWords;
  const dedupWindowHours = (config.records && config.records.dedupWindowHours) || DEFAULT_CONFIG.records.dedupWindowHours;

  const idempotencyKey = input.idempotency_key ? String(input.idempotency_key).trim() : null;
  if (idempotencyKey) {
    const cached = storage.getIdempotent(uid, `add_record:${idempotencyKey}`);
    if (cached) return cached;
  }

  const nowDate = opts.now ? (opts.now instanceof Date ? opts.now : new Date(opts.now)) : new Date();
  const safeNow = Number.isNaN(nowDate.getTime()) ? new Date() : nowDate;
  const nowIso = safeNow.toISOString();
  const timezone = resolveTimezone(storage, uid, opts.timezone || input.timezone);

  const eventType = validateEventType(input.event_type, config);

  const rawTitle = scrubSensitiveData(input.title || '');
  const rawSummary = scrubSensitiveData(input.summary || '');
  const title = enforceWordLimit(rawTitle || rawSummary, maxTitleWords);
  const summary = enforceWordLimit(rawSummary || rawTitle, maxSummaryWords);

  if (!title) {
    throw new Error('Record requires a non-empty title or summary');
  }

  let occurredAt;
  if (input.occurred_at !== undefined && input.occurred_at !== null && String(input.occurred_at).trim() !== '') {
    occurredAt = normalizeIsoDate(input.occurred_at, timezone, safeNow);
    if (!occurredAt) {
      throw new Error(`Invalid occurred_at date: "${input.occurred_at}"`);
    }
  } else {
    occurredAt = normalizeIsoDate('today', timezone, safeNow) || nowIso;
  }

  const entities = sanitizeStringArray(input.entities);
  const tags = sanitizeStringArray(input.tags);
  const metadata = input.metadata && typeof input.metadata === 'object'
    ? scrubSensitiveObject(input.metadata)
    : {};

  let importance = typeof input.importance === 'number' && Number.isFinite(input.importance)
    ? Math.max(0, Math.min(1, input.importance))
    : 0.5;
  const source = input.source ? String(input.source).trim() : 'agent';
  const workflowId = input.workflow_id ? String(input.workflow_id).trim() : null;

  let supersedesId = input.supersedes_id ? String(input.supersedes_id).trim() : null;
  let deduplicated = false;

  // Deduplication check: same event_type + overlapping entities + occurred_at within 24h
  if (!supersedesId && entities.length > 0) {
    const targetMs = parseIsoMs(occurredAt);
    if (targetMs !== null) {
      const windowMs = dedupWindowHours * 3600 * 1000;
      const padMs = windowMs + 24 * 3600 * 1000; // +1d pad for YYYY-MM-DD vs timestamp string bounds
      const candidates = storage.findRecordsByFilter(uid, {
        event_type: eventType,
        date_range: {
          start: msToYmd(targetMs - padMs),
          end: msToYmd(targetMs + padMs),
        },
        excludeSuperseded: true,
      });

      for (const cand of candidates) {
        const candMs = parseIsoMs(cand.occurred_at);
        if (candMs === null) continue;
        if (Math.abs(candMs - targetMs) <= windowMs && hasOverlappingEntities(entities, cand.entities)) {
          supersedesId = cand.record_id;
          deduplicated = true;
          break;
        }
      }
    }
  }

  const recordId = input.record_id || generateUlid(safeNow.getTime());

  const saved = storage.insertRecord(uid, {
    record_id: recordId,
    event_type: eventType,
    title,
    summary,
    occurred_at: occurredAt,
    recorded_at: nowIso,
    entities,
    tags,
    metadata,
    importance,
    source,
    supersedes_id: supersedesId,
    workflow_id: workflowId,
  });

  const result = deduplicated ? { ...saved, deduplicated: true } : saved;

  if (idempotencyKey) {
    storage.saveIdempotent(uid, `add_record:${idempotencyKey}`, result);
  }

  return result;
}

/**
 * Layer C: Retrieve a full user-scoped record by record_id.
 * @param {object} storage
 * @param {string} userId
 * @param {string|{ record_id: string }} params
 * @returns {object|null}
 */
function getRecord(storage, userId, params) {
  if (!storage) throw new Error('storage is required');
  if (typeof userId !== 'string' || !userId.trim()) {
    throw new Error('userId is required and must be a non-empty string');
  }
  const recordId = typeof params === 'string' ? params : (params && params.record_id);
  if (!recordId || typeof recordId !== 'string' || !recordId.trim()) {
    throw new Error('record_id is required');
  }
  return storage.getRecord(userId.trim(), recordId.trim());
}

/**
 * Layer C: Append a new superseding record without mutating history.
 * @param {object} storage
 * @param {string} userId
 * @param {{ record_id: string, patch?: object, reason?: string, idempotency_key?: string }} params
 * @param {{ now?: Date|string, timezone?: string, config?: object }} [opts]
 * @returns {object}
 */
function amendRecord(storage, userId, params, opts = {}) {
  if (!storage) throw new Error('storage is required');
  if (typeof userId !== 'string' || !userId.trim()) {
    throw new Error('userId is required and must be a non-empty string');
  }
  if (!params || typeof params !== 'object') {
    throw new Error('amendRecord params must be an object');
  }

  const uid = userId.trim();
  const recordId = params.record_id ? String(params.record_id).trim() : '';
  if (!recordId) {
    throw new Error('record_id is required to amend a record');
  }

  const idempotencyKey = params.idempotency_key ? String(params.idempotency_key).trim() : null;
  if (idempotencyKey) {
    const cached = storage.getIdempotent(uid, `amend_record:${idempotencyKey}`);
    if (cached) return cached;
  }

  const existing = storage.getRecord(uid, recordId);
  if (!existing) {
    throw new Error(`Record "${recordId}" not found for user`);
  }

  const patch = params.patch && typeof params.patch === 'object' ? params.patch : {};
  const mergedMetadata = {
    ...(existing.metadata || {}),
    ...(patch.metadata && typeof patch.metadata === 'object' ? patch.metadata : {}),
  };
  if (params.reason) {
    mergedMetadata.amendment_reason = scrubSensitiveData(String(params.reason).trim());
  }

  const amended = addRecord(
    storage,
    uid,
    {
      event_type: patch.event_type !== undefined ? patch.event_type : existing.event_type,
      title: patch.title !== undefined ? patch.title : existing.title,
      summary: patch.summary !== undefined ? patch.summary : existing.summary,
      occurred_at: patch.occurred_at !== undefined ? patch.occurred_at : existing.occurred_at,
      entities: patch.entities !== undefined ? patch.entities : existing.entities,
      tags: patch.tags !== undefined ? patch.tags : existing.tags,
      metadata: mergedMetadata,
      importance: patch.importance !== undefined ? patch.importance : existing.importance,
      source: patch.source !== undefined ? patch.source : existing.source,
      workflow_id: patch.workflow_id !== undefined ? patch.workflow_id : existing.workflow_id,
      supersedes_id: existing.record_id,
    },
    opts
  );

  if (idempotencyKey) {
    storage.saveIdempotent(uid, `amend_record:${idempotencyKey}`, amended);
  }

  return amended;
}

module.exports = {
  addRecord,
  getRecord,
  amendRecord,
  enforceWordLimit,
};
