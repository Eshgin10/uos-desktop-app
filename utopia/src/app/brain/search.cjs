'use strict';

const { DEFAULT_CONFIG } = require('./config.cjs');
const {
  estimateTokens,
  truncateToTokens,
  tokenizeText,
} = require('./utils.cjs');

// ============================================================================
// Per-Storage 5-Minute In-Memory Session Cache (isolated per storage instance)
// ============================================================================

const _storageCaches = new WeakMap();

function getUserCache(storage) {
  let cache = _storageCaches.get(storage);
  if (!cache) {
    cache = new Map();
    _storageCaches.set(storage, cache);
  }
  return cache;
}

/**
 * Invalidate cached search results for a specific user (or all users if omitted).
 * @param {object} storage
 * @param {string} [userId]
 */
function invalidateSearchCache(storage, userId) {
  if (!storage) return;
  const cache = _storageCaches.get(storage);
  if (!cache) return;
  if (!userId) {
    cache.clear();
    return;
  }
  const prefix = `${String(userId).trim()}::`;
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) {
      cache.delete(key);
    }
  }
}

// ============================================================================
// Stage 0: Trigger Gate (shouldSearchRecords)
// ============================================================================

const PAST_TRIGGER_PATTERNS = [
  /\bremember\b/i,
  /\blast\s+time\b/i,
  /\bwhen\s+did\s+i\b/i,
  /\bwhat\s+did\s+i\b/i,
  /\bwhere\s+did\s+i\b/i,
  /\bwho\s+did\s+i\b/i,
  /\bhow\s+much\s+did\s+i\b/i,
  /\bdid\s+i\s+(?:ever|already|buy|book|go|visit|order|fly|stay|see|meet|pay|decide|cancel|schedule)\b/i,
  /\bhave\s+i\s+(?:ever|already|been|bought|booked|visited|ordered|flown|stayed|seen|met)\b/i,
  /\bthat\s+(?:trip|flight|hotel|booking|purchase|order|appointment|doctor|meeting|decision|milestone|restaurant|dinner|car|vacation|holiday)\b/i,
  /\bmy\s+(?:last|previous|past|old|earlier)\s+(?:trip|flight|hotel|booking|purchase|order|appointment|doctor|visit|decision|vacation|stay)\b/i,
  /\b(?:last|past)\s+(?:summer|winter|spring|fall|autumn|year|month|week)\b/i,
  /\b(?:\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:day|week|month|year)s?\s+ago\b/i,
  /\bback\s+in\s+(?:19|20)\d{2}\b/i,
  /\bin\s+(?:19|20)\d{2}\b/i,
  /\b(?:previously|earlier|before)\b.*\b(?:bought|booked|went|flew|stayed|visited|ordered|decided|paid)\b/i,
  /\b(?:went\s+to|flew\s+to|stayed\s+at|bought\s+a|ordered\s+a)\b/i,
];

/**
 * Stage 0 trigger gate: returns true only when the user's message refers to
 * past events/records and warrants calling `search_records`.
 * @param {string} message
 * @returns {boolean}
 */
function shouldSearchRecords(message) {
  if (typeof message !== 'string') return false;
  const trimmed = message.trim();
  if (!trimmed) return false;
  for (const re of PAST_TRIGGER_PATTERNS) {
    if (re.test(trimmed)) return true;
  }
  return false;
}

// ============================================================================
// Stage 1: Rule-Based Query Understanding
// ============================================================================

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

const NUM_WORDS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4,
  five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};

const QUERY_FILLER_WORDS = new Set([
  'remember', 'when', 'what', 'where', 'who', 'why', 'how', 'did', 'do', 'does',
  'have', 'had', 'ever', 'already', 'last', 'time', 'tell', 'me', 'my', 'mine',
  'you', 'your', 'can', 'could', 'would', 'should', 'please', 'about', 'show',
  'find', 'search', 'check', 'know', 'went', 'go', 'going', 'been', 'got', 'get',
  'much', 'many', 'back', 'ago', 'year', 'years', 'month', 'months', 'week',
  'weeks', 'day', 'days', 'summer', 'winter', 'spring', 'fall', 'autumn',
  'yesterday', 'today', 'previous', 'previously', 'earlier', 'past', 'before',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
  'september', 'october', 'november', 'december', 'jan', 'feb', 'mar', 'apr',
  'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
]);

