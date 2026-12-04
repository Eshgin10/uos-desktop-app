# Multi-Model Orchestration & Dynamic Visual Interface Design

**Date:** 2026-12-03  
**Repository:** `Eshgin10/uos-desktop-app` (branch: `fix/enable-exa-search` or new feature branch)  
**Layers touched:** Cloudflare backend (`device-service/src/service.mjs`, `device-service/tests/service.test.mjs`) and Electron desktop app (`utopia/src/app/research.mjs`, `utopia/src/app/presentation.js`, `utopia/src/app/adaptive.js`, `utopia/src/app/renderer.js`, `utopia/src/app/style.css`).

---

## 1. Intent & Why

Utopia (UOS) is an everyday personal AI workspace for ordinary users. Users should never have to choose an AI model, toggle search, or read raw citation brackets or prose walls when structured visuals communicate faster.

Today, all chat turns go to a single small model (`nvidia/nemotron-3.5-bolt-e4b`) using a 2,500-token free-text JSON prompt. That creates two problems:
1. Small models struggle to decide tool calls and emit complex visual schemas at the same time, causing charts, tables, and diagrams to silently fall back to plain text (`view: null`).
2. Search results from Exa are passed raw (up to 10 unranked documents) straight into the model, adding noise and latency.

By orchestrating four specialized models invisibly in the background — separating **triage + layout decision** from **search reranking** and **interface crafting** — Utopia stays fast on everyday requests while producing crisp, numbers-first dynamic visual interfaces and deep synthesis when needed.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **100% invisible orchestration:** Zero model pickers, mode toggles, or provider/model names exposed in the UI.
- **Play each model to its strength:**
  - `nvidia/nemotron-3.5-bolt-e4b` (~0.5s): Triage & Layout Decider agent — decides search vs. no-search, picks the optimal visual layout (numbers-first), chooses `fast` vs. `deep` crafting tier, and answers trivial greetings directly.
  - `nvidia/nemotron-3.5-rerank-8b` (NVIDIA retrieval endpoint): Server-side semantic reranker inside `/api/desktop/search` — ranks Exa results against the user query and keeps the top 5 highest-signal sources before synthesis.
  - `nvidia/nemotron-3.5-lightning-30b-a3b` (~1.5–3.5s): Fast Interface Crafter agent — crafts structured `present_interface` visual payloads (`chart`, `table`, `plan`, `checklist`, `process`, `gallery`, `comparison`, `research`, `trips`, `icons`) for everyday requests.
  - `mistralai/mistral-large-4-1t-a52b` (~6–9s): Deep Interface Crafter agent — handles complex multi-source synthesis, intricate `diagram` / multi-constraint comparisons, and serves as an automatic fallback if `lightning-30b-a3b` fails schema validation or times out.
- **Numbers-first dynamic visuals:** Whenever quantitative data exists (metrics, revenue, prices, counts, percentages, comparisons), lead with visual data (`chart`, `table`, or KPI `stats` strip above cards) so numbers are scannable at a glance.
- **Clean prose:** No inline bracketed citations (`[1]`, `[3, 7, 8]`) in visible prose or voice playback; verified clickable sources stay under **Where this comes from**.
- **Low latency:** Greetings ~0.5s, everyday visual requests ~2–4s, searched visuals ~3–5s, deep synthesis ~8–10s.

### Non-Goals
- No user-facing model selector or debug panel.
- No arbitrary code execution or LLM-generated HTML/JS inside the renderer (all visuals stay safe, declarative JSON schemas rendered by `adaptive.js` / `renderer.js`).
- No changes to device registration, consent flow, D1 schema, or quota protections.

### Anti-Goals
- Never expose or hardcode API keys in client code or Git.
- Never silently drop a valid chart/table/diagram to plain text (`view: null`) because of minor type mismatches (e.g. stringified numbers `"45"` instead of `45`).
- Never slow down simple greetings or follow-ups by routing them through Mistral Large 4 unnecessarily.

---

## 3. Constraints

- **Cloudflare Secrets (production Worker `utopia-device-service-staging`):**
  - `NVIDIA_API_KEY` — default key (`bolt-e4b` and fallback)
  - `NEMOTRON3.5_LIGHTNING_API_KEY` — key for `nvidia/nemotron-3.5-lightning-30b-a3b` (fallback to `NVIDIA_API_KEY`)
  - `MISTRAL4LARGE_API_KEY` — key for `mistralai/mistral-large-4-1t-a52b` (fallback to `NVIDIA_API_KEY`)
  - `NEMOTRON_3.5_RERANK_API_KEY` (also checking `NEMOTRON_3.5_RERANKING_API_KEY` as a safe fallback, then `NVIDIA_API_KEY`) — key for `https://ai.api.nvidia.com/v1/retrieval/nvidia/nemotron-3.5-rerank-8b/reranking`
  - `EXA_API_KEY` — existing Exa web search key
