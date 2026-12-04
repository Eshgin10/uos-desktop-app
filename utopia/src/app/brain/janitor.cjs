'use strict';

const { DEFAULT_CONFIG } = require('./config.cjs');
const {
  generateUlid,
  estimateTokens,
  truncateToTokens,
  scrubSensitiveData,
} = require('./utils.cjs');
const { hasSignificantWorkflowData } = require('./workflow-memory.cjs');

const MS_PER_DAY = 86400000;

const WORKFLOW_TO_EVENT_TYPE = {
  travel_booking: 'booking',
  shopping: 'purchase',
  appointment: 'appointment',
  generic: 'other',
};

function resolveNowDate(now) {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now;
  if (now !== undefined && now !== null) {
    const parsed = new Date(now);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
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

function writeAbandonedRecord(storage, wf, addRecordFn, nowIso) {
  const recordInput = {
    event_type: WORKFLOW_TO_EVENT_TYPE[wf.type] || 'other',
    title: `Abandoned: ${wf.title}`,
    summary: truncateToTokens(
      `Expired workflow "${wf.title}" without completion. ${wf.summary || ''}`.trim(),
      50
    ),
    occurred_at: nowIso,
    entities: extractWorkflowEntities(wf),
    tags: ['abandoned', 'expired', wf.type],
    metadata: {
      closure_reason: 'ttl_expired',
      abandoned: true,
    },
    importance: 0.2,
    source: 'janitor_expiry',
    workflow_id: wf.workflow_id,
  };

  if (typeof addRecordFn === 'function') {
    const res = addRecordFn(storage, wf.user_id, recordInput, { now: nowIso });
    if (res && typeof res === 'object') {
      if (res.data && res.data.record) return res.data.record;
      if (res.record) return res.record;
      if (res.record_id) return res;
    }
    return res;
  }

  return storage.insertRecord(wf.user_id, {
    ...recordInput,
    record_id: generateUlid(Date.parse(nowIso) || Date.now()),
    title: scrubSensitiveData(recordInput.title).slice(0, 140),
    summary: scrubSensitiveData(recordInput.summary),
    recorded_at: nowIso,
  });
}

/**
 * Background janitor & compaction job:
 * 1. Processes expired workflows across all users: writes at most 1 short `abandoned`
 *    Layer C record ONLY if the workflow had significant data (e.g. options/search results),
 *    deletes temporary state, and stores a 7-day tombstone.
 * 2. Purges tombstones older than 7 days (purge_after <= now).
 * 3. Compacts oversized active workflow summaries to <= config.janitor.maxSummaryTokens (150).
 *
 * @param {object} storage
 * @param {{ now?: string|Date, addRecordFn?: Function, config?: object }} [opts]
 */
function runJanitor(storage, opts = {}) {
  const cfg = (opts && opts.config) || storage.config || DEFAULT_CONFIG;
  const nowDate = resolveNowDate(opts.now);
  const nowIso = nowDate.toISOString();
  const tombstoneDays = (cfg.ttl && cfg.ttl.tombstoneDays) || 7;
  const purgeAfter = new Date(nowDate.getTime() + tombstoneDays * MS_PER_DAY).toISOString();
  const maxSummaryTokens = (cfg.janitor && cfg.janitor.maxSummaryTokens)
    || (cfg.budgets && cfg.budgets.workflowItem)
    || 150;

  let expiredCount = 0;
  let abandonedRecordsWritten = 0;
  let summariesCompacted = 0;

  // 1. Expire overdue workflows
  const expiredWorkflows = typeof storage.listExpiredWorkflows === 'function'
    ? storage.listExpiredWorkflows(nowIso)
    : [];

  for (const wf of expiredWorkflows) {
    storage.transaction(() => {
      let recordId = null;
      if (hasSignificantWorkflowData(wf)) {
        const rec = writeAbandonedRecord(storage, wf, opts.addRecordFn, nowIso);
        recordId = rec && rec.record_id ? rec.record_id : null;
        if (recordId) abandonedRecordsWritten += 1;
      }

      storage.deleteWorkflow(wf.user_id, wf.workflow_id);

      storage.upsertTombstone(wf.user_id, {
        workflow_id: wf.workflow_id,
        type: wf.type,
        title: wf.title,
        closure_reason: 'ttl_expired',
        final_status: 'expired',
        record_id: recordId,
        closed_at: nowIso,
        purge_after: purgeAfter,
      });

      expiredCount += 1;
    });
  }

  // 2. Purge expired tombstones
  const purgeRes = storage.purgeExpiredTombstones(nowIso);
  const tombstonesPurged = purgeRes && typeof purgeRes.purged === 'number' ? purgeRes.purged : 0;

  // 3. Compact oversized active workflow summaries without extending TTL
  const activeWorkflows = typeof storage.listAllActiveWorkflows === 'function'
    ? storage.listAllActiveWorkflows()
    : [];

  for (const wf of activeWorkflows) {
    if (wf.summary && estimateTokens(wf.summary) > maxSummaryTokens) {
      const compacted = truncateToTokens(wf.summary, maxSummaryTokens);
      storage.updateWorkflow(wf.user_id, wf.workflow_id, {
        summary: compacted,
        updated_at: nowIso,
      });
      summariesCompacted += 1;
    }
  }

  return {
    ok: true,
    ran_at: nowIso,
    expired_count: expiredCount,
    abandoned_records_written: abandonedRecordsWritten,
    tombstones_purged: tombstonesPurged,
    summaries_compacted: summariesCompacted,
  };
}

/**
 * Start a recurring janitor schedule (default hourly).
 * Calls `.unref()` on the timer so Node exits cleanly without needing explicit stop.
 *
 * @param {object} storage
 * @param {{ intervalMs?: number, addRecordFn?: Function, config?: object, onRun?: Function, onError?: Function }} [opts]
 */
function startJanitorSchedule(storage, opts = {}) {
  const cfg = (opts && opts.config) || storage.config || DEFAULT_CONFIG;
  const intervalMs = typeof opts.intervalMs === 'number' && opts.intervalMs > 0
    ? opts.intervalMs
    : ((cfg.janitor && cfg.janitor.intervalMs) || 3600000);

  const timer = setInterval(() => {
    try {
      const result = runJanitor(storage, opts);
      if (typeof opts.onRun === 'function') opts.onRun(result);
    } catch (err) {
      if (typeof opts.onError === 'function') opts.onError(err);
    }
  }, intervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  const handle = {
    timer,
    intervalMs,
    stopped: false,
    stop() {
      return stopJanitorSchedule(handle);
    },
  };

  return handle;
}

/**
 * Stop a running janitor schedule handle.
 *
 * @param {object} handle
 */
function stopJanitorSchedule(handle) {
  if (!handle) return { stopped: false };
  if (handle.timer) {
    clearInterval(handle.timer);
    handle.stopped = true;
    return { stopped: true };
  }
  clearInterval(handle);
  return { stopped: true };
}

module.exports = {
  runJanitor,
  startJanitorSchedule,
  stopJanitorSchedule,
};
