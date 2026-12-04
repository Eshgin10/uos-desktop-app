'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { BrainStorage } = require('./storage-interface.cjs');
const { DEFAULT_CONFIG } = require('./config.cjs');
const { generateUlid, tokenizeText } = require('./utils.cjs');

const SCHEMA_PATH = path.join(__dirname, 'schema.sql');
const FTS5_CREATE_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS records_fts USING fts5(
  record_id UNINDEXED,
  user_id UNINDEXED,
  title,
  summary,
  tags,
  entities,
  tokenize='unicode61'
);
`;

class SqliteBrainStorage extends BrainStorage {
  /**
   * @param {string} [dbPath=':memory:']
   * @param {{ config?: object }} [options]
   */
  constructor(dbPath = ':memory:', options = {}) {
    super();
    this.dbPath = dbPath || ':memory:';
    this.config = options.config || DEFAULT_CONFIG;
    this.db = null;
    this.hasFts5 = false;
    this._txDepth = 0;
    this._stmts = {};
  }

  // ==========================================================================
  // Internal Helpers
  // ==========================================================================

  _ensureDb() {
    if (!this.db) {
      throw new Error('SqliteBrainStorage is not initialized. Call init() first.');
    }
    return this.db;
  }

  _requireUserId(userId) {
    if (typeof userId !== 'string' || !userId.trim()) {
      throw new Error('userId is required and must be a non-empty string');
    }
    return userId.trim();
  }

  _stmt(key, sql) {
    if (!this._stmts[key]) {
      this._stmts[key] = this._ensureDb().prepare(sql);
    }
    return this._stmts[key];
  }

  _safeJsonParse(str, fallback) {
    if (str === null || str === undefined) return fallback;
    try {
      return JSON.parse(str);
    } catch {
      return fallback;
    }
  }

  _rowToFact(row) {
    if (!row) return null;
    return {
      user_id: row.user_id,
      key: row.key,
      value: row.value,
      confidence: row.confidence,
      source: row.source,
      explicit: Boolean(row.explicit),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  _rowToWorkflow(row) {
    if (!row) return null;
    return {
      workflow_id: row.workflow_id,
      user_id: row.user_id,
      type: row.type,
      title: row.title,
      status: row.status,
      state: this._safeJsonParse(row.state_json, {}),
      summary: row.summary,
      ttl_policy: row.ttl_policy,
      created_at: row.created_at,
      updated_at: row.updated_at,
      last_touched_at: row.last_touched_at,
      expires_at: row.expires_at,
      last_asked_at: row.last_asked_at || null,
    };
  }

  _rowToRecord(row) {
    if (!row) return null;
    return {
      record_id: row.record_id,
      user_id: row.user_id,
      event_type: row.event_type,
      title: row.title,
      summary: row.summary,
      occurred_at: row.occurred_at,
      recorded_at: row.recorded_at,
      entities: this._safeJsonParse(row.entities_json, []),
      tags: this._safeJsonParse(row.tags_json, []),
      metadata: this._safeJsonParse(row.metadata_json, {}),
      importance: row.importance,
      source: row.source,
      supersedes_id: row.supersedes_id || null,
      workflow_id: row.workflow_id || null,
    };
  }

  // ==========================================================================
  // Lifecycle
  // ==========================================================================

  init() {
    if (this.db) return this;

    if (this.dbPath !== ':memory:') {
      const dir = path.dirname(this.dbPath);
      if (dir) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }

    this.db = new DatabaseSync(this.dbPath);
    if (this.dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');

    const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
    this.db.exec(schemaSql);

    // Probe FTS5 availability at runtime; seamlessly fall back to record_fts_terms BM25
    try {
      this.db.exec(FTS5_CREATE_SQL);
      this.hasFts5 = true;
    } catch {
      this.hasFts5 = false;
    }

    return this;
  }

  close() {
    if (this.db) {
      this.db.close();
      this.db = null;
      this._stmts = {};
      this._txDepth = 0;
    }
  }

  transaction(fn) {
    const db = this._ensureDb();
    const isOuter = this._txDepth === 0;
    const spName = isOuter ? null : `sp_${this._txDepth}`;
    this._txDepth += 1;

    try {
      if (isOuter) {
        db.exec('BEGIN IMMEDIATE');
      } else {
        db.exec(`SAVEPOINT ${spName}`);
      }
      const result = fn();
      if (isOuter) {
        db.exec('COMMIT');
      } else {
        db.exec(`RELEASE SAVEPOINT ${spName}`);
      }
      return result;
    } catch (err) {
      try {
        if (isOuter) {
          db.exec('ROLLBACK');
        } else {
          db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
          db.exec(`RELEASE SAVEPOINT ${spName}`);
        }
      } catch {
        // Ignore rollback errors
      }
      throw err;
    } finally {
      this._txDepth -= 1;
    }
  }

  // ==========================================================================
  // Idempotency
  // ==========================================================================

  getIdempotent(userId, key) {
    const uid = this._requireUserId(userId);
    if (!key) return null;
    const row = this._stmt(
      'getIdempotent',
      'SELECT result_json FROM idempotency_keys WHERE user_id = ? AND idempotency_key = ?'
    ).get(uid, String(key));
    return row ? this._safeJsonParse(row.result_json, null) : null;
  }

  saveIdempotent(userId, key, result) {
    const uid = this._requireUserId(userId);
    if (!key) return result;
    const nowIso = new Date().toISOString();
    this._stmt(
      'saveIdempotent',
      `INSERT INTO idempotency_keys (user_id, idempotency_key, result_json, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, idempotency_key) DO UPDATE SET
         result_json = excluded.result_json,
         created_at = excluded.created_at`
    ).run(uid, String(key), JSON.stringify(result), nowIso);
    return result;
  }

  // ==========================================================================
  // Layer A: General Memory
  // ==========================================================================

  getFacts(userId) {
    const uid = this._requireUserId(userId);
    const rows = this._stmt(
      'getFacts',
      'SELECT * FROM general_facts WHERE user_id = ? ORDER BY key ASC'
    ).all(uid);
    return rows.map((r) => this._rowToFact(r));
  }

  getFact(userId, key) {
    const uid = this._requireUserId(userId);
    const row = this._stmt(
      'getFact',
      'SELECT * FROM general_facts WHERE user_id = ? AND key = ?'
    ).get(uid, String(key));
    return this._rowToFact(row);
  }

  upsertFact(userId, factRow) {
    const uid = this._requireUserId(userId);
    const nowIso = new Date().toISOString();
    const key = String(factRow.key);
    const value = String(factRow.value);
    const confidence = typeof factRow.confidence === 'number' ? factRow.confidence : 1.0;
    const source = factRow.source ? String(factRow.source) : 'user';
    const explicit = factRow.explicit ? 1 : 0;
    const createdAt = factRow.created_at || nowIso;
    const updatedAt = factRow.updated_at || nowIso;

    this._stmt(
      'upsertFact',
      `INSERT INTO general_facts (user_id, key, value, confidence, source, explicit, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, key) DO UPDATE SET
         value = excluded.value,
         confidence = excluded.confidence,
         source = excluded.source,
         explicit = excluded.explicit,
         updated_at = excluded.updated_at`
    ).run(uid, key, value, confidence, source, explicit, createdAt, updatedAt);

    return this.getFact(uid, key);
  }

  deleteFact(userId, key) {
    const uid = this._requireUserId(userId);
    const info = this._stmt(
      'deleteFact',
      'DELETE FROM general_facts WHERE user_id = ? AND key = ?'
    ).run(uid, String(key));
    return { deleted: info.changes > 0 };
  }

  addFactHistory(userId, entry) {
    const uid = this._requireUserId(userId);
    const historyId = entry.history_id || generateUlid();
    const key = String(entry.key);
    const oldValue = entry.old_value !== undefined && entry.old_value !== null ? String(entry.old_value) : null;
    const newValue = String(entry.new_value);
    const source = entry.source ? String(entry.source) : null;
    const changedAt = entry.changed_at || new Date().toISOString();

    this._stmt(
      'addFactHistory',
      `INSERT INTO general_fact_history (history_id, user_id, key, old_value, new_value, source, changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(historyId, uid, key, oldValue, newValue, source, changedAt);

    return {
      history_id: historyId,
      user_id: uid,
      key,
      old_value: oldValue,
      new_value: newValue,
      source,
      changed_at: changedAt,
    };
  }

  listFactHistory(userId, key = null, limit = 50) {
    const uid = this._requireUserId(userId);
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 50));
    if (key !== null && key !== undefined && String(key).trim() !== '') {
      return this._stmt(
        'listFactHistoryByKey',
        `SELECT * FROM general_fact_history
         WHERE user_id = ? AND key = ?
         ORDER BY changed_at DESC, history_id DESC
         LIMIT ?`
      ).all(uid, String(key), safeLimit);
    }
    return this._stmt(
      'listFactHistoryAll',
      `SELECT * FROM general_fact_history
       WHERE user_id = ?
       ORDER BY changed_at DESC, history_id DESC
       LIMIT ?`
    ).all(uid, safeLimit);
  }

  // ==========================================================================
  // Layer B: Workflows & Tombstones
  // ==========================================================================

  createWorkflow(userId, wf) {
    const uid = this._requireUserId(userId);
    const nowIso = new Date().toISOString();
    const workflowId = wf.workflow_id || generateUlid();
    const type = String(wf.type || 'generic');
    const title = String(wf.title || '');
    const status = String(wf.status || 'active');
    const stateJson = JSON.stringify(wf.state !== undefined ? wf.state : {});
    const summary = String(wf.summary || '');
    const ttlPolicy = String(wf.ttl_policy || type || 'generic');
    const createdAt = wf.created_at || nowIso;
    const updatedAt = wf.updated_at || nowIso;
    const lastTouchedAt = wf.last_touched_at || nowIso;
    const expiresAt = wf.expires_at || nowIso;
    const lastAskedAt = wf.last_asked_at || null;

    this._stmt(
      'createWorkflow',
      `INSERT INTO workflows (
         workflow_id, user_id, type, title, status, state_json, summary,
         ttl_policy, created_at, updated_at, last_touched_at, expires_at, last_asked_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      workflowId, uid, type, title, status, stateJson, summary,
      ttlPolicy, createdAt, updatedAt, lastTouchedAt, expiresAt, lastAskedAt
    );

    return this.getWorkflow(uid, workflowId);
  }

  getWorkflow(userId, workflowId) {
    const uid = this._requireUserId(userId);
    const row = this._stmt(
      'getWorkflow',
      'SELECT * FROM workflows WHERE user_id = ? AND workflow_id = ?'
    ).get(uid, String(workflowId));
    return this._rowToWorkflow(row);
  }

  listWorkflows(userId, opts = {}) {
    const uid = this._requireUserId(userId);
    const db = this._ensureDb();
    const clauses = ['user_id = ?'];
    const params = [uid];

    if (opts && opts.statuses) {
      const list = Array.isArray(opts.statuses) ? opts.statuses : [opts.statuses];
      if (list.length > 0) {
        clauses.push(`status IN (${list.map(() => '?').join(', ')})`);
        params.push(...list.map(String));
      }
    }
    if (opts && opts.type) {
      clauses.push('type = ?');
      params.push(String(opts.type));
    }

    const sql = `SELECT * FROM workflows WHERE ${clauses.join(' AND ')} ORDER BY last_touched_at DESC, workflow_id DESC`;
    const rows = db.prepare(sql).all(...params);
    return rows.map((r) => this._rowToWorkflow(r));
  }

  updateWorkflow(userId, workflowId, patch = {}) {
    const uid = this._requireUserId(userId);
    const existing = this.getWorkflow(uid, workflowId);
    if (!existing) return null;

    const title = patch.title !== undefined ? String(patch.title) : existing.title;
    const status = patch.status !== undefined ? String(patch.status) : existing.status;
    const state = patch.state !== undefined ? patch.state : existing.state;
    const summary = patch.summary !== undefined ? String(patch.summary) : existing.summary;
    const ttlPolicy = patch.ttl_policy !== undefined ? String(patch.ttl_policy) : existing.ttl_policy;
    const updatedAt = patch.updated_at || new Date().toISOString();
    const lastTouchedAt = patch.last_touched_at !== undefined ? patch.last_touched_at : existing.last_touched_at;
    const expiresAt = patch.expires_at !== undefined ? patch.expires_at : existing.expires_at;
    const lastAskedAt = patch.last_asked_at !== undefined ? patch.last_asked_at : existing.last_asked_at;

    this._stmt(
      'updateWorkflow',
      `UPDATE workflows
       SET title = ?, status = ?, state_json = ?, summary = ?, ttl_policy = ?,
           updated_at = ?, last_touched_at = ?, expires_at = ?, last_asked_at = ?
       WHERE user_id = ? AND workflow_id = ?`
    ).run(
      title, status, JSON.stringify(state), summary, ttlPolicy,
      updatedAt, lastTouchedAt, expiresAt, lastAskedAt,
      uid, String(workflowId)
    );

    return this.getWorkflow(uid, workflowId);
  }

  deleteWorkflow(userId, workflowId) {
    const uid = this._requireUserId(userId);
    const info = this._stmt(
      'deleteWorkflow',
      'DELETE FROM workflows WHERE user_id = ? AND workflow_id = ?'
    ).run(uid, String(workflowId));
    return { deleted: info.changes > 0 };
  }

  upsertTombstone(userId, tombstone) {
    const uid = this._requireUserId(userId);
    const nowIso = new Date().toISOString();
    const workflowId = String(tombstone.workflow_id);
    const type = String(tombstone.type || 'generic');
    const title = String(tombstone.title || '');
    const closureReason = tombstone.closure_reason ? String(tombstone.closure_reason) : null;
    const finalStatus = String(tombstone.final_status || 'completed');
    const recordId = tombstone.record_id ? String(tombstone.record_id) : null;
    const closedAt = tombstone.closed_at || nowIso;
    const purgeAfter = tombstone.purge_after || nowIso;

    this._stmt(
      'upsertTombstone',
      `INSERT INTO workflow_tombstones (
         workflow_id, user_id, type, title, closure_reason, final_status, record_id, closed_at, purge_after
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(workflow_id) DO UPDATE SET
         closure_reason = excluded.closure_reason,
         final_status = excluded.final_status,
         record_id = excluded.record_id,
         closed_at = excluded.closed_at,
         purge_after = excluded.purge_after`
    ).run(workflowId, uid, type, title, closureReason, finalStatus, recordId, closedAt, purgeAfter);

    return {
      workflow_id: workflowId,
      user_id: uid,
      type,
      title,
      closure_reason: closureReason,
      final_status: finalStatus,
      record_id: recordId,
      closed_at: closedAt,
      purge_after: purgeAfter,
    };
  }

  getTombstones(userId) {
    const uid = this._requireUserId(userId);
    return this._stmt(
      'getTombstones',
      'SELECT * FROM workflow_tombstones WHERE user_id = ? ORDER BY closed_at DESC'
    ).all(uid);
  }

  purgeExpiredTombstones(nowIso = new Date().toISOString()) {
    const info = this._stmt(
      'purgeExpiredTombstones',
      'DELETE FROM workflow_tombstones WHERE purge_after <= ?'
    ).run(String(nowIso));
    return { purged: info.changes };
  }

  /**
   * System-level helper for janitor.cjs: lists active/waiting workflows across users
   * whose expires_at <= nowIso.
   * @param {string} nowIso
   * @returns {object[]}
   */
  listExpiredWorkflows(nowIso = new Date().toISOString()) {
    const rows = this._stmt(
      'listExpiredWorkflows',
      `SELECT * FROM workflows
       WHERE status IN ('active', 'waiting_on_user') AND expires_at <= ?
       ORDER BY expires_at ASC`
    ).all(String(nowIso));
    return rows.map((r) => this._rowToWorkflow(r));
  }

  /**
   * System-level helper for janitor.cjs: lists all active/waiting workflows across users
   * (e.g. for summary compaction).
   * @returns {object[]}
   */
  listAllActiveWorkflows() {
    const rows = this._stmt(
      'listAllActiveWorkflows',
      `SELECT * FROM workflows
       WHERE status IN ('active', 'waiting_on_user')
       ORDER BY last_touched_at DESC`
    ).all();
    return rows.map((r) => this._rowToWorkflow(r));
  }

  // ==========================================================================
  // Layer C: Records, Entities, Embeddings & Lexical Search (FTS5 / BM25)
  // ==========================================================================

  insertRecord(userId, rec) {
    const uid = this._requireUserId(userId);
    const nowIso = new Date().toISOString();
    const recordId = rec.record_id || generateUlid();
    const eventType = String(rec.event_type || 'other');
    const title = String(rec.title || '');
    const summary = String(rec.summary || '');
    const occurredAt = String(rec.occurred_at || nowIso);
    const recordedAt = String(rec.recorded_at || nowIso);
    const entities = Array.isArray(rec.entities) ? rec.entities.map((e) => String(e).trim()).filter(Boolean) : [];
    const tags = Array.isArray(rec.tags) ? rec.tags.map((t) => String(t).trim()).filter(Boolean) : [];
    const metadata = rec.metadata && typeof rec.metadata === 'object' ? rec.metadata : {};
    const importance = typeof rec.importance === 'number' ? rec.importance : 0.5;
    const source = String(rec.source || 'agent');
    const supersedesId = rec.supersedes_id ? String(rec.supersedes_id) : null;
    const workflowId = rec.workflow_id ? String(rec.workflow_id) : null;

    // Tokenize title (weighted 2x in term frequency for better relevance), summary, tags, entities
    const titleTokens = tokenizeText(title);
    const bodyTokens = tokenizeText(`${summary} ${tags.join(' ')} ${entities.join(' ')}`);
    const termFreqs = new Map();
    for (const tok of titleTokens) {
      termFreqs.set(tok, (termFreqs.get(tok) || 0) + 2);
    }
    for (const tok of bodyTokens) {
      termFreqs.set(tok, (termFreqs.get(tok) || 0) + 1);
    }
    const docLen = titleTokens.length * 2 + bodyTokens.length;

    return this.transaction(() => {
      this._stmt(
        'insertRecord',
        `INSERT INTO records (
           record_id, user_id, event_type, title, summary, occurred_at, recorded_at,
           entities_json, tags_json, metadata_json, importance, source, supersedes_id, workflow_id, doc_len
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        recordId, uid, eventType, title, summary, occurredAt, recordedAt,
        JSON.stringify(entities), JSON.stringify(tags), JSON.stringify(metadata),
        importance, source, supersedesId, workflowId, docLen
      );

      if (entities.length > 0) {
        const insertEnt = this._stmt(
          'insertRecordEntity',
          `INSERT OR IGNORE INTO record_entities (user_id, record_id, entity, entity_raw)
           VALUES (?, ?, ?, ?)`
        );
        const seen = new Set();
        for (const rawEnt of entities) {
          const norm = rawEnt.toLowerCase();
          if (seen.has(norm)) continue;
          seen.add(norm);
          insertEnt.run(uid, recordId, norm, rawEnt);
        }
      }

      if (this.hasFts5) {
        this._stmt(
          'insertRecordFts5',
          `INSERT INTO records_fts (record_id, user_id, title, summary, tags, entities)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(recordId, uid, title, summary, tags.join(' '), entities.join(' '));
      } else {
        if (termFreqs.size > 0) {
          const insertTerm = this._stmt(
            'insertFtsTerm',
            `INSERT INTO record_fts_terms (user_id, term, record_id, tf, doc_len)
             VALUES (?, ?, ?, ?, ?)`
          );
          for (const [term, tf] of termFreqs.entries()) {
            insertTerm.run(uid, term, recordId, tf, docLen);
          }
        }
        this._stmt(
          'incFtsStats',
          `INSERT INTO user_fts_stats (user_id, doc_count, total_terms)
           VALUES (?, 1, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             doc_count = doc_count + 1,
             total_terms = total_terms + excluded.total_terms`
        ).run(uid, docLen);
      }

      return {
        record_id: recordId,
        user_id: uid,
        event_type: eventType,
        title,
        summary,
        occurred_at: occurredAt,
        recorded_at: recordedAt,
        entities,
        tags,
        metadata,
        importance,
        source,
        supersedes_id: supersedesId,
        workflow_id: workflowId,
      };
    });
  }

  getRecord(userId, recordId) {
    const uid = this._requireUserId(userId);
    const row = this._stmt(
      'getRecord',
      'SELECT * FROM records WHERE user_id = ? AND record_id = ?'
    ).get(uid, String(recordId));
    return this._rowToRecord(row);
  }

  findRecordsByFilter(userId, filters = {}) {
    const uid = this._requireUserId(userId);
    const db = this._ensureDb();
    const clauses = ['r.user_id = ?'];
    const params = [uid];

    if (filters && filters.date_range) {
      const { start, end } = filters.date_range;
      if (start) {
        clauses.push('r.occurred_at >= ?');
        params.push(String(start));
      }
      if (end) {
        const endStr = String(end);
        clauses.push('r.occurred_at <= ?');
        params.push(endStr.length === 10 ? `${endStr}T23:59:59.999Z` : endStr);
      }
    }

    if (filters && filters.event_type) {
      const types = Array.isArray(filters.event_type) ? filters.event_type : [filters.event_type];
      if (types.length > 0) {
        clauses.push(`r.event_type IN (${types.map(() => '?').join(', ')})`);
        params.push(...types.map(String));
      }
    }

    if (filters && Array.isArray(filters.entities) && filters.entities.length > 0) {
      const cleanEnts = filters.entities.map((e) => String(e).trim().toLowerCase()).filter(Boolean);
      if (cleanEnts.length > 0) {
        const entClauses = cleanEnts.map(() => '(re.entity = ? OR re.entity LIKE ?)');
        clauses.push(
          `EXISTS (SELECT 1 FROM record_entities re WHERE re.user_id = r.user_id AND re.record_id = r.record_id AND (${entClauses.join(' OR ')}))`
        );
        for (const e of cleanEnts) {
          params.push(e, `%${e}%`);
        }
      }
    }

    if (filters && filters.excludeSuperseded) {
      clauses.push(
        'r.record_id NOT IN (SELECT supersedes_id FROM records WHERE user_id = ? AND supersedes_id IS NOT NULL)'
      );
      params.push(uid);
    }

    let sql = `SELECT r.* FROM records r WHERE ${clauses.join(' AND ')} ORDER BY r.occurred_at DESC, r.record_id DESC`;
    if (filters && typeof filters.limit === 'number' && filters.limit > 0) {
      sql += ' LIMIT ?';
      params.push(Math.floor(filters.limit));
    }

    const rows = db.prepare(sql).all(...params);
    return rows.map((r) => this._rowToRecord(r));
  }

  /**
   * Lexical BM25 search over a user's records.
   * Uses native FTS5 when compiled in; otherwise uses exact Okapi BM25 over `record_fts_terms`.
   * Both paths return positive `bm25` scores where HIGHER = better match.
   *
   * @param {string} userId
   * @param {string[]|string} queryTerms
   * @param {string[]|Set<string>|null} [candidateIds=null]
   * @param {number} [limit=20]
   * @returns {Array<{ record_id: string, bm25: number }>}
   */
  searchLexical(userId, queryTerms, candidateIds = null, limit = 20) {
    const uid = this._requireUserId(userId);
    const db = this._ensureDb();
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 20));

    let terms;
    if (typeof queryTerms === 'string') {
      terms = tokenizeText(queryTerms);
    } else if (Array.isArray(queryTerms)) {
      terms = [];
      for (const t of queryTerms) {
        for (const tok of tokenizeText(String(t))) {
          terms.push(tok);
        }
      }
    } else {
      return [];
    }

    const uniqueTerms = Array.from(new Set(terms));
    if (uniqueTerms.length === 0) return [];

    let candidateSet = null;
    if (candidateIds !== null && candidateIds !== undefined) {
      candidateSet = candidateIds instanceof Set ? candidateIds : new Set(candidateIds);
      if (candidateSet.size === 0) return [];
    }

    if (this.hasFts5) {
      const ftsQuery = uniqueTerms.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
      const fetchLimit = candidateSet ? Math.max(safeLimit * 5, 200) : safeLimit;
      const rows = db.prepare(
        `SELECT record_id, -bm25(records_fts) AS bm25
         FROM records_fts
         WHERE user_id = ? AND records_fts MATCH ?
         ORDER BY bm25 DESC
         LIMIT ?`
      ).all(uid, ftsQuery, fetchLimit);

      const results = [];
      for (const row of rows) {
        if (candidateSet && !candidateSet.has(row.record_id)) continue;
        results.push({ record_id: row.record_id, bm25: Math.max(0, Number(row.bm25) || 0) });
        if (results.length >= safeLimit) break;
      }
      return results;
    }

    // Exact Okapi BM25 fallback over record_fts_terms
    const stats = this._stmt(
      'getFtsStats',
      'SELECT doc_count, total_terms FROM user_fts_stats WHERE user_id = ?'
    ).get(uid);

    if (!stats || stats.doc_count <= 0) return [];

    const N = stats.doc_count;
    const avgdl = Math.max(1, stats.total_terms / N);
    const k1 = (this.config && this.config.search && this.config.search.bm25 && this.config.search.bm25.k1) || 1.2;
    const b = (this.config && this.config.search && this.config.search.bm25 && this.config.search.bm25.b) || 0.75;

    const placeholders = uniqueTerms.map(() => '?').join(', ');
    const rows = db.prepare(
      `SELECT term, record_id, tf, doc_len
       FROM record_fts_terms
       WHERE user_id = ? AND term IN (${placeholders})`
    ).all(uid, ...uniqueTerms);

    if (rows.length === 0) return [];

    // Group postings by term to compute exact document frequency df(term)
    const postingsByTerm = new Map();
    for (const row of rows) {
      let arr = postingsByTerm.get(row.term);
      if (!arr) {
        arr = [];
        postingsByTerm.set(row.term, arr);
      }
      arr.push(row);
    }

    const scores = new Map();
    for (const postings of postingsByTerm.values()) {
      const df = postings.length;
      const idf = Math.log((N - df + 0.5) / (df + 0.5) + 1);
      for (const p of postings) {
        if (candidateSet && !candidateSet.has(p.record_id)) continue;
        const tf = p.tf;
        const dl = p.doc_len || 1;
        const termScore = idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (dl / avgdl))));
        scores.set(p.record_id, (scores.get(p.record_id) || 0) + termScore);
      }
    }

    const ranked = [];
    for (const [record_id, bm25] of scores.entries()) {
      ranked.push({ record_id, bm25 });
    }
    ranked.sort((a, bScore) => bScore.bm25 - a.bm25 || (a.record_id < bScore.record_id ? 1 : -1));
    return ranked.slice(0, safeLimit);
  }

  /**
   * Returns a Set of record_ids that have been superseded by a newer record for this user.
   * @param {string} userId
   * @returns {Set<string>}
   */
  getSupersededIds(userId) {
    const uid = this._requireUserId(userId);
    const rows = this._stmt(
      'getSupersededIds',
      'SELECT DISTINCT supersedes_id FROM records WHERE user_id = ? AND supersedes_id IS NOT NULL'
    ).all(uid);
    const set = new Set();
    for (const r of rows) {
      if (r.supersedes_id) set.add(r.supersedes_id);
    }
    return set;
  }

  getAllActiveRecords(userId, limit = null) {
    const uid = this._requireUserId(userId);
    const db = this._ensureDb();
    let sql = `SELECT * FROM records
               WHERE user_id = ?
                 AND record_id NOT IN (
                   SELECT supersedes_id FROM records WHERE user_id = ? AND supersedes_id IS NOT NULL
                 )
               ORDER BY occurred_at DESC, record_id DESC`;
    const params = [uid, uid];
    if (typeof limit === 'number' && limit > 0) {
      sql += ' LIMIT ?';
      params.push(Math.floor(limit));
    }
    const rows = db.prepare(sql).all(...params);
    return rows.map((r) => this._rowToRecord(r));
  }

  saveEmbedding(userId, recordId, vector, model = null) {
    const uid = this._requireUserId(userId);
    const arr = Array.from(vector || []);
    const nowIso = new Date().toISOString();
    this._stmt(
      'saveEmbedding',
      `INSERT INTO record_embeddings (user_id, record_id, vector_json, dimensions, model, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, record_id) DO UPDATE SET
         vector_json = excluded.vector_json,
         dimensions = excluded.dimensions,
         model = excluded.model,
         updated_at = excluded.updated_at`
    ).run(uid, String(recordId), JSON.stringify(arr), arr.length, model ? String(model) : null, nowIso);
    return { record_id: String(recordId), dimensions: arr.length };
  }

  /**
   * Returns Map<record_id, number[]> for the requested recordIds (or all for userId if omitted).
   * @param {string} userId
   * @param {string[]|Set<string>|null} [recordIds]
   * @returns {Map<string, number[]>}
   */
  getEmbeddings(userId, recordIds = null) {
    const uid = this._requireUserId(userId);
    const db = this._ensureDb();
    const map = new Map();

    let rows;
    if (recordIds !== null && recordIds !== undefined) {
      const ids = Array.from(recordIds);
      if (ids.length === 0) return map;
      const placeholders = ids.map(() => '?').join(', ');
      rows = db.prepare(
        `SELECT record_id, vector_json FROM record_embeddings
         WHERE user_id = ? AND record_id IN (${placeholders})`
      ).all(uid, ...ids);
    } else {
      rows = this._stmt(
        'getAllEmbeddings',
        'SELECT record_id, vector_json FROM record_embeddings WHERE user_id = ?'
      ).all(uid);
    }

    for (const r of rows) {
      const vec = this._safeJsonParse(r.vector_json, null);
      if (Array.isArray(vec)) {
        map.set(r.record_id, vec);
      }
    }
    return map;
  }

  logSearch(userId, entry) {
    const uid = this._requireUserId(userId);
    const logId = entry.log_id || generateUlid();
    const queryText = String(entry.query || entry.query_text || '');
    const stagesJson = JSON.stringify(entry.stages || []);
    const latencyMs = typeof entry.latency_ms === 'number' ? entry.latency_ms : 0;
    const resultCount = typeof entry.result_count === 'number' ? entry.result_count : 0;
    const tokensReturned = typeof entry.tokens_returned === 'number' ? entry.tokens_returned : 0;
    const status = entry.status ? String(entry.status) : null;
    const createdAt = entry.created_at || new Date().toISOString();

    this._stmt(
      'logSearch',
      `INSERT INTO search_logs (
         log_id, user_id, query_text, stages_json, latency_ms, result_count, tokens_returned, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(logId, uid, queryText, stagesJson, latencyMs, resultCount, tokensReturned, status, createdAt);

    return { log_id: logId, user_id: uid, latency_ms: latencyMs, result_count: resultCount, tokens_returned: tokensReturned };
  }

  // ==========================================================================
  // User Control: Export, Delete All, Forget Matching
  // ==========================================================================

  exportUserData(userId) {
    const uid = this._requireUserId(userId);
    const db = this._ensureDb();
    return {
      user_id: uid,
      exported_at: new Date().toISOString(),
      general_facts: this.getFacts(uid),
      general_fact_history: this.listFactHistory(uid, null, 500),
      workflows: this.listWorkflows(uid),
      workflow_tombstones: this.getTombstones(uid),
      records: db.prepare('SELECT * FROM records WHERE user_id = ? ORDER BY occurred_at DESC, record_id DESC')
        .all(uid)
        .map((r) => this._rowToRecord(r)),
      search_logs: db.prepare('SELECT * FROM search_logs WHERE user_id = ? ORDER BY created_at DESC')
        .all(uid),
    };
  }

  deleteAllUserData(userId) {
    const uid = this._requireUserId(userId);
    const db = this._ensureDb();
    return this.transaction(() => {
      const counts = {
        general_facts: db.prepare('DELETE FROM general_facts WHERE user_id = ?').run(uid).changes,
        general_fact_history: db.prepare('DELETE FROM general_fact_history WHERE user_id = ?').run(uid).changes,
        workflows: db.prepare('DELETE FROM workflows WHERE user_id = ?').run(uid).changes,
        workflow_tombstones: db.prepare('DELETE FROM workflow_tombstones WHERE user_id = ?').run(uid).changes,
        record_entities: db.prepare('DELETE FROM record_entities WHERE user_id = ?').run(uid).changes,
        record_embeddings: db.prepare('DELETE FROM record_embeddings WHERE user_id = ?').run(uid).changes,
        record_fts_terms: db.prepare('DELETE FROM record_fts_terms WHERE user_id = ?').run(uid).changes,
        records: db.prepare('DELETE FROM records WHERE user_id = ?').run(uid).changes,
        user_fts_stats: db.prepare('DELETE FROM user_fts_stats WHERE user_id = ?').run(uid).changes,
        idempotency_keys: db.prepare('DELETE FROM idempotency_keys WHERE user_id = ?').run(uid).changes,
        search_logs: db.prepare('DELETE FROM search_logs WHERE user_id = ?').run(uid).changes,
      };
      if (this.hasFts5) {
        db.prepare('DELETE FROM records_fts WHERE user_id = ?').run(uid);
      }
      return { deleted: true, counts };
    });
  }

  /**
   * Hard-deletes all facts, fact history, workflows, tombstones, records,
   * entities, embeddings, and FTS/BM25 terms matching `term` for `userId`.
   * @param {string} userId
   * @param {string} term
   */
  forgetMatching(userId, term) {
    const uid = this._requireUserId(userId);
    const rawTerm = String(term || '').trim();
    if (!rawTerm) {
      return {
        term: '',
        factsDeleted: 0,
        historyDeleted: 0,
        workflowsDeleted: 0,
        tombstonesDeleted: 0,
        recordsDeleted: 0,
      };
    }

    const db = this._ensureDb();
    const likePattern = `%${rawTerm.toLowerCase()}%`;

    return this.transaction(() => {
      const factsDeleted = db.prepare(
        `DELETE FROM general_facts
         WHERE user_id = ? AND (LOWER(key) LIKE ? OR LOWER(value) LIKE ?)`
      ).run(uid, likePattern, likePattern).changes;

      const historyDeleted = db.prepare(
        `DELETE FROM general_fact_history
         WHERE user_id = ? AND (LOWER(key) LIKE ? OR LOWER(COALESCE(old_value, '')) LIKE ? OR LOWER(new_value) LIKE ?)`
      ).run(uid, likePattern, likePattern, likePattern).changes;

      const workflowsDeleted = db.prepare(
        `DELETE FROM workflows
         WHERE user_id = ? AND (LOWER(title) LIKE ? OR LOWER(summary) LIKE ? OR LOWER(state_json) LIKE ?)`
      ).run(uid, likePattern, likePattern, likePattern).changes;

      const tombstonesDeleted = db.prepare(
        `DELETE FROM workflow_tombstones
         WHERE user_id = ? AND (LOWER(title) LIKE ? OR LOWER(COALESCE(closure_reason, '')) LIKE ?)`
      ).run(uid, likePattern, likePattern).changes;

      // Find all matching record_ids (including via entities or FTS terms)
      const matchedRecords = db.prepare(
        `SELECT record_id, doc_len FROM records
         WHERE user_id = ? AND (
           LOWER(title) LIKE ?
           OR LOWER(summary) LIKE ?
           OR LOWER(entities_json) LIKE ?
           OR LOWER(tags_json) LIKE ?
           OR LOWER(metadata_json) LIKE ?
           OR record_id IN (SELECT record_id FROM record_entities WHERE user_id = ? AND entity LIKE ?)
           OR record_id IN (SELECT record_id FROM record_fts_terms WHERE user_id = ? AND term LIKE ?)
         )`
      ).all(
        uid,
        likePattern, likePattern, likePattern, likePattern, likePattern,
        uid, likePattern,
        uid, likePattern
      );

      let recordsDeleted = 0;
      if (matchedRecords.length > 0) {
        const ids = matchedRecords.map((r) => r.record_id);
        const totalRemovedTerms = matchedRecords.reduce((acc, r) => acc + (r.doc_len || 0), 0);
        const placeholders = ids.map(() => '?').join(', ');

        db.prepare(`DELETE FROM record_entities WHERE user_id = ? AND record_id IN (${placeholders})`).run(uid, ...ids);
        db.prepare(`DELETE FROM record_embeddings WHERE user_id = ? AND record_id IN (${placeholders})`).run(uid, ...ids);
        db.prepare(`DELETE FROM record_fts_terms WHERE user_id = ? AND record_id IN (${placeholders})`).run(uid, ...ids);
        if (this.hasFts5) {
          db.prepare(`DELETE FROM records_fts WHERE user_id = ? AND record_id IN (${placeholders})`).run(uid, ...ids);
        }
        recordsDeleted = db.prepare(`DELETE FROM records WHERE user_id = ? AND record_id IN (${placeholders})`).run(uid, ...ids).changes;

        if (!this.hasFts5) {
          db.prepare(
            `UPDATE user_fts_stats
             SET doc_count = MAX(0, doc_count - ?),
                 total_terms = MAX(0, total_terms - ?)
             WHERE user_id = ?`
          ).run(recordsDeleted, totalRemovedTerms, uid);
        }
      }

      return {
        term: rawTerm,
        factsDeleted,
        historyDeleted,
        workflowsDeleted,
        tombstonesDeleted,
        recordsDeleted,
      };
    });
  }
}

module.exports = {
  SqliteBrainStorage,
};