- **Model allowlist & security:** Backend `service.mjs` preserves bounded request sizes, origin checks, token hashing, and daily quotas. Only allowlisted NVIDIA/Mistral model IDs are routed to their respective keys.
- **Graceful degradation:** If the reranker endpoint is temporarily unavailable or slow (>8s), `/api/desktop/search` falls back to Exa's original ordering without failing the user's request. If `lightning-30b-a3b` returns an invalid visual schema, the orchestrator automatically escalates once to `mistralai/mistral-large-4-1t-a52b`.

---

## 4. Approaches Considered

1. **Approach 1 — Parallel-Fast 4-Model Pipeline *(Selected)*:**
   - Stage 1 (`bolt-e4b`) does triage + layout decision in one ~0.5s tool call.
   - Stage 2 (if search needed) runs Exa + `rerank-8b` server-side inside `/api/desktop/search` (saves a round trip).
   - Stage 3 crafts the visual interface via forced `present_interface` tool calling using `lightning-30b-a3b` (fast default) or `mistral-large-4-1t-a52b` (deep / complex / fallback).
   - *Why selected:* Best speed-to-quality ratio, true two-agent layout/craft split, and instant local dev iteration for prompt/UI refinements.
2. **Approach 2 — Mistral-Large-Always Crafter:**
   - Same triage + rerank, but always crafts visuals with `mistral-large-4-1t-a52b`.
   - *Rejected:* Adds ~8–10s latency to every visual turn, working against the speed goal.
3. **Approach 3 — Full Server-Side Orchestrator in Cloudflare:**
   - Move the entire multi-turn orchestration into a new `/api/desktop/orchestrate` Worker route.
   - *Rejected:* Requires redeploying Cloudflare for every prompt/routing tweak, slowing down local Electron dev iteration.

---

## 5. Architecture & Component Design

### 5.1 Cloudflare Backend (`device-service/src/service.mjs`)
1. **Per-model API key selection in `provider('messages', ...)`:**
   - Inspect `body.model` (defaulting to `nvidia/nemotron-3.5-bolt-e4b`):
     - `mistralai/mistral-large-4-1t-a52b` → `env['MISTRAL4LARGE_API_KEY'] || env.NVIDIA_API_KEY`
     - `nvidia/nemotron-3.5-lightning-30b-a3b` → `env['NEMOTRON3.5_LIGHTNING_API_KEY'] || env.NVIDIA_API_KEY`
     - `nvidia/nemotron-3.5-bolt-e4b` (default) → `env.NVIDIA_API_KEY`
   - Any unrecognized model falls back to `nvidia/nemotron-3.5-bolt-e4b` so clients cannot abuse arbitrary model IDs.
2. **Server-side reranking inside `provider('search', ...)`:**
   - After Exa returns `results[]`, if `results.length > 1` and a rerank key (`env['NEMOTRON_3.5_RERANK_API_KEY'] || env['NEMOTRON_3.5_RERANKING_API_KEY'] || env.NVIDIA_API_KEY`) is present:
     - Call `POST https://ai.api.nvidia.com/v1/retrieval/nvidia/nemotron-3.5-rerank-8b/reranking` with an 8s timeout:
       ```json
       {
         "model": "nvidia/nemotron-3.5-rerank-8b",
         "query": { "text": "<body.objective || body.query>" },
         "passages": [{ "text": "<title + highlights slice>" }],
         "truncate": "END"
       }
       ```
     - Reorder `results` by `rankings[].logit` descending and keep top 6 results (attaching `reranked: true` metadata).
     - On any error/timeout, silently keep Exa's top 6 results (`reranked: false`).

### 5.2 Two-Agent Orchestrator (`utopia/src/app/research.mjs`)
Introduce explicit model constants:
- `ROUTER_MODEL = 'nvidia/nemotron-3.5-bolt-e4b'`
- `FAST_CRAFTER_MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b'`
- `DEEP_CRAFTER_MODEL = 'mistralai/mistral-large-4-1t-a52b'`

