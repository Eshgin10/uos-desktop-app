-- UOS Brain SQLite Schema (Migration v1)
-- Every data table includes `user_id TEXT NOT NULL` with dedicated indexes
-- for strict multi-user isolation and fast filtered lookups at scale.

-- ============================================================================
-- Layer A: General Memory (Durable User Facts + Change History)
-- ============================================================================

CREATE TABLE IF NOT EXISTS general_facts (
  user_id     TEXT NOT NULL,
  key         TEXT NOT NULL,
  value       TEXT NOT NULL,
  confidence  REAL NOT NULL DEFAULT 1.0,
  source      TEXT NOT NULL DEFAULT 'user',
  explicit    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE INDEX IF NOT EXISTS idx_general_facts_user_updated
  ON general_facts (user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS general_fact_history (
  history_id  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  key         TEXT NOT NULL,
  old_value   TEXT,
  new_value   TEXT NOT NULL,
  source      TEXT,
  changed_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_general_fact_history_user_key
  ON general_fact_history (user_id, key, changed_at DESC);

-- ============================================================================
-- Layer B: Temporary Workflow Memory + Tombstones
-- ============================================================================

CREATE TABLE IF NOT EXISTS workflows (
  workflow_id     TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  type            TEXT NOT NULL,
  title           TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'active',
  state_json      TEXT NOT NULL DEFAULT '{}',
  summary         TEXT NOT NULL DEFAULT '',
  ttl_policy      TEXT NOT NULL DEFAULT 'generic',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  last_touched_at TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  last_asked_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_workflows_user_status_type
  ON workflows (user_id, status, type);

CREATE INDEX IF NOT EXISTS idx_workflows_user_expires
  ON workflows (user_id, expires_at);

CREATE INDEX IF NOT EXISTS idx_workflows_expires_status
  ON workflows (status, expires_at);

CREATE TABLE IF NOT EXISTS workflow_tombstones (
  workflow_id     TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  type            TEXT NOT NULL,
  title           TEXT NOT NULL,
  closure_reason  TEXT,
  final_status    TEXT NOT NULL,
  record_id       TEXT,
  closed_at       TEXT NOT NULL,
  purge_after     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workflow_tombstones_user
  ON workflow_tombstones (user_id, closed_at DESC);

CREATE INDEX IF NOT EXISTS idx_workflow_tombstones_purge
  ON workflow_tombstones (purge_after);

-- ============================================================================
-- Layer C: Append-Only Records, Entities, Embeddings & Lexical Search Index
-- ============================================================================

CREATE TABLE IF NOT EXISTS records (
  record_id     TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  event_type    TEXT NOT NULL,
  title         TEXT NOT NULL,
  summary       TEXT NOT NULL,
  occurred_at   TEXT NOT NULL,
  recorded_at   TEXT NOT NULL,
  entities_json TEXT NOT NULL DEFAULT '[]',
  tags_json     TEXT NOT NULL DEFAULT '[]',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  importance    REAL NOT NULL DEFAULT 0.5,
  source        TEXT NOT NULL DEFAULT 'agent',
  supersedes_id TEXT,
  workflow_id   TEXT,
  doc_len       INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_records_user_type_occurred
  ON records (user_id, event_type, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_records_user_occurred
  ON records (user_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_records_user_supersedes
  ON records (user_id, supersedes_id);

CREATE TABLE IF NOT EXISTS record_entities (
  user_id     TEXT NOT NULL,
  record_id   TEXT NOT NULL,
  entity      TEXT NOT NULL,
  entity_raw  TEXT NOT NULL,
  PRIMARY KEY (user_id, record_id, entity),
  FOREIGN KEY (record_id) REFERENCES records (record_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_record_entities_user_entity
  ON record_entities (user_id, entity, record_id);

CREATE TABLE IF NOT EXISTS record_embeddings (
  user_id     TEXT NOT NULL,
  record_id   TEXT NOT NULL,
  vector_json TEXT NOT NULL,
  dimensions  INTEGER NOT NULL DEFAULT 0,
  model       TEXT,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (user_id, record_id),
  FOREIGN KEY (record_id) REFERENCES records (record_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_record_embeddings_user
  ON record_embeddings (user_id);

-- SQLite-backed inverted index for exact Okapi BM25 scoring when FTS5 is unavailable.
-- Primary key (user_id, term, record_id) guarantees O(log N) range scans per query term.
CREATE TABLE IF NOT EXISTS record_fts_terms (
  user_id     TEXT NOT NULL,
  term        TEXT NOT NULL,
  record_id   TEXT NOT NULL,
  tf          INTEGER NOT NULL,
  doc_len     INTEGER NOT NULL,
  PRIMARY KEY (user_id, term, record_id),
  FOREIGN KEY (record_id) REFERENCES records (record_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_record_fts_terms_user_record
  ON record_fts_terms (user_id, record_id);

-- O(1) corpus stats per user for BM25 N and avgdl calculation at scale.
CREATE TABLE IF NOT EXISTS user_fts_stats (
  user_id     TEXT PRIMARY KEY,
  doc_count   INTEGER NOT NULL DEFAULT 0,
  total_terms INTEGER NOT NULL DEFAULT 0
);

-- Guarded FTS5 Virtual Table DDL:
-- Node 22.14's built-in node:sqlite does not compile FTS5; SqliteBrainStorage
-- probes FTS5 at runtime and executes the DDL below when FTS5 is available.
-- @fts5-begin
-- CREATE VIRTUAL TABLE IF NOT EXISTS records_fts USING fts5(
--   record_id UNINDEXED,
--   user_id UNINDEXED,
--   title,
--   summary,
--   tags,
--   entities,
--   tokenize='unicode61'
-- );
-- @fts5-end

-- ============================================================================
-- Operational Tables: Idempotency & Search Telemetry
-- ============================================================================

CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id         TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  result_json     TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  PRIMARY KEY (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_idempotency_keys_user_created
  ON idempotency_keys (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS search_logs (
  log_id          TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  query_text      TEXT NOT NULL,
  stages_json     TEXT NOT NULL DEFAULT '[]',
  latency_ms      REAL NOT NULL DEFAULT 0,
  result_count    INTEGER NOT NULL DEFAULT 0,
  tokens_returned INTEGER NOT NULL DEFAULT 0,
  status          TEXT,
  created_at      TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_search_logs_user_created
  ON search_logs (user_id, created_at DESC);