const NON_ENTITY_CAP_WORDS = new Set([
  'Remember', 'When', 'What', 'Where', 'Who', 'Why', 'How', 'Did', 'Do', 'Does',
  'Have', 'Had', 'Can', 'Could', 'Would', 'Should', 'Please', 'Tell', 'Show',
  'Find', 'Search', 'Check', 'My', 'The', 'That', 'This', 'These', 'Those',
  'Last', 'Past', 'Back', 'In', 'On', 'At', 'For', 'From', 'To', 'About', 'I',
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December', 'Jan', 'Feb', 'Mar', 'Apr',
  'Jun', 'Jul', 'Aug', 'Sep', 'Sept', 'Oct', 'Nov', 'Dec',
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
  'Summer', 'Winter', 'Spring', 'Fall', 'Autumn',
]);

const EVENT_TYPE_HINTS = [
  { types: ['trip', 'booking'], terms: ['flight', 'fly', 'flew', 'plane', 'airline', 'airfare', 'trip', 'travel', 'vacation', 'holiday', 'journey', 'hotel', 'stay', 'airbnb', 'resort'] },
  { types: ['booking'], terms: ['booked', 'booking', 'reservation', 'reserved', 'ticket'] },
  { types: ['purchase'], terms: ['buy', 'bought', 'purchase', 'purchased', 'order', 'ordered', 'paid', 'shop', 'shopping', 'spent'] },
  { types: ['appointment'], terms: ['appointment', 'doctor', 'dentist', 'clinic', 'checkup', 'hospital', 'medical', 'therapy', 'haircut'] },
  { types: ['decision'], terms: ['decided', 'decision', 'chose', 'chosen', 'picked', 'switched'] },
  { types: ['milestone'], terms: ['milestone', 'graduated', 'graduation', 'promoted', 'promotion', 'anniversary', 'married', 'moved', 'hired', 'launched'] },
  { types: ['communication'], terms: ['emailed', 'email', 'called', 'spoke', 'talked', 'messaged', 'meeting'] },
];

