'use strict';

/**
 * BrainStorage abstract interface / base contract.
 * All storage implementations (e.g. SqliteBrainStorage) must extend or satisfy
 * these methods and enforce `userId` isolation on every user-scoped query.
 */

const REQUIRED_STORAGE_METHODS = [
  // Lifecycle
  'init',
  'close',
  'transaction',
  // Idempotency
  'getIdempotent',
  'saveIdempotent',
  // General Memory (Layer A)
  'getFacts',
  'getFact',
  'upsertFact',
  'deleteFact',
  'addFactHistory',
  'listFactHistory',
  // Workflows (Layer B)
  'createWorkflow',
  'getWorkflow',
  'listWorkflows',
  'updateWorkflow',
  'deleteWorkflow',
  'upsertTombstone',
  'purgeExpiredTombstones',
  // Records & Search (Layer C)
  'insertRecord',
  'getRecord',
  'findRecordsByFilter',
  'searchLexical',
  'getSupersededIds',
  'getAllActiveRecords',
  'saveEmbedding',
  'getEmbeddings',
  'logSearch',
  // User Control
  'exportUserData',
  'deleteAllUserData',
  'forgetMatching',
];

class BrainStorage {
  // Lifecycle
  init() { throw new Error('Not implemented: init'); }
  close() { throw new Error('Not implemented: close'); }
  transaction(_fn) { throw new Error('Not implemented: transaction'); }

  // Idempotency
  getIdempotent(_userId, _key) { throw new Error('Not implemented: getIdempotent'); }
  saveIdempotent(_userId, _key, _result) { throw new Error('Not implemented: saveIdempotent'); }

  // Layer A: General Facts
  getFacts(_userId) { throw new Error('Not implemented: getFacts'); }
  getFact(_userId, _key) { throw new Error('Not implemented: getFact'); }
  upsertFact(_userId, _factRow) { throw new Error('Not implemented: upsertFact'); }
  deleteFact(_userId, _key) { throw new Error('Not implemented: deleteFact'); }
  addFactHistory(_userId, _entry) { throw new Error('Not implemented: addFactHistory'); }
  listFactHistory(_userId, _key, _limit) { throw new Error('Not implemented: listFactHistory'); }

  // Layer B: Workflows & Tombstones
  createWorkflow(_userId, _wf) { throw new Error('Not implemented: createWorkflow'); }
  getWorkflow(_userId, _workflowId) { throw new Error('Not implemented: getWorkflow'); }
  listWorkflows(_userId, _opts) { throw new Error('Not implemented: listWorkflows'); }
  updateWorkflow(_userId, _workflowId, _patch) { throw new Error('Not implemented: updateWorkflow'); }
  deleteWorkflow(_userId, _workflowId) { throw new Error('Not implemented: deleteWorkflow'); }
  upsertTombstone(_userId, _tombstone) { throw new Error('Not implemented: upsertTombstone'); }
  purgeExpiredTombstones(_nowIso) { throw new Error('Not implemented: purgeExpiredTombstones'); }

  // Layer C: Records, Search, Embeddings & Telemetry
  insertRecord(_userId, _rec) { throw new Error('Not implemented: insertRecord'); }
  getRecord(_userId, _recordId) { throw new Error('Not implemented: getRecord'); }
  findRecordsByFilter(_userId, _filters) { throw new Error('Not implemented: findRecordsByFilter'); }
  searchLexical(_userId, _queryTerms, _candidateIds, _limit) { throw new Error('Not implemented: searchLexical'); }
  getSupersededIds(_userId) { throw new Error('Not implemented: getSupersededIds'); }
  getAllActiveRecords(_userId) { throw new Error('Not implemented: getAllActiveRecords'); }
  saveEmbedding(_userId, _recordId, _vector) { throw new Error('Not implemented: saveEmbedding'); }
  getEmbeddings(_userId, _recordIds) { throw new Error('Not implemented: getEmbeddings'); }
  logSearch(_userId, _entry) { throw new Error('Not implemented: logSearch'); }

  // User Control
  exportUserData(_userId) { throw new Error('Not implemented: exportUserData'); }
  deleteAllUserData(_userId) { throw new Error('Not implemented: deleteAllUserData'); }
  forgetMatching(_userId, _term) { throw new Error('Not implemented: forgetMatching'); }
}

module.exports = {
  BrainStorage,
  REQUIRED_STORAGE_METHODS,
};
