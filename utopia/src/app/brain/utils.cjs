'use strict';

const crypto = require('node:crypto');
const { DEFAULT_CONFIG } = require('./config.cjs');

// ============================================================================
// ULID Generator (Monotonic, Time-Sortable, 26-char Crockford Base32)
// ============================================================================

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_LEN = 10;
const RANDOM_LEN = 16;

let _lastUlidTime = -1;
let _lastUlidRandom = new Uint8Array(RANDOM_LEN);

function encodeTime(ms) {
  let t = Math.floor(ms);
  let out = '';
  for (let i = TIME_LEN - 1; i >= 0; i--) {
    const mod = t % 32;
    out = CROCKFORD[mod] + out;
    t = Math.floor(t / 32);
  }
  return out;
}

function randomBase32Values(len) {
  const bytes = crypto.randomBytes(len);
  const vals = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    vals[i] = bytes[i] & 31;
  }
  return vals;
}

function incrementBase32Values(vals) {
  const next = new Uint8Array(vals);
  for (let i = next.length - 1; i >= 0; i--) {
    if (next[i] < 31) {
      next[i] += 1;
      return next;
    }
    next[i] = 0;
  }
  // Overflow fallback (practically impossible in 1ms)
  return randomBase32Values(vals.length);
}

/**
 * Generate a monotonic, time-sortable 26-character Crockford Base32 ULID.
 * @param {number} [timestampMs]
 * @returns {string}
 */
function generateUlid(timestampMs) {
  const now = typeof timestampMs === 'number' && Number.isFinite(timestampMs)
    ? Math.max(0, Math.floor(timestampMs))
    : Date.now();

  let randVals;
  if (now === _lastUlidTime) {
    randVals = incrementBase32Values(_lastUlidRandom);
  } else {
    _lastUlidTime = now;
    randVals = randomBase32Values(RANDOM_LEN);
  }
  _lastUlidRandom = randVals;

  let randStr = '';
  for (let i = 0; i < RANDOM_LEN; i++) {
    randStr += CROCKFORD[randVals[i]];
  }
  return encodeTime(now) + randStr;
}

// ============================================================================
// Token Estimation & Sentence-Aware Truncation
// ============================================================================

/**
 * Conservative token estimator: Math.ceil(text.length / 3.5).
 * @param {string} text
 * @returns {number}
 */
function estimateTokens(text) {
  if (text === null || text === undefined) return 0;
  const str = String(text);
  if (!str.length) return 0;
  return Math.ceil(str.length / 3.5);
}

/**
 * Truncate text to fit within maxTokens, avoiding mid-sentence cuts where possible.
 * @param {string} text
 * @param {number} maxTokens
 * @returns {string}
 */
function truncateToTokens(text, maxTokens) {
  if (text === null || text === undefined) return '';
  const str = String(text).trim();
  if (!str || !maxTokens || maxTokens <= 0) return '';
  if (estimateTokens(str) <= maxTokens) return str;

  const maxChars = Math.floor(maxTokens * 3.5);
  if (maxChars <= 3) {
    return str.slice(0, Math.max(0, maxChars));
  }

  const slice = str.slice(0, maxChars);

  // Prefer cutting at a sentence boundary if it retains at least 40% of budget
  const minSentenceCut = Math.floor(maxChars * 0.4);
  let bestSentenceEnd = -1;
  const sentenceRe = /[.!?](?:\s|$)/g;
  let m;
  while ((m = sentenceRe.exec(slice)) !== null) {
    const endIdx = m.index + 1; // include punctuation
    if (endIdx >= minSentenceCut && endIdx <= maxChars) {
      bestSentenceEnd = endIdx;
    }
  }
  if (bestSentenceEnd > 0) {
    return slice.slice(0, bestSentenceEnd).trim();
  }

  // Otherwise try newline boundary
  const lastNewline = slice.lastIndexOf('\n');
  if (lastNewline >= minSentenceCut) {
    return slice.slice(0, lastNewline).trim();
  }

  // Fall back to word boundary with ellipsis, guaranteeing <= maxChars
  const ellipsisBudget = maxChars - 3;
  const wordSlice = str.slice(0, ellipsisBudget);
  const lastSpace = wordSlice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(ellipsisBudget * 0.4)
    ? wordSlice.slice(0, lastSpace).trimEnd()
    : wordSlice.trimEnd();

  return `${cut}...`;
}