function getLocalParts(date, timezone = 'UTC') {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const parts = fmt.formatToParts(date);
    const map = {};
    for (const p of parts) map[p.type] = p.value;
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

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatYmd(y, m, d) {
  return `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
}

function lastDayOfMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function shiftDays(year, month, day, delta) {
  const dt = new Date(Date.UTC(year, month - 1, day + delta));
  return formatYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/**
 * Resolve relative time expressions in a query to `{ date_range, relative_time }`.
 * @param {string} query
 * @param {Date} nowDate
 * @param {string} timezone
 * @returns {{ date_range: { start: string, end: string } | null, relative_time: string | null }}
 */
function resolveRelativeTime(query, nowDate, timezone = 'UTC') {
  const lower = String(query || '').toLowerCase();
  const { year, month, day } = getLocalParts(nowDate, timezone);

  // "last summer" / "this summer" / etc.
  const seasonMatch = /\b(last|this)\s+(summer|winter|spring|fall|autumn)\b/.exec(lower);
  if (seasonMatch) {
    const which = seasonMatch[1];
    const season = seasonMatch[2];
    let sYear = year;
    if (season === 'summer') {
      if (which === 'last') sYear = month >= 9 ? year : year - 1;
      return {
        relative_time: seasonMatch[0],
        date_range: { start: formatYmd(sYear, 6, 1), end: formatYmd(sYear, 8, 31) },
      };
    }
    if (season === 'spring') {
      if (which === 'last') sYear = month >= 6 ? year : year - 1;
      return {
        relative_time: seasonMatch[0],
        date_range: { start: formatYmd(sYear, 3, 1), end: formatYmd(sYear, 5, 31) },
      };
    }
    if (season === 'fall' || season === 'autumn') {
      if (which === 'last') sYear = month >= 12 ? year : year - 1;
      return {
        relative_time: seasonMatch[0],
        date_range: { start: formatYmd(sYear, 9, 1), end: formatYmd(sYear, 11, 30) },
      };
    }
    if (season === 'winter') {
      // Winter spans Dec (y-1) to Feb (y)
      let endYear = which === 'last' ? (month >= 3 ? year : year - 1) : (month === 12 ? year + 1 : year);
      return {
        relative_time: seasonMatch[0],
        date_range: {
          start: formatYmd(endYear - 1, 12, 1),
          end: formatYmd(endYear, 2, lastDayOfMonth(endYear, 2)),
        },
      };
    }
  }

  // "N years/months/weeks/days ago"
  const agoMatch = /\b(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+(year|month|week|day)s?\s+ago\b/.exec(lower);
  if (agoMatch) {
    const n = NUM_WORDS[agoMatch[1]] || Number(agoMatch[1]);
    const unit = agoMatch[2];
    if (unit === 'year') {
      const targetYear = year - n;
      return {
        relative_time: agoMatch[0],
        date_range: { start: formatYmd(targetYear, 1, 1), end: formatYmd(targetYear, 12, 31) },
      };
    }
    if (unit === 'month') {
      const dt = new Date(Date.UTC(year, month - 1 - n, 1));
      const ty = dt.getUTCFullYear();
      const tm = dt.getUTCMonth() + 1;
      return {
        relative_time: agoMatch[0],
        date_range: { start: formatYmd(ty, tm, 1), end: formatYmd(ty, tm, lastDayOfMonth(ty, tm)) },
      };
    }
    if (unit === 'week') {
      return {
        relative_time: agoMatch[0],
        date_range: {
          start: shiftDays(year, month, day, -n * 7 - 7),
          end: shiftDays(year, month, day, -n * 7 + 7),
        },
      };
    }
    if (unit === 'day') {
      return {
        relative_time: agoMatch[0],
        date_range: {
          start: shiftDays(year, month, day, -n - 1),
          end: shiftDays(year, month, day, -n + 1),
        },
      };
    }
  }

  // "last year" / "this year"
  if (/\blast\s+year\b/.test(lower)) {
    return {
      relative_time: 'last year',
      date_range: { start: formatYmd(year - 1, 1, 1), end: formatYmd(year - 1, 12, 31) },
    };
  }
  if (/\bthis\s+year\b/.test(lower)) {
    return {
      relative_time: 'this year',
      date_range: { start: formatYmd(year, 1, 1), end: formatYmd(year, 12, 31) },
    };
  }

  // "last month" / "this month"
  if (/\blast\s+month\b/.test(lower)) {
    const dt = new Date(Date.UTC(year, month - 2, 1));
    const ty = dt.getUTCFullYear();
    const tm = dt.getUTCMonth() + 1;
    return {
      relative_time: 'last month',
      date_range: { start: formatYmd(ty, tm, 1), end: formatYmd(ty, tm, lastDayOfMonth(ty, tm)) },
    };
  }
  if (/\bthis\s+month\b/.test(lower)) {
    return {
      relative_time: 'this month',
      date_range: { start: formatYmd(year, month, 1), end: formatYmd(year, month, lastDayOfMonth(year, month)) },
    };
  }

  // "last week" / "yesterday"
  if (/\blast\s+week\b/.test(lower)) {
    return {
      relative_time: 'last week',
      date_range: { start: shiftDays(year, month, day, -14), end: formatYmd(year, month, day) },
    };
  }
  if (/\byesterday\b/.test(lower)) {
    const ymd = shiftDays(year, month, day, -1);
    return {
      relative_time: 'yesterday',
      date_range: { start: ymd, end: ymd },
    };
  }

  // "in <Month> <Year>" or "<Month> <Year>"
  const monthYearMatch = /\b(?:in\s+)?(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\s+((?:19|20)\d{2})\b/i.exec(lower);
  if (monthYearMatch) {
    const mNum = MONTH_MAP[monthYearMatch[1].toLowerCase()];
    const yNum = Number(monthYearMatch[2]);
    return {
      relative_time: monthYearMatch[0],
      date_range: { start: formatYmd(yNum, mNum, 1), end: formatYmd(yNum, mNum, lastDayOfMonth(yNum, mNum)) },
    };
  }

  // "in <Month>" or "last <Month>"
  const monthOnlyMatch = /\b(?:in|last)\s+(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b/i.exec(lower);
  if (monthOnlyMatch) {
    const mNum = MONTH_MAP[monthOnlyMatch[1].toLowerCase()];
    const yNum = mNum <= month ? year : year - 1;
    return {
      relative_time: monthOnlyMatch[0],
      date_range: { start: formatYmd(yNum, mNum, 1), end: formatYmd(yNum, mNum, lastDayOfMonth(yNum, mNum)) },
    };
  }

  // "in <Year>"
  const yearOnlyMatch = /\b(?:in|from|during)\s+((?:19|20)\d{2})\b/.exec(lower);
  if (yearOnlyMatch) {
    const yNum = Number(yearOnlyMatch[1]);
    return {
      relative_time: yearOnlyMatch[0],
      date_range: { start: formatYmd(yNum, 1, 1), end: formatYmd(yNum, 12, 31) },
    };
  }

  return { date_range: null, relative_time: null };
}

/**
 * Extract likely entity names (proper nouns / capitalized phrases) from query text.
 * @param {string} query
 * @returns {string[]}
 */
function extractQueryEntities(query) {
  const entities = [];
  const seen = new Set();
  const re = /\b([A-Z][a-zA-Z0-9'&-]*(?:\s+[A-Z][a-zA-Z0-9'&-]*){0,2})\b/g;
  let m;
  while ((m = re.exec(String(query || ''))) !== null) {
    const phrase = m[1].trim();
    if (!phrase || phrase.length < 2) continue;
    const parts = phrase.split(/\s+/);
    // Strip leading non-entity words (e.g. "Remember London" -> "London")
    while (parts.length > 0 && NON_ENTITY_CAP_WORDS.has(parts[0])) {
      parts.shift();
    }
    if (parts.length === 0) continue;
    const clean = parts.join(' ');
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    entities.push(clean);
  }
  return entities;
}

/**
 * Stage 1: Rule-based query understanding + synonym expansion.
 * @param {string} query
 * @param {{ now?: Date|string, timezone?: string, config?: object }} [opts]
 * @returns {object}
 */
function parseSearchQuery(query, opts = {}) {
  const config = opts.config || DEFAULT_CONFIG;
  const nowDate = opts.now ? (opts.now instanceof Date ? opts.now : new Date(opts.now)) : new Date();
  const safeNow = Number.isNaN(nowDate.getTime()) ? new Date() : nowDate;
  const timezone = opts.timezone || 'UTC';

  const { date_range, relative_time } = resolveRelativeTime(query, safeNow, timezone);
  const entities = extractQueryEntities(query);

  const allTokens = tokenizeText(query);
  const keywords = [];
  for (const tok of allTokens) {
    if (QUERY_FILLER_WORDS.has(tok)) continue;
    if (/^(19|20)\d{2}$/.test(tok) && date_range) continue;
    if (!keywords.includes(tok)) keywords.push(tok);
  }

  // Expand synonyms from config.cjs
  const synonymsMap = (config && config.synonyms) || DEFAULT_CONFIG.synonyms;
  const expandedSet = new Set(keywords);
  for (const kw of keywords) {
    const syns = synonymsMap[kw];
    if (Array.isArray(syns)) {
      for (const s of syns) {
        expandedSet.add(String(s).toLowerCase());
      }
    }
  }
  for (const ent of entities) {
    for (const tok of tokenizeText(ent)) {
      expandedSet.add(tok);
    }
  }

  // Infer possible event types from query terms
  let inferredEventTypes = null;
  const tokenSet = new Set(allTokens);
  for (const hint of EVENT_TYPE_HINTS) {
    if (hint.terms.some((t) => tokenSet.has(t))) {
      inferredEventTypes = hint.types;
      break;
    }
  }

  return {
    keywords,
    expanded_keywords: Array.from(expandedSet),
    entities,
    event_type: inferredEventTypes ? inferredEventTypes[0] : null,
    inferred_event_types: inferredEventTypes,
    date_range,
    relative_time,
  };
}

// ============================================================================
// Stage 4 Helper: Cosine Similarity & Reciprocal Rank Fusion
// ============================================================================

function cosineSimilarity(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    const a = Number(vecA[i]) || 0;
    const b = Number(vecB[i]) || 0;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function isThenable(val) {
  return val !== null && (typeof val === 'object' || typeof val === 'function') && typeof val.then === 'function';
}

// ============================================================================
// Stage 5 & 6 Helpers: Reranking, Confidence, Progressive Disclosure
// ============================================================================

function parseIsoMs(isoStr) {
  if (!isoStr) return null;
  const s = String(isoStr).trim();
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00.000Z`) : Date.parse(s);
  return Number.isNaN(ms) ? null : ms;
}

