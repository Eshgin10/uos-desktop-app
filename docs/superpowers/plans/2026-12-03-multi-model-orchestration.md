# Multi-Model Orchestration & Dynamic Visual Interface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an invisible 4-model orchestration pipeline (`bolt-e4b` layout decider, `rerank-8b` search reranker, `lightning-30b-a3b` fast interface crafter, `mistral-large-4-1t-a52b` deep crafter/fallback) with numbers-first dynamic visual interfaces.

**Architecture:** `device-service/src/service.mjs` routes allowlisted NVIDIA/Mistral models to their dedicated Cloudflare secrets and runs `nemotron-3.5-rerank-8b` server-side inside `/api/desktop/search`. `utopia/src/app/research.mjs` implements a two-agent flow (Layout Decider → optional Exa+rerank → forced `present_interface` Interface Crafter with automatic deep fallback), while `presentation.js`, `renderer.js`, and `style.css` render numbers-first KPI strips and coerced chart values.

**Tech Stack:** Node.js 22/24 ESM/CJS, Cloudflare Workers + D1, Electron 45 renderer, Node built-in `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-03-multi-model-orchestration-design.md`

## Global Constraints

- Zero user-facing model pickers, mode switches, or provider names in UI copy.
- Never hardcode or log API keys, secrets, or device tokens.
- Preserve existing consent validation, token hashing, origin checks, request size caps, and D1 daily quotas in `device-service/src/service.mjs`.
- Cloudflare secret lookup order:
  - `mistralai/mistral-large-4-1t-a52b`: `env['MISTRAL4LARGE_API_KEY'] || env.NVIDIA_API_KEY`
  - `nvidia/nemotron-3.5-lightning-30b-a3b`: `env['NEMOTRON3.5_LIGHTNING_API_KEY'] || env.NVIDIA_API_KEY`
  - `nvidia/nemotron-3.5-rerank-8b`: `env['NEMOTRON_3.5_RERANK_API_KEY'] || env['NEMOTRON_3.5_RERANKING_API_KEY'] || env.NVIDIA_API_KEY`
  - `nvidia/nemotron-3.5-bolt-e4b` (default): `env.NVIDIA_API_KEY`
- Keep inline prose free of `[1]`, `[3, 7, 8]` citation brackets.

## Review Focus

1. **Unrecognized model IDs:** If a client sends an arbitrary `model` string to `/api/desktop/messages`, `service.mjs` must clamp it to `nvidia/nemotron-3.5-bolt-e4b` rather than forwarding arbitrary models.
2. **Reranker timeout/failure:** If `ai.api.nvidia.com` rerank returns 5xx or throws, `/api/desktop/search` must still return Exa's original results (`reranked: false`) instead of failing the search.
3. **Stringified chart values:** If a crafter emits `"value": "45"` or `"€1,200"` in `chart.series`, `presentation.js` must coerce it to a finite number instead of dropping the chart to `view: null`.
4. **Fast crafter failure escalation:** If `nemotron-3.5-lightning-30b-a3b` returns an invalid/empty `view` or throws a 5xx/parse error, `answerChat` must automatically escalate once to `mistralai/mistral-large-4-1t-a52b`.
5. **Local-only / offline search disabled (`research: false`):** When `research: false`, Agent 1 must never call `exa_search` even if `needsSearch` is suggested; it proceeds directly to crafting from conversation context.

---

### Task 1: Cloudflare Backend Multi-Model Key Routing & Server-Side Reranking

**Files:**
- Modify: `device-service/src/service.mjs`
- Modify: `device-service/tests/service.test.mjs`

**Interfaces:**
- Consumes: `toMistralRequest`, `fromMistralResponse` from `device-service/src/mistral-protocol.mjs`.
- Produces: `handle(request, env, { fetchImpl })` supporting per-model secret routing on `/api/desktop/messages` and `nemotron-3.5-rerank-8b` reranking on `/api/desktop/search` (returning `{ results, reranked }`).

- [ ] **Step 1: Add failing tests in `device-service/tests/service.test.mjs`**
  - Test per-model API key selection (`MISTRAL4LARGE_API_KEY`, `NEMOTRON3.5_LIGHTNING_API_KEY`, fallback to `NVIDIA_API_KEY`, and unrecognized model clamped to `nvidia/nemotron-3.5-bolt-e4b`).
  - Test `/api/desktop/search` calls `https://ai.api.nvidia.com/v1/retrieval/nvidia/nemotron-3.5-rerank-8b/reranking` with `NEMOTRON_3.5_RERANK_API_KEY`, reorders Exa results by logit descending, caps at 6, and falls back to Exa ordering when rerank fails.