// ============================================================================
// Sensitive Data Scrubber & Category Detector
// ============================================================================

/**
 * Scrub/mask sensitive PII & secrets from text:
 * - 13-19 digit card numbers -> "card ending XXXX"
 * - passwords / passcodes / api keys -> "[REDACTED]"
 * - CVV / CVC -> "[REDACTED CVV]"
 * - SSN -> "[REDACTED SSN]"
 * - Passport numbers -> "[REDACTED PASSPORT]"
 * @param {string} text
 * @returns {string}
 */
function scrubSensitiveData(text) {
  if (text === null || text === undefined) return '';
  let out = String(text);

  // 1. Passwords / passcodes / secrets / API keys
  out = out.replace(
    /\b(password|passwd|pwd|passcode|pin\s*code|secret\s*key|api[_\-\s]?key)\b(\s*(?:is|[:=])\s*)([^\s,;]+)/gi,
    '$1$2[REDACTED]'
  );

  // 2. CVV / CVC / security code
  out = out.replace(
    /\b(cvv2?|cvc2?|cid|security\s*code)\b(\s*(?:is|[:=#])?\s*)\d{3,4}\b/gi,
    '$1$2[REDACTED CVV]'
  );

  // 3. SSN (XXX-XX-XXXX or "SSN: 123456789")
  out = out.replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED SSN]');
  out = out.replace(/\b(ssn|social\s*security(?:\s*number)?)\b(\s*(?:is|[:=#])?\s*)\d{9}\b/gi, '$1$2[REDACTED SSN]');

  // 4. Passport numbers (explicitly labeled)
  out = out.replace(
    /\b(passport\s*(?:number|no\.?|#)?)\b(\s*(?:is|[:=#])?\s*)(?=[A-Z0-9]{6,12}\b)(?=[A-Z0-9]*\d)[A-Z0-9]{6,12}\b/gi,
    '$1$2[REDACTED PASSPORT]'
  );

  // 5. Payment card numbers: 13 to 19 digits, optionally grouped by spaces or hyphens.
  // Avoid matching inside alphanumeric tokens (like ULIDs or hashes).
  out = out.replace(
    /(?<![A-Za-z0-9])(?:\d[ -]?){12,18}\d(?![A-Za-z0-9])/g,
    (match) => {
      const digits = match.replace(/\D/g, '');
      if (digits.length < 13 || digits.length > 19) return match;
      const last4 = digits.slice(-4);
      return `card ending ${last4}`;
    }
  );

  return out;
}

/**
 * Recursively scrub strings inside an object/array.
 * @param {any} value
 * @returns {any}
 */
function scrubSensitiveObject(value) {
  if (typeof value === 'string') return scrubSensitiveData(value);
  if (Array.isArray(value)) return value.map(scrubSensitiveObject);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = scrubSensitiveObject(v);
    }
    return out;
  }
  return value;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Detect if a key/value pair falls under a sensitive category (health, religion, politics).
 * Returns the category name or null.
 * @param {string} key
 * @param {string} [value]
 * @param {object} [config]
 * @returns {string|null}
 */
function detectSensitiveCategory(key, value = '', config = DEFAULT_CONFIG) {
  const categories = (config && config.sensitiveCategories) || DEFAULT_CONFIG.sensitiveCategories;
  const combined = `${String(key || '')} ${String(value || '')}`
    .toLowerCase()
    .replace(/[_-]+/g, ' ');

  for (const [category, keywords] of Object.entries(categories)) {
    for (const kw of keywords) {
      const normalizedKw = String(kw).toLowerCase().replace(/[_-]+/g, ' ');
      const re = new RegExp(`\\b${escapeRegex(normalizedKw)}\\b`, 'i');
      if (re.test(combined)) {
        return category;
      }
    }
  }
  return null;
}

// ============================================================================
// Date & Age Helpers
// ============================================================================

/**
 * Derive integer age in years from an ISO birthDate and reference `now`.
 * Never stores stale age; always computes on read.
 * @param {string|Date} birthDate
 * @param {string|Date} [now]
 * @returns {number|null}
 */
function deriveAge(birthDate, now = new Date()) {
  if (!birthDate) return null;

  let bYear;
  let bMonth;
  let bDay;
  if (typeof birthDate === 'string') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(birthDate.trim());
    if (m) {
      bYear = Number(m[1]);
      bMonth = Number(m[2]);
      bDay = Number(m[3]);
    } else {
      const parsed = new Date(birthDate);
      if (Number.isNaN(parsed.getTime())) return null;
      bYear = parsed.getUTCFullYear();
      bMonth = parsed.getUTCMonth() + 1;
      bDay = parsed.getUTCDate();
    }
  } else if (birthDate instanceof Date && !Number.isNaN(birthDate.getTime())) {
    bYear = birthDate.getUTCFullYear();
    bMonth = birthDate.getUTCMonth() + 1;
    bDay = birthDate.getUTCDate();
  } else {
    return null;
  }

  const ref = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(ref.getTime())) return null;

  const nYear = ref.getUTCFullYear();
  const nMonth = ref.getUTCMonth() + 1;
  const nDay = ref.getUTCDate();

  let age = nYear - bYear;
  if (nMonth < bMonth || (nMonth === bMonth && nDay < bDay)) {
    age -= 1;
  }
  if (age < 0 || age > 150) return null;
  return age;
}

function getLocalDateParts(date, timezone = 'UTC') {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = fmt.formatToParts(date);
    const map = {};
    for (const p of parts) {
      map[p.type] = p.value;
    }
    return {
      year: Number(map.year),
      month: Number(map.month),
      day: Number(map.day),
    };
  } catch {
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
    };
  }
}

function formatYmd(year, month, day) {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysToYmd(year, month, day, deltaDays) {
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function addMonthsToYmd(year, month, day, deltaMonths) {
  const dt = new Date(Date.UTC(year, month - 1 + deltaMonths, day));
  return formatYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

const MONTH_MAP = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

/**
 * Normalize an absolute or relative date string to ISO 8601 (`YYYY-MM-DD` or full ISO)
 * in the user's timezone relative to `now`.
 * @param {string|Date} input
 * @param {string} [timezone='UTC']
 * @param {string|Date} [now]
 * @returns {string|null}
 */
function normalizeIsoDate(input, timezone = 'UTC', now = new Date()) {
  if (!input) return null;

  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return null;
    return input.toISOString();
  }

  const raw = String(input).trim();
  if (!raw) return null;

  // Already ISO 8601 full timestamp
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) {
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }

  // Already ISO date YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return raw;
  }

  const refDate = now instanceof Date ? now : new Date(now);
  const safeRef = Number.isNaN(refDate.getTime()) ? new Date() : refDate;
  const { year, month, day } = getLocalDateParts(safeRef, timezone);
  const lower = raw.toLowerCase();

  if (lower === 'today' || lower === 'now') {
    return formatYmd(year, month, day);
  }
  if (lower === 'yesterday') {
    return addDaysToYmd(year, month, day, -1);
  }
  if (lower === 'tomorrow') {
    return addDaysToYmd(year, month, day, 1);
  }
  if (lower === 'last week') {
    return addDaysToYmd(year, month, day, -7);
  }
  if (lower === 'next week') {
    return addDaysToYmd(year, month, day, 7);
  }
  if (lower === 'last month') {
    return addMonthsToYmd(year, month, day, -1);
  }
  if (lower === 'next month') {
    return addMonthsToYmd(year, month, day, 1);
  }
  if (lower === 'last year') {
    return formatYmd(year - 1, month, day);
  }
  if (lower === 'next year') {
    return formatYmd(year + 1, month, day);
  }

  // "N days/weeks/months/years ago"
  const agoMatch = /^(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+(day|week|month|year)s?\s+ago$/.exec(lower);
  if (agoMatch) {
    const numWords = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    const n = numWords[agoMatch[1]] || Number(agoMatch[1]);
    const unit = agoMatch[2];
    if (unit === 'day') return addDaysToYmd(year, month, day, -n);
    if (unit === 'week') return addDaysToYmd(year, month, day, -n * 7);
    if (unit === 'month') return addMonthsToYmd(year, month, day, -n);
    if (unit === 'year') return formatYmd(year - n, month, day);
  }

  // "in N days/weeks/months/years"
  const inMatch = /^in\s+(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+(day|week|month|year)s?$/.exec(lower);
  if (inMatch) {
    const numWords = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    const n = numWords[inMatch[1]] || Number(inMatch[1]);
    const unit = inMatch[2];
    if (unit === 'day') return addDaysToYmd(year, month, day, n);
    if (unit === 'week') return addDaysToYmd(year, month, day, n * 7);
    if (unit === 'month') return addMonthsToYmd(year, month, day, n);
    if (unit === 'year') return formatYmd(year + n, month, day);
  }

  // "12 Dec 2026" or "12 December 2026"
  const dmyMatch = /^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/i.exec(raw);
  if (dmyMatch && MONTH_MAP[dmyMatch[2].toLowerCase()]) {
    return formatYmd(Number(dmyMatch[3]), MONTH_MAP[dmyMatch[2].toLowerCase()], Number(dmyMatch[1]));
  }

  // "Dec 12, 2026" or "December 12 2026"
  const mdyMatch = /^([a-z]+)\s+(\d{1,2}),?\s+(\d{4})$/i.exec(raw);
  if (mdyMatch && MONTH_MAP[mdyMatch[1].toLowerCase()]) {
    return formatYmd(Number(mdyMatch[3]), MONTH_MAP[mdyMatch[1].toLowerCase()], Number(mdyMatch[2]));
  }

  // Native Date fallback
  const fallback = new Date(raw);
  if (!Number.isNaN(fallback.getTime())) {
    return formatYmd(fallback.getUTCFullYear(), fallback.getUTCMonth() + 1, fallback.getUTCDate());
  }

  return null;
}

// ============================================================================
// Text Tokenization for BM25 Indexing & Querying
// ============================================================================

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has',
  'have', 'he', 'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the',
  'to', 'was', 'were', 'will', 'with', 'this', 'these', 'those',
]);

/**
 * Tokenize text into normalized lowercase terms suitable for BM25 indexing/search.
 * @param {string} text
 * @param {{ keepStopwords?: boolean }} [opts]
 * @returns {string[]}
 */
function tokenizeText(text, opts = {}) {
  if (!text) return [];
  const raw = String(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  if (!raw) return [];
  const tokens = raw.split(/\s+/);
  const keepStopwords = Boolean(opts.keepStopwords);
  const result = [];
  for (const tok of tokens) {
    if (tok.length < 2) continue;
    if (!keepStopwords && STOPWORDS.has(tok)) continue;
    result.push(tok);
  }
  return result;
}

module.exports = {
  generateUlid,
  estimateTokens,
  truncateToTokens,
  scrubSensitiveData,
  scrubSensitiveObject,
  detectSensitiveCategory,
  deriveAge,
  normalizeIsoDate,
  tokenizeText,
};