function computeKeywordCoverage(rec, coreKeywords, queryEntities) {
  const haystack = `${rec.title} ${rec.summary} ${(rec.tags || []).join(' ')} ${(rec.entities || []).join(' ')}`.toLowerCase();
  const hayTokens = new Set(tokenizeText(haystack));

  let kwHits = 0;
  for (const kw of coreKeywords) {
    if (hayTokens.has(kw) || haystack.includes(kw)) {
      kwHits += 1;
    }
  }
  const kwRatio = coreKeywords.length > 0 ? kwHits / coreKeywords.length : 1;

  let entHits = 0;
  for (const ent of queryEntities) {
    const norm = ent.toLowerCase();
    if (
      (rec.entities || []).some((e) => String(e).toLowerCase().includes(norm)) ||
      haystack.includes(norm)
    ) {
      entHits += 1;
    }
  }
  const entRatio = queryEntities.length > 0 ? entHits / queryEntities.length : 1;

  return { kwHits, kwRatio, entHits, entRatio };
}

function buildCompactResults(scoredItems, searchCapTokens) {
  const results = [];
  for (const item of scoredItems) {
    const compact = {
      record_id: item.record.record_id,
      occurred_at: item.record.occurred_at,
      title: item.record.title,
      summary: item.record.summary,
      match_confidence: Number(item.confidence.toFixed(3)),
    };

    const candidateList = [...results, compact];
    const est = estimateTokens(JSON.stringify(candidateList));
    if (est <= searchCapTokens) {
      results.push(compact);
      continue;
    }

    // Try trimming summary to fit within remaining token budget
    const currentTokens = results.length > 0 ? estimateTokens(JSON.stringify(results)) : 2;
    const baseWithoutSummary = estimateTokens(
      JSON.stringify({ ...compact, summary: '' })
    );
    const remainingForSummary = searchCapTokens - currentTokens - baseWithoutSummary - 4;
    if (remainingForSummary >= 12) {
      compact.summary = truncateToTokens(compact.summary, remainingForSummary);
      if (estimateTokens(JSON.stringify([...results, compact])) <= searchCapTokens) {
        results.push(compact);
      }
    }
    break;
  }
  return results;
}