- [ ] **Step 2: Run `node --test tests/service.test.mjs` in `device-service/` to confirm new tests fail.**
- [ ] **Step 3: Implement model allowlist/key resolver and `rerankResults()` inside `device-service/src/service.mjs`.**
- [ ] **Step 4: Run `node --test tests/service.test.mjs` and `node build.mjs` in `device-service/` to verify PASS.**

---

### Task 2: Numbers-First Visual Schema, Parser, and KPI Strip UI

**Files:**
- Modify: `utopia/src/app/presentation.js`
- Modify: `utopia/src/app/renderer.js`
- Modify: `utopia/src/app/style.css`
- Create: `utopia/tests/orchestration.test.mjs`

**Interfaces:**
- Produces: `globalThis.UtopiaPresentation.parse(raw)` returning `view.stats` (0–4 `{ value, label, meta }` items) on visual views and coercing numeric strings in `chart.series`.
- Produces: `.kpi-strip` / `.kpi-card` DOM elements rendered at the top of `renderWorkspace()` in `renderer.js`.

- [ ] **Step 1: Add failing unit tests in `utopia/tests/orchestration.test.mjs`** asserting `parse()` coerces numeric strings (`"45"`, `"€1,200"`, `"12.5%"`) in `chart.series` and preserves valid `view.stats` (capped at 4 items).
- [ ] **Step 2: Run `node --test tests/orchestration.test.mjs` in `utopia/` to confirm fail.**
- [ ] **Step 3: Update `presentation.js`, `renderer.js` (`renderWorkspace` KPI strip), and `style.css` (`.kpi-strip`, `.kpi-card`).**
- [ ] **Step 4: Run `node --test tests/orchestration.test.mjs` to verify PASS.**

---

### Task 3: Two-Agent Invisible Orchestrator in `research.mjs`

**Files:**
- Modify: `utopia/src/app/research.mjs`
- Modify: `utopia/tests/orchestration.test.mjs`

**Interfaces:**
- Produces: `ROUTER_MODEL`, `FAST_CRAFTER_MODEL`, `DEEP_CRAFTER_MODEL`, `ROUTE_TOOL`, updated `PRESENT_TOOL` (with `stats` and explicit `series` item properties), and upgraded `answerChat(input, env, { fetchImpl, signal })`.

- [ ] **Step 1: Add failing orchestration unit tests in `utopia/tests/orchestration.test.mjs`** covering:
  - Direct greeting fast-path (`ROUTER_MODEL` only, 1 call, no search).
  - Everyday visual request (`ROUTER_MODEL` → `FAST_CRAFTER_MODEL` via forced `present_interface`).
  - Researched numbers-first request (`ROUTER_MODEL` → Exa search → `FAST_CRAFTER_MODEL` / `DEEP_CRAFTER_MODEL`).
  - Automatic escalation from `FAST_CRAFTER_MODEL` to `DEEP_CRAFTER_MODEL` when fast crafter returns an invalid/empty `view`.
  - `research: false` never calls Exa even if router suggests search.
- [ ] **Step 2: Run `node --test tests/orchestration.test.mjs` to confirm fail.**
- [ ] **Step 3: Implement two-agent `answerChat` in `utopia/src/app/research.mjs`.**
- [ ] **Step 4: Run `node --test tests/orchestration.test.mjs tests/device-access.test.cjs tests/updater.test.cjs` to verify PASS.**

---

### Task 4: Verification & Live End-to-End Check

- [ ] **Step 1:** Run `device-service` tests (`node --test tests/service.test.mjs`) and `node build.mjs`.
- [ ] **Step 2:** Run `utopia` focused tests (`node --test tests/orchestration.test.mjs tests/device-access.test.cjs tests/updater.test.cjs`).
- [ ] **Step 3:** Run live end-to-end verification of `answerChat` against `utopia-device-service-staging` for: greeting, bar chart, comparison table, relationship diagram, and live researched query with numbers.
- [ ] **Step 4:** Report exact test results, live verification results, and Cloudflare Worker deployment status.
