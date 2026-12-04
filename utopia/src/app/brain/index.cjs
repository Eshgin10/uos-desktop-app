'use strict';

const { DEFAULT_CONFIG, createConfig, isToolAllowed } = require('./config.cjs');
const { BrainStorage } = require('./storage-interface.cjs');
const { SqliteBrainStorage } = require('./sqlite-storage.cjs');
const utils = require('./utils.cjs');

const {
  getGeneralMemory,
  getFact,
  setFact,
  deleteFact,
  listFactHistory,
} = require('./general-memory.cjs');

const {
  calculateWorkflowExpiresAt,
  hasSignificantWorkflowData,
  createWorkflow,
  getActiveWorkflows,
  getWorkflow,
  updateWorkflow,
  completeWorkflow,
  abandonWorkflow,
} = require('./workflow-memory.cjs');

const {
  runJanitor,
  startJanitorSchedule,
  stopJanitorSchedule,
} = require('./janitor.cjs');

const {
  addRecord,
  getRecord,
  amendRecord,
} = require('./records.cjs');

const {
  shouldSearchRecords,
  parseSearchQuery,
  searchRecords,
  invalidateSearchCache,
} = require('./search.cjs');

const {
  RECORDS_HINT,
  wrapUntrustedMemoryData,
  buildBrainContext,
} = require('./context-builder.cjs');

const {
  BRAIN_TOOL_DEFINITIONS,
  executeBrainTool,
} = require('./tools.cjs');

/**
 * Create and initialize a UOS Brain facade.
 *
 * @param {{ dbPath?: string, config?: object, embedFn?: Function, storage?: object }} [options]
 * @returns {object}
 */
