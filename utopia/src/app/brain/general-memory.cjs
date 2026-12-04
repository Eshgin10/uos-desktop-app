'use strict';

const { DEFAULT_CONFIG } = require('./config.cjs');
const {
  estimateTokens,
  truncateToTokens,
  scrubSensitiveData,
  detectSensitiveCategory,
  deriveAge,
} = require('./utils.cjs');

const MS_PER_DAY = 86400000;

function resolveNowDate(now) {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now;
  if (now !== undefined && now !== null) {
    const parsed = new Date(now);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function normalizeFactKey(key) {
  if (typeof key !== 'string') return '';
  return key
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_');
}

/**
 * Compute usefulness score for ranking facts when general memory exceeds the token cap.
 * Higher score = more important to keep in the default injected block.
 */
function scoreFact(fact, seedIndexMap, nowMs) {
  const seedIdx = seedIndexMap.has(fact.key) ? seedIndexMap.get(fact.key) : -1;
  // Seed identity keys get a large priority boost, preserving earlier seed keys slightly higher
  const seedScore = seedIdx >= 0 ? 1000 - seedIdx : 0;
  const confidenceScore = (typeof fact.confidence === 'number' ? fact.confidence : 1.0) * 100;

  let recencyScore = 0;
  if (fact.updated_at) {
    const updatedMs = Date.parse(fact.updated_at);
    if (Number.isFinite(updatedMs)) {
      const ageDays = Math.max(0, (nowMs - updatedMs) / MS_PER_DAY);
      // Gentle recency decay in [0, 50]
      recencyScore = 50 / (1 + ageDays / 30);
    }
  }

  return seedScore + confidenceScore + recencyScore;
}

/**
 * Deterministic ordering for prompt-cache stability:
 * 1. Seed identity keys in canonical config.seedIdentityKeys order
 * 2. All remaining keys sorted alphabetically (ASCII)
 */
function compareFactsStable(a, b, seedIndexMap) {
  const aSeed = seedIndexMap.has(a.key) ? seedIndexMap.get(a.key) : Number.MAX_SAFE_INTEGER;
  const bSeed = seedIndexMap.has(b.key) ? seedIndexMap.get(b.key) : Number.MAX_SAFE_INTEGER;
  if (aSeed !== bSeed) return aSeed - bSeed;
  if (a.key < b.key) return -1;
  if (a.key > b.key) return 1;
  return 0;
}

/**
 * Layer A: Retrieve compact "key: value" general memory block <= maxTokens (default 400).
 * Derives `age` from `birth_date` at read time (never trusting/storing stale age).
 * Ranks by usefulness (seed identity keys first) + confidence + recency when exceeding cap,
 * then outputs selected entries in stable deterministic key order for prompt caching.
 *
 * @param {object} storage
 * @param {string} userId
 * @param {{ now?: string|Date, maxTokens?: number, config?: object }} [opts]
 * @returns {{ text: string, tokens: number, fact_count: number, included_count: number, omitted_keys: string[], facts: object[] }}
 */
function getGeneralMemory(storage, userId, opts = {}) {
  const cfg = (opts && opts.config) || storage.config || DEFAULT_CONFIG;
  const maxTokens = typeof opts.maxTokens === 'number' && opts.maxTokens > 0
    ? opts.maxTokens
    : (cfg.budgets && cfg.budgets.general) || 400;
  const nowDate = resolveNowDate(opts.now);
  const nowMs = nowDate.getTime();

  const rawFacts = storage.getFacts(userId) || [];
  const seedKeys = Array.isArray(cfg.seedIdentityKeys) ? cfg.seedIdentityKeys : DEFAULT_CONFIG.seedIdentityKeys;
  const seedIndexMap = new Map(seedKeys.map((k, idx) => [k, idx]));

  // Filter out any legacy/stale stored `age` fact; derive `age` dynamically from `birth_date`
  const entries = [];
  let birthDateFact = null;
  for (const f of rawFacts) {
    if (f.key === 'age') continue;
    if (f.key === 'birth_date') {
      birthDateFact = f;
    }
    entries.push({ ...f });
  }

  if (birthDateFact) {
    const derived = deriveAge(birthDateFact.value, nowDate);
    if (derived !== null) {
      entries.push({
        user_id: birthDateFact.user_id,
        key: 'age',
        value: String(derived),
        confidence: birthDateFact.confidence,
        source: 'derived:birth_date',
        explicit: birthDateFact.explicit,
        created_at: birthDateFact.created_at,
        updated_at: birthDateFact.updated_at,
        derived: true,
      });
    }
  }

  if (entries.length === 0) {
    return {
      text: '',
      tokens: 0,
      fact_count: 0,
      included_count: 0,
      omitted_keys: [],
      facts: [],
    };
  }

  // Format each entry as a compact single line "key: value"
  const formatLine = (entry) => {
    const cleanVal = String(entry.value).replace(/\s+/g, ' ').trim();
    return `${entry.key}: ${cleanVal}`;
  };

  // Fast path: check if all facts in stable order already fit within maxTokens
  const allStable = entries.slice().sort((a, b) => compareFactsStable(a, b, seedIndexMap));
  const fullText = allStable.map(formatLine).join('\n');
  const fullTokens = estimateTokens(fullText);
  if (fullTokens <= maxTokens) {
    return {
      text: fullText,
      tokens: fullTokens,
      fact_count: entries.length,
      included_count: allStable.length,
      omitted_keys: [],
      facts: allStable,
    };
  }

  // Exceeds cap: rank by usefulness + confidence + recency, pick highest-scoring subset that fits
  const ranked = entries
    .map((entry) => ({
      entry,
      score: scoreFact(entry, seedIndexMap, nowMs),
    }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return compareFactsStable(a.entry, b.entry, seedIndexMap);
    });

  const selected = [];
  const omittedKeys = [];

  for (const item of ranked) {
    const candidate = selected.concat(item.entry);
    const candidateStable = candidate.slice().sort((a, b) => compareFactsStable(a, b, seedIndexMap));
    const candidateText = candidateStable.map(formatLine).join('\n');

    if (estimateTokens(candidateText) <= maxTokens) {
      selected.push(item.entry);
    } else if (selected.length === 0) {
      // Even the single highest-priority fact exceeds maxTokens: truncate its value to fit
      const prefix = `${item.entry.key}: `;
      const prefixTokens = estimateTokens(prefix);
      const valBudget = Math.max(1, maxTokens - prefixTokens);
      const truncatedVal = truncateToTokens(String(item.entry.value), valBudget);
      const truncatedEntry = { ...item.entry, value: truncatedVal };
      if (estimateTokens(formatLine(truncatedEntry)) <= maxTokens) {
        selected.push(truncatedEntry);
      } else {
        omittedKeys.push(item.entry.key);
      }
    } else {
      omittedKeys.push(item.entry.key);
    }
  }

  // Final output in stable deterministic key order for prompt caching
  const finalFacts = selected.sort((a, b) => compareFactsStable(a, b, seedIndexMap));
  const finalText = finalFacts.map(formatLine).join('\n');
  const finalTokens = estimateTokens(finalText);

  return {
    text: finalText,
    tokens: finalTokens,
    fact_count: entries.length,
    included_count: finalFacts.length,
    omitted_keys: omittedKeys.sort(),
    facts: finalFacts,
  };
}

/**
 * Retrieve a single general fact by key (including facts omitted from the default 400-token block).
 * Derives `age` from `birth_date` on read when key === 'age'.
 *
 * @param {object} storage
 * @param {string} userId
 * @param {{ key: string }} input
 * @param {{ now?: string|Date }} [opts]
 * @returns {object|null}
 */
function getFact(storage, userId, input, opts = {}) {
  const key = normalizeFactKey(input && input.key);
  if (!key) return null;

  if (key === 'age') {
    const birthFact = storage.getFact(userId, 'birth_date');
    if (!birthFact) return null;
    const derived = deriveAge(birthFact.value, resolveNowDate(opts.now));
    if (derived === null) return null;
    return {
      user_id: birthFact.user_id,
      key: 'age',
      value: String(derived),
      confidence: birthFact.confidence,
      source: 'derived:birth_date',
      explicit: birthFact.explicit,
      created_at: birthFact.created_at,
      updated_at: birthFact.updated_at,
      derived: true,
    };
  }

  return storage.getFact(userId, key);
}

/**
 * Layer A: Upsert a general fact with sensitive-category guard, conflict detection,
 * PII scrubbing, history logging, and idempotency support.
 *
 * @param {object} storage
 * @param {string} userId
 * @param {{
 *   key: string,
 *   value: string|number|boolean,
 *   confidence?: number,
 *   source?: string,
 *   explicit?: boolean,
 *   confirmOverwrite?: boolean,
 *   idempotency_key?: string
 * }} input
 * @param {{ now?: string|Date, config?: object }} [opts]
 */
function setFact(storage, userId, input, opts = {}) {
  if (!input || typeof input !== 'object') {
    return { ok: false, error: 'validation_error', message: 'Fact input must be an object.' };
  }

  if (input.idempotency_key) {
    const cached = storage.getIdempotent(userId, input.idempotency_key);
    if (cached) return cached;
  }

  const cfg = (opts && opts.config) || storage.config || DEFAULT_CONFIG;
  const key = normalizeFactKey(input.key);
  if (!key || key.length > 100) {
    return {
      ok: false,
      error: 'validation_error',
      message: 'Fact key must be a non-empty string (max 100 chars).',
    };
  }

  if (key === 'age') {
    return {
      ok: false,
      error: 'validation_error',
      message: 'Never store stale age directly; store birth_date instead (age is derived at read time).',
    };
  }

  if (input.value === undefined || input.value === null || String(input.value).trim() === '') {
    return {
      ok: false,
      error: 'validation_error',
      message: 'Fact value must be a non-empty value.',
    };
  }

  const scrubbedValue = scrubSensitiveData(String(input.value).trim());
  const explicit = input.explicit === true;
  const confirmOverwrite = input.confirmOverwrite === true;
  const source = typeof input.source === 'string' && input.source.trim()
    ? input.source.trim()
    : (explicit ? 'user_explicit' : 'agent_inferred');
  const rawConfidence = typeof input.confidence === 'number' && Number.isFinite(input.confidence)
    ? input.confidence
    : (explicit ? 1.0 : 0.8);
  const confidence = Math.max(0, Math.min(1, rawConfidence));

  // Sensitive category protection (health, religion, politics)
  const sensitiveCategory = detectSensitiveCategory(key, scrubbedValue, cfg);
  if (sensitiveCategory && !explicit) {
    return {
      ok: false,
      error: 'sensitive_category_requires_explicit',
      data: {
        key,
        category: sensitiveCategory,
        requires_explicit: true,
      },
      message: `Refusing to store sensitive (${sensitiveCategory}) fact "${key}" without explicit user instruction (explicit: true).`,
    };
  }

  // Conflict check against existing stored fact
  const existing = storage.getFact(userId, key);
  if (existing && existing.value !== scrubbedValue && !explicit && !confirmOverwrite) {
    return {
      ok: false,
      error: 'conflict',
      data: {
        existing,
        proposed: {
          key,
          value: scrubbedValue,
          confidence,
          source,
        },
        needs_confirmation: true,
      },
      message: `Fact "${key}" already has value "${existing.value}". Confirm with the user and retry with confirmOverwrite: true or explicit: true.`,
    };
  }

  const nowIso = resolveNowDate(opts.now).toISOString();

  const result = storage.transaction(() => {
    const saved = storage.upsertFact(userId, {
      key,
      value: scrubbedValue,
      confidence,
      source,
      explicit,
      created_at: existing ? existing.created_at : nowIso,
      updated_at: nowIso,
    });

    let historyEntry = null;
    if (!existing || existing.value !== scrubbedValue) {
      historyEntry = storage.addFactHistory(userId, {
        key,
        old_value: existing ? existing.value : null,
        new_value: scrubbedValue,
        source,
        changed_at: nowIso,
      });
    }

    const res = {
      ok: true,
      data: {
        fact: saved,
        updated: Boolean(existing),
        previous_value: existing ? existing.value : null,
        history_entry: historyEntry,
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
 * Layer A: Hard-delete a general fact by key.
 *
 * @param {object} storage
 * @param {string} userId
 * @param {{ key: string }} input
 */
function deleteFact(storage, userId, input) {
  const key = normalizeFactKey(input && input.key);
  if (!key) {
    return {
      ok: false,
      error: 'validation_error',
      message: 'Fact key is required to delete a fact.',
    };
  }

  const res = storage.deleteFact(userId, key);
  return {
    ok: true,
    data: {
      key,
      deleted: Boolean(res && res.deleted),
    },
  };
}

/**
 * Layer A: List change history for general facts (all keys or a specific key).
 *
 * @param {object} storage
 * @param {string} userId
 * @param {{ key?: string, limit?: number }} [input]
 */
function listFactHistory(storage, userId, input = {}) {
  const key = input && input.key ? normalizeFactKey(input.key) : null;
  const limit = input && typeof input.limit === 'number' ? input.limit : 50;
  const history = storage.listFactHistory(userId, key, limit);
  return {
    ok: true,
    data: {
      history,
      count: history.length,
    },
  };
}

module.exports = {
  getGeneralMemory,
  getFact,
  setFact,
  deleteFact,
  listFactHistory,
};
