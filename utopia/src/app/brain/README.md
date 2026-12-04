# UOS Brain Module

Local-first, zero-dependency SQLite (`node:sqlite`) three-layer memory engine for UOS agents, engineered for strict token budgets, prompt-cache stability, user isolation, and staged retrieval.

## Architecture

```
                         +-----------------------------+
                         |   build_brain_context()     |  <= 1200 tokens total
                         |  <BRAIN_MEMORY_DATA ...>    |  (prompt-cache stable)
                         +------+---------------+------+
                                |               |
          1. General (<=400t)   v               v  2. Workflows (<=450t, max 3)
        +------------------------+   +-------------------------+
        | Layer A: General Facts |   | Layer B: Active         |
        | (profile, prefs,       |   | Workflows (TTL, dedup,  |
        |  derived age, history) |   | 7d tombstones, janitor) |
        +-----------+------------+   +------------+------------+
                    |                             | complete / abandon
                    |                             v
                    |                +-------------------------+
                    |                | Layer C: Records        |  3. 1-line hint
                    |                | (append-only, ULID,     |  (on-demand only)
                    |                |  PII scrub, supersedes) |
                    |                +------------+------------+
                    |                             |
                    |              Staged Search Pipeline (<= 600t)
                    |   Stage 0 Trigger -> Stage 1 Query/Dates/Synonyms
                    |   -> Stage 2 SQL Filter -> Stage 3 FTS5/BM25 (top 20)
                    |   -> Stage 4 Optional Semantic RRF -> Stage 5 Rerank
                    |   -> Stage 6 Compact Results (top 3, max 5) + 5m Cache
                    v                             v
        +------------------------------------------------------+
        |  SqliteBrainStorage (WAL, strict user_id isolation)  |
        +------------------------------------------------------+
```

## Quick Start

```js
const { createBrain, executeBrainTool } = require('./brain/index.cjs');

const brain = createBrain({ dbPath: './data/brain.sqlite' });
const ctx = brain.buildBrainContext('user_1', 'Find flights to New York');
const res = executeBrainTool(brain, 'assistant', 'user_1', 'search_records', {
  query: 'remember my trip to London?',
});
```

## Agent Tools (15)

| Layer | Tool | When to Use | When NOT to Use |
|---|---|---|---|
| **Context** | `build_brain_context` | Once per turn to inject General + Workflows + Records hint. | Repeatedly in the same turn. |
| **Layer A** | `get_general_memory` | Read profile outside `build_brain_context`. | Looking up past events. |
| **Layer A** | `set_fact` | Store durable identity/preferences (`birth_date`, `timezone`). | Transient tasks, raw `age`, or health/religion/politics without `explicit: true`. |
| **Layer A** | `delete_fact` *(restricted)* | User asks to delete a profile fact (`admin`/`coordinator`/`memory_manager`). | Routine updates (use `set_fact`). |
| **Layer A** | `list_fact_history` | Audit fact changes or resolve conflicts. | Searching past events. |
| **Layer B** | `create_workflow` | Start multi-step task (`travel_booking`, `shopping`, `appointment`, `generic`); auto-dedups. | Completed events or permanent traits. |
| **Layer B** | `get_active_workflows` | Fetch compact summaries (<=3, <=450t) relevant to current message. | Already injected in context. |
| **Layer B** | `get_workflow` | Load full state of one specific workflow and extend TTL. | Speculative bulk reads. |
| **Layer B** | `update_workflow` | Overwrite state, sync summary, or set `waiting_on_user` (1 ask/7d). | Closing or cancelling. |
| **Layer B** | `complete_workflow` | Finish task -> write Layer C Record, delete temp state, keep 7d tombstone. | Task still in progress. |
| **Layer B** | `abandon_workflow` | Cancel task -> delete temp state, 7d tombstone, optional short record. | Task completed normally. |
| **Layer C** | `add_record` | Log permanent event (<=12w title, <=60w summary, PII scrubbed, 24h dedup). | Scratchpad state or profile facts. |
| **Layer C** | `search_records` | Only when user references past events (`shouldSearchRecords`). | Every turn or general chat. |
| **Layer C** | `get_record` | Expand one `record_id` returned by `search_records`. | Without a known `record_id`. |
| **Layer C** | `amend_record` *(restricted)* | Append superseding correction (`supersedes_id`) without mutating history. | Brand-new unrelated events. |

User control helpers on `brain`: `exportUserData(userId)`, `forget(userId, query)`, `deleteAllUserData(userId)`, and `runJanitor()` / `startJanitor()`.

## Tuning `config.cjs`

Pass overrides to `createBrain({ dbPath, config })` or edit `brain/config.cjs`:

- **`ttl`**: Adjust `travel_booking.daysAfterTouch` (21d), `shopping.daysAfterTouch` (7d), `generic.daysAfterTouch` (14d), `maxLifetimeDays` (60d), `tombstoneDays` (7d), `softCloseAskIntervalDays` (7d).
- **`budgets`**: Tune `total` (1200), `general` (400), `workflows` (450), `workflowItem` (150), `searchCap` (600), `maxWorkflows` (3).
- **`search`**: Tune `defaultK` (3), `maxK` (5), `ftsCandidates` (20), `cacheTtlMs` (300000), `bm25.{k1,b}`, `rrfK` (60).
- **`synonyms`**: Add domain synonyms to expand Stage 1 queries automatically.
- **`features.semanticSearch`**: Set `true` and pass `embedFn(text) => number[]` to `createBrain()` to enable Stage 4 vector + RRF fusion.
- **`permissions.agents`**: Control per-agent tool access (`delete_fact` and `amend_record` are restricted to `admin`, `coordinator`, and `memory_manager` by default).