**Agent 1 — Layout Decider & Triage (`ROUTER_MODEL`, `max_tokens: 512`, forced `route_request` tool):**
- Tool schema `ROUTE_TOOL` (`route_request`):
  - `mode`: `'direct_reply' | 'visual_fast' | 'visual_deep'`
  - `directAnswer`: optional short reply string (only for `direct_reply` greetings / trivial 1-sentence answers)
  - `needsSearch`: boolean (only allowed when `research === true`)
  - `searchQuery`: string (when `needsSearch` is true)
  - `searchObjective`: string (when `needsSearch` is true)
  - `layout`: `'reply' | 'chart' | 'table' | 'trips' | 'diagram' | 'process' | 'comparison' | 'plan' | 'checklist' | 'research' | 'gallery'`
  - `numbersFirst`: boolean — `true` whenever the request involves numbers, metrics, prices, revenue, stats, or comparisons
  - `layoutBrief`: 1-sentence instruction for the Interface Crafter (e.g., *"Lead with key funding/ARR stats and compare metrics in a bar chart"*).
- If `mode === 'direct_reply'` and `!needsSearch` and `directAnswer`: return immediately (~0.5s total!).

**Stage 2 — Search & Rerank (only if `needsSearch && research`):**
- Call `https://api.exa.ai/search` via `fetchImpl` (which hits Cloudflare `/api/desktop/search` with automatic `nemotron-3.5-rerank-8b` reranking).

**Agent 2 — Interface Crafter (`FAST_CRAFTER_MODEL` for `visual_fast`, `DEEP_CRAFTER_MODEL` for `visual_deep`, `max_tokens: 2560`, forced `present_interface` tool):**
- Receives:
  - The user conversation history
  - Reranked search evidence (if searched)
  - The Layout Decider's blueprint (`layout`, `numbersFirst`, `layoutBrief`)
  - Concise, concrete JSON examples for `chart`, `table`, `diagram`, `trips`, `gallery`, and `stats` (numbers-first KPI strip)
- Calls `present_interface` (with strict `series: [{ label: string, value: number }]` and optional `stats: [{ value: string, label: string, meta?: string }]` schema).
- **Automatic reliability fallback:** If `FAST_CRAFTER_MODEL` returns an invalid or empty `view` (or errors), escalate once to `DEEP_CRAFTER_MODEL` (`mistral-large-4-1t-a52b`) with the exact same blueprint + evidence so the user always gets a crisp visual.

### 5.3 Numbers-First Visual Renderer (`presentation.js`, `adaptive.js`, `renderer.js`, `style.css`)
- **`presentation.js`:**
  - Coerce numeric strings in `chart.series` (e.g., `"45"` or `"€45"` → `45`) so valid charts never drop to `view: null`.
  - Support optional `view.stats` array (up to 4 KPI tiles: `{ value, label, meta }`) on any visual layout (`research`, `comparison`, `chart`, `table`, `plan`, `overview`) so key numbers appear **first**, right under the title, before cards or prose!
- **`renderer.js` & `adaptive.js`:**
  - Render `view.stats` as a clean, scannable **KPI metric strip** at the top of the visual surface whenever `stats.length > 0` (putting numbers front-and-center).
  - Keep `cleanInlineCitations()` active so all text stays free of `[1, 3, 7]` noise.
- **`style.css`:**
  - Style `.kpi-strip` and `.kpi-card` in Utopia's existing cream/cobalt/editorial design language (large bold tabular numerals, subtle label below, responsive horizontal grid).

---

## 6. Builder Handoff & Verification

1. Update `device-service/src/service.mjs` + `device-service/tests/service.test.mjs`, run `node --test tests/service.test.mjs` and `node build.mjs`.
2. Deploy updated `device-service` to Cloudflare `utopia-device-service-staging` (preserving `DB` binding and all secrets) and verify `/api/desktop/search` reranking + all 3 chat models live.
3. Implement two-agent orchestration in `utopia/src/app/research.mjs` + numbers-first visual support in `presentation.js`, `renderer.js`, `adaptive.js`, `style.css`.
4. Run focused tests (`device-access.test.cjs`, `updater.test.cjs`, plus new orchestration & visual unit tests) and verify live end-to-end across:
   - Greeting (fast ~0.5s direct reply)
   - Bar chart with numbers (`chart` view rendered)
   - Comparison table (`table` view rendered)
   - Relationship diagram (`diagram` view rendered)
   - Live researched company/topic with metrics (Exa + `rerank-8b` + numbers-first KPI strip + clean prose)