// ============================================================================
// Main Staged Search Pipeline
// ============================================================================

/**
 * Staged Token-Efficient Search Pipeline over Layer C Records.
 * Works synchronously by default (and returns a Promise only if semanticSearch
 * is enabled and `embedFn` returns a Promise).
 *
 * @param {object} storage
 * @param {string} userId
 * @param {{ query?: string, filters?: object, limit?: number }} params
 * @param {{ now?: Date|string, timezone?: string, embedFn?: Function, config?: object }} [opts]
 * @returns {object|Promise<object>}
 */
function searchRecords(storage, userId, params = {}, opts = {}) {
  if (!storage) throw new Error('storage is required');
  if (typeof userId !== 'string' || !userId.trim()) {
    throw new Error('userId is required and must be a non-empty string');
  }

  const startMs = Date.now();
  const uid = userId.trim();
  const config = opts.config || storage.config || DEFAULT_CONFIG;
  const searchCfg = config.search || DEFAULT_CONFIG.search;
  const budgetCfg = config.budgets || DEFAULT_CONFIG.budgets;

  const query = typeof params === 'string' ? params : String((params && params.query) || '').trim();
  const explicitFilters = (params && params.filters && typeof params.filters === 'object') ? params.filters : {};
  const defaultK = searchCfg.defaultK || 3;
  const maxK = searchCfg.maxK || 5;
  const requestedLimit = params && params.limit !== undefined ? Number(params.limit) : defaultK;
  const topK = Math.max(1, Math.min(maxK, Number.isFinite(requestedLimit) && requestedLimit > 0 ? Math.floor(requestedLimit) : defaultK));
  const ftsCandidatesLimit = searchCfg.ftsCandidates || 20;
  const searchCapTokens = budgetCfg.searchCap || 600;
  const cacheTtlMs = searchCfg.cacheTtlMs !== undefined ? searchCfg.cacheTtlMs : 300000;

  const nowDate = opts.now ? (opts.now instanceof Date ? opts.now : new Date(opts.now)) : new Date();
  const safeNow = Number.isNaN(nowDate.getTime()) ? new Date() : nowDate;
  const nowMs = safeNow.getTime();

  // Resolve timezone
  let timezone = opts.timezone;
  if (!timezone) {
    try {
      const tzFact = storage.getFact(uid, 'timezone');
      timezone = tzFact && tzFact.value ? String(tzFact.value).trim() : 'UTC';
    } catch {
      timezone = 'UTC';
    }
  }

  // Check 5-minute in-memory session cache
  const cacheKey = `${uid}::${query.toLowerCase()}::${JSON.stringify(explicitFilters)}::${topK}`;
  const cache = getUserCache(storage);
  if (cacheTtlMs > 0) {
    const cachedEntry = cache.get(cacheKey);
    if (cachedEntry && (Date.now() - cachedEntry.storedAt) < cacheTtlMs) {
      const cachedResult = { ...cachedEntry.response, cached: true };
      const latencyMs = Date.now() - startMs;
      storage.logSearch(uid, {
        query,
        stages: ['cache_hit'],
        latency_ms: latencyMs,
        result_count: cachedResult.results.length,
        tokens_returned: cachedResult.tokens_returned,
        status: cachedResult.status,
      });
      return cachedResult;
    }
  }

  const stages = [];

  // Stage 1: Rule-based query understanding
  stages.push('stage1_query_understanding');
  const parsed = parseSearchQuery(query, { now: safeNow, timezone, config });

  const effectiveDateRange = explicitFilters.date_range || parsed.date_range || null;
  const effectiveEventType = explicitFilters.event_type || null;
  const effectiveEntities = Array.isArray(explicitFilters.entities) && explicitFilters.entities.length > 0
    ? explicitFilters.entities
    : null;

  const triedFilters = {
    date_range: effectiveDateRange,
    event_type: effectiveEventType || parsed.event_type || null,
    entities: effectiveEntities || (parsed.entities.length > 0 ? parsed.entities : null),
    keywords: parsed.keywords,
    relative_time: parsed.relative_time,
  };

  // Stage 2: SQL Metadata Filter (only run SQL scan when metadata filters are present)
  let candidateIds = null;
  let sqlFilteredRecords = null;
  const hasMetadataFilter = Boolean(effectiveDateRange || effectiveEventType || effectiveEntities);

  if (hasMetadataFilter) {
    stages.push('stage2_sql_metadata_filter');
    sqlFilteredRecords = storage.findRecordsByFilter(uid, {
      date_range: effectiveDateRange,
      event_type: effectiveEventType,
      entities: effectiveEntities,
      excludeSuperseded: true,
    });
    candidateIds = new Set(sqlFilteredRecords.map((r) => r.record_id));
  }

  // Stage 3: FTS5 / BM25 Lexical Search (top 20 candidates)
  stages.push('stage3_lexical_bm25');
  const searchTerms = parsed.expanded_keywords.length > 0
    ? parsed.expanded_keywords
    : tokenizeText(query);

  let lexicalHits = [];
  if (searchTerms.length > 0) {
    if (!candidateIds || candidateIds.size > 0) {
      lexicalHits = storage.searchLexical(uid, searchTerms, candidateIds, ftsCandidatesLimit);
    }
  } else if (sqlFilteredRecords && sqlFilteredRecords.length > 0) {
    // Pure metadata/date query with no content keywords
    lexicalHits = sqlFilteredRecords.slice(0, ftsCandidatesLimit).map((r) => ({
      record_id: r.record_id,
      bm25: 1.0,
    }));
  }

  // Fetch superseded set once to guarantee superseded records are never returned
  const supersededIds = storage.getSupersededIds(uid);
  const candidateMap = new Map();
  const recordMap = new Map();

  if (sqlFilteredRecords) {
    for (const r of sqlFilteredRecords) {
      recordMap.set(r.record_id, r);
    }
  }

  for (let i = 0; i < lexicalHits.length; i++) {
    const hit = lexicalHits[i];
    if (supersededIds.has(hit.record_id)) continue;
    let rec = recordMap.get(hit.record_id);
    if (!rec) {
      rec = storage.getRecord(uid, hit.record_id);
      if (rec) recordMap.set(rec.record_id, rec);
    }
    if (!rec) continue;
    candidateMap.set(hit.record_id, {
      record: rec,
      bm25: hit.bm25,
      lexRank: i + 1,
      semScore: null,
      semRank: null,
    });
  }

  // Helper to finalize Stages 5 & 6 after optional Stage 4 semantic search
  const finalizePipeline = (semanticUsed) => {
    stages.push('stage5_rerank_and_dedup');
    const candidates = Array.from(candidateMap.values());
    const rrfK = searchCfg.rrfK || 60;

    // Normalize BM25 scores across candidates for confidence calculation
    let maxBm25 = 0;
    for (const c of candidates) {
      if (c.bm25 > maxBm25) maxBm25 = c.bm25;
    }

    const scored = [];
    for (const c of candidates) {
      const rec = c.record;
      const cov = computeKeywordCoverage(rec, parsed.keywords, parsed.entities);

      let relevance;
      if (semanticUsed) {
        const lexRrf = c.lexRank ? 1 / (rrfK + c.lexRank) : 0;
        const semRrf = c.semRank ? 1 / (rrfK + c.semRank) : 0;
        relevance = (lexRrf + semRrf) * 30;
      } else {
        relevance = maxBm25 > 0 ? (c.bm25 / maxBm25) : 0;
      }

      // Bonus for exact core keyword & entity coverage and inferred event_type match
      const coverageBoost = 0.5 + 0.35 * cov.kwRatio + 0.25 * cov.entRatio;
      const typeBoost = parsed.inferred_event_types && parsed.inferred_event_types.includes(rec.event_type)
        ? 1.1
        : 1.0;

      // Gentle recency boost: 1.0 to 1.15
      const occMs = parseIsoMs(rec.occurred_at);
      const ageDays = occMs !== null ? Math.max(0, Math.abs(nowMs - occMs) / (86400 * 1000)) : 365;
      const recencyBoost = 1 + 0.15 / (1 + ageDays / 180);

      // Importance weight: 0.85 to 1.15
      const imp = typeof rec.importance === 'number' ? rec.importance : 0.5;
      const importanceWeight = 0.85 + 0.3 * Math.max(0, Math.min(1, imp));

      const finalScore = relevance * coverageBoost * typeBoost * recencyBoost * importanceWeight;

      // Confidence in [0, 1]
      const rawConf = semanticUsed
        ? Math.min(1, Math.max(cov.kwRatio * 0.5 + cov.entRatio * 0.3, (c.semScore || 0)))
        : Math.min(1, (0.45 * (maxBm25 > 0 ? c.bm25 / maxBm25 : 0) + 0.35 * cov.kwRatio + 0.20 * cov.entRatio));

      // Filter out weak non-matches when core keywords/entities were supplied and none matched
      if (
        !semanticUsed &&
        parsed.keywords.length > 0 &&
        cov.kwHits === 0 &&
        cov.entHits === 0 &&
        c.bm25 < 0.5
      ) {
        continue;
      }

      scored.push({
        record: rec,
        score: finalScore,
        confidence: Math.max(0, Math.min(1, rawConf)),
      });
    }

    scored.sort((a, b) => b.score - a.score || (a.record.occurred_at < b.record.occurred_at ? 1 : -1));

    // Cut to topK
    const topItems = scored.slice(0, topK);

    // Stage 6: Progressive disclosure + hard 600-token cap
    stages.push('stage6_progressive_disclosure');
    const compactResults = buildCompactResults(topItems, searchCapTokens);
    const tokensReturned = estimateTokens(JSON.stringify(compactResults));

    let status = 'ok';
    if (compactResults.length === 0) {
      status = 'no_match';
    } else if (
      compactResults.length >= 2 &&
      compactResults[0].match_confidence >= 0.35 &&
      compactResults[1].match_confidence >= compactResults[0].match_confidence * 0.78
    ) {
      status = 'ambiguous';
    }

    const response = {
      status,
      results: compactResults,
      tried_filters: triedFilters,
      tokens_returned: tokensReturned,
      cached: false,
    };

    if (cacheTtlMs > 0) {
      cache.set(cacheKey, { storedAt: Date.now(), response });
    }

    const latencyMs = Date.now() - startMs;
    storage.logSearch(uid, {
      query,
      stages,
      latency_ms: latencyMs,
      result_count: compactResults.length,
      tokens_returned: tokensReturned,
      status,
    });

    return response;
  };

  // Stage 4: Optional semantic vector search + RRF
  const semanticEnabled = Boolean(
    config && config.features && config.features.semanticSearch && typeof opts.embedFn === 'function'
  );

  if (!semanticEnabled || !query) {
    return finalizePipeline(false);
  }

  stages.push('stage4_semantic_rrf');

  const applySemantic = (queryVec) => {
    if (!Array.isArray(queryVec) || queryVec.length === 0) {
      return finalizePipeline(false);
    }

    // Build semantic pool from current candidates + any already-embedded active records
    const existingEmbeddings = storage.getEmbeddings(uid, candidateIds);
    const poolIds = new Set(candidateMap.keys());
    for (const rid of existingEmbeddings.keys()) {
      if (!supersededIds.has(rid)) poolIds.add(rid);
    }

    // Compute & cache missing embeddings for lexical candidates
    const missingPromises = [];
    for (const rid of candidateMap.keys()) {
      if (existingEmbeddings.has(rid)) continue;
      const rec = candidateMap.get(rid).record;
      const embRes = opts.embedFn(`${rec.title}. ${rec.summary}`);
      if (isThenable(embRes)) {
        missingPromises.push(
          embRes.then((vec) => {
            if (Array.isArray(vec) && vec.length > 0) {
              storage.saveEmbedding(uid, rid, vec);
              existingEmbeddings.set(rid, vec);
            }
          })
        );
      } else if (Array.isArray(embRes) && embRes.length > 0) {
        storage.saveEmbedding(uid, rid, embRes);
        existingEmbeddings.set(rid, embRes);
      }
    }

    const rankAndFinish = () => {
      const semRanked = [];
      for (const rid of poolIds) {
        const vec = existingEmbeddings.get(rid);
        if (!vec) continue;
        const sim = cosineSimilarity(queryVec, vec);
        if (sim > 0.1) {
          semRanked.push({ record_id: rid, sim });
        }
      }
      semRanked.sort((a, b) => b.sim - a.sim);

      const topSem = semRanked.slice(0, ftsCandidatesLimit);
      for (let i = 0; i < topSem.length; i++) {
        const item = topSem[i];
        let entry = candidateMap.get(item.record_id);
        if (!entry) {
          const rec = storage.getRecord(uid, item.record_id);
          if (!rec) continue;
          entry = { record: rec, bm25: 0, lexRank: null, semScore: item.sim, semRank: i + 1 };
          candidateMap.set(item.record_id, entry);
        } else {
          entry.semScore = item.sim;
          entry.semRank = i + 1;
        }
      }

      return finalizePipeline(true);
    };

    if (missingPromises.length > 0) {
      return Promise.all(missingPromises).then(rankAndFinish);
    }
    return rankAndFinish();
  };

  const qVecOrPromise = opts.embedFn(query);
  if (isThenable(qVecOrPromise)) {
    return qVecOrPromise.then(applySemantic);
  }
  return applySemantic(qVecOrPromise);
}

module.exports = {
  shouldSearchRecords,
  parseSearchQuery,
  searchRecords,
  invalidateSearchCache,
};