function createBrain(options = {}) {
  const mergedConfig = createConfig(options.config);
  const embedFn = typeof options.embedFn === 'function' ? options.embedFn : null;

  const storage = options.storage
    ? options.storage
    : new SqliteBrainStorage(options.dbPath || ':memory:', { config: mergedConfig });

  if (typeof storage.init === 'function') {
    storage.init();
  }

  let janitorHandle = null;

  const addRecordBridge = (st, userId, input, opts = {}) => {
    const rec = addRecord(st, userId, input, { ...opts, config: mergedConfig });
    invalidateSearchCache(st, userId);
    return rec;
  };

  const brain = {
    storage,
    config: mergedConfig,
    tools: BRAIN_TOOL_DEFINITIONS,

    // Lifecycle
    close() {
      if (janitorHandle) {
        stopJanitorSchedule(janitorHandle);
        janitorHandle = null;
      }
      invalidateSearchCache(storage);
      if (typeof storage.close === 'function') {
        storage.close();
      }
    },

    // Layer A: General Memory
    getGeneralMemory(userId, opts = {}) {
      return getGeneralMemory(storage, userId, { ...opts, config: mergedConfig });
    },
    getFact(userId, params, opts = {}) {
      const arg = typeof params === 'string' ? { key: params } : params;
      return getFact(storage, userId, arg, opts);
    },
    setFact(userId, params, opts = {}) {
      return setFact(storage, userId, params, { ...opts, config: mergedConfig });
    },
    deleteFact(userId, params) {
      const arg = typeof params === 'string' ? { key: params } : params;
      return deleteFact(storage, userId, arg);
    },
    listFactHistory(userId, params = {}) {
      return listFactHistory(storage, userId, params);
    },

    // Layer B: Temporary Workflow Memory
    createWorkflow(userId, params, opts = {}) {
      return createWorkflow(storage, userId, params, { ...opts, config: mergedConfig });
    },
    getActiveWorkflows(userId, opts = {}) {
      return getActiveWorkflows(storage, userId, { ...opts, config: mergedConfig });
    },
    getWorkflow(userId, params, opts = {}) {
      const arg = typeof params === 'string' ? { workflow_id: params } : params;
      return getWorkflow(storage, userId, arg, { ...opts, config: mergedConfig });
    },
    updateWorkflow(userId, params, opts = {}) {
      return updateWorkflow(storage, userId, params, { ...opts, config: mergedConfig });
    },
    completeWorkflow(userId, params, opts = {}) {
      const res = completeWorkflow(
        storage,
        userId,
        { ...params, addRecordFn: (params && params.addRecordFn) || addRecordBridge },
        { ...opts, config: mergedConfig }
      );
      invalidateSearchCache(storage, userId);
      return res;
    },
    abandonWorkflow(userId, params, opts = {}) {
      const res = abandonWorkflow(
        storage,
        userId,
        { ...params, addRecordFn: (params && params.addRecordFn) || addRecordBridge },
        { ...opts, config: mergedConfig }
      );
      invalidateSearchCache(storage, userId);
      return res;
    },

    // Layer C: Permanent Records & Staged Search
    addRecord(userId, input, opts = {}) {
      return addRecordBridge(storage, userId, input, opts);
    },
    getRecord(userId, params) {
      return getRecord(storage, userId, params);
    },
    amendRecord(userId, params, opts = {}) {
      const res = amendRecord(storage, userId, params, { ...opts, config: mergedConfig });
      invalidateSearchCache(storage, userId);
      return res;
    },
    shouldSearchRecords(message) {
      return shouldSearchRecords(message);
    },
    parseSearchQuery(query, opts = {}) {
      return parseSearchQuery(query, { ...opts, config: mergedConfig });
    },
    searchRecords(userId, params = {}, opts = {}) {
      return searchRecords(storage, userId, params, {
        ...opts,
        embedFn: opts.embedFn || embedFn,
        config: mergedConfig,
      });
    },

    // Context Builder
    buildBrainContext(userId, userMessage = '', opts = {}) {
      return buildBrainContext(storage, userId, userMessage, { ...opts, config: mergedConfig });
    },

    // Agent Tool Dispatcher
    executeTool(agentName, userId, toolName, args = {}, opts = {}) {
      return executeBrainTool(brain, agentName, userId, toolName, args, opts);
    },

    // Background Janitor
    runJanitor(opts = {}) {
      const res = runJanitor(storage, {
        ...opts,
        addRecordFn: opts.addRecordFn || addRecordBridge,
        config: mergedConfig,
      });
      invalidateSearchCache(storage);
      return res;
    },
    startJanitor(opts = {}) {
      if (janitorHandle) {
        stopJanitorSchedule(janitorHandle);
      }
      janitorHandle = startJanitorSchedule(storage, {
        ...opts,
        addRecordFn: opts.addRecordFn || addRecordBridge,
        config: mergedConfig,
      });
      return janitorHandle;
    },
    stopJanitor(handle = null) {
      const target = handle || janitorHandle;
      if (!target) return { stopped: false };
      const res = stopJanitorSchedule(target);
      if (target === janitorHandle) janitorHandle = null;
      return res;
    },

    // User Control & Privacy
    exportUserData(userId) {
      return storage.exportUserData(userId);
    },
    deleteAllUserData(userId) {
      invalidateSearchCache(storage, userId);
      return storage.deleteAllUserData(userId);
    },
    forget(userId, query) {
      invalidateSearchCache(storage, userId);
      return storage.forgetMatching(userId, query);
    },
  };

  return brain;
}

module.exports = {
  createBrain,
  DEFAULT_CONFIG,
  createConfig,
  isToolAllowed,
  BrainStorage,
  SqliteBrainStorage,
  utils,
  BRAIN_TOOL_DEFINITIONS,
  executeBrainTool,
  RECORDS_HINT,
  wrapUntrustedMemoryData,
  buildBrainContext,
  shouldSearchRecords,
  parseSearchQuery,
  searchRecords,
  invalidateSearchCache,
  addRecord,
  getRecord,
  amendRecord,
  getGeneralMemory,
  getFact,
  setFact,
  deleteFact,
  listFactHistory,
  calculateWorkflowExpiresAt,
  hasSignificantWorkflowData,
  createWorkflow,
  getActiveWorkflows,
  getWorkflow,
  updateWorkflow,
  completeWorkflow,
  abandonWorkflow,
  runJanitor,
  startJanitorSchedule,
  stopJanitorSchedule,
};
