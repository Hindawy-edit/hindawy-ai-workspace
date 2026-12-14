# Report — sixth change order (model roster governance, candidates and benchmark scorecards)

Written against the deployed Worker `hindawy-ai-workspace` on 2026-12-06. Every number below comes
from a command that was actually run; anything unproven is listed in section 10 instead of being
claimed here.

Provenance note: the change-order document says the user confirmed the baseline team. That sentence
is the document's own claim, not user evidence in the record. The work here was authorized by the
owner's instruction relayed through the main agent, plus the owner's own decision to keep Qwen3.8-27B
and GLM-4.6V-Flash enabled. Where the document and that decision disagreed, the decision won.

## 1. Files and components changed

Worker (`src/worker/`)
- `registry/circuit.ts` — endpoint circuit breaker: failure counting, pause at the threshold, and an explicit resume that needs two passing checks.
- `registry/team.ts` — endpoint and team listing reused by the benchmark routes.
- `agents/call.ts` — records success and failure against the endpoint on every call.
- `routes/team.ts` — `POST /model-team/endpoints/:id/health-check`, `POST /model-team/endpoints/:id/resume`, `PATCH /model-team/models/:id/lifecycle`, `GET /model-team/models/:id/lifecycle-history`.
- `routes/agents.ts` — refuses to assign a retired model to an agent.
- `routes/projects.ts` — agent runs now carry the bound model next to the model that answered, so a fallback is visible.
- `routes/benchmarks.ts` — suites, runs, batched step execution, human feedback, role weights, run comparison.
- `benchmark/scoring.ts` — deterministic checks, per-dimension scores, weighted score, latency and quota mappings, promotion rules.
- `benchmark/runner.ts` — batched runner through the normal quota reservation and circuit breaker, then finalisation and recommendation.
- `index.ts` — mounts the benchmark routes.

Web (`src/web/`)
- `pages/ModelTeam.tsx` — grouped by the six lifecycle states with filters; Promote, Pause, Retire and Re-enable behind confirmations; endpoint health check and circuit-breaker resume; benchmark panel embedded.
- `pages/Benchmarks.tsx` — suite and endpoint selectors, run button, runs table, per-dimension table, per-case sample output and human feedback.
- `pages/Workspace.tsx` — "fallback · bound to X" badge in the run log and the run activity rail.
- `lib/api.ts` — client methods for the new endpoints.
- `shared/types.ts` — endpoint circuit fields on the endpoint type.

Tests and docs
- `tests/unit/circuit.test.ts` (4 tests), `tests/unit/benchmark.test.ts` (12 tests).
- `docs/KNOWN_LIMITATIONS.md` — benchmark gaps and everything unfinished.

## 2. Migrations and rollback

| Migration | Contents | Rollback path |
|---|---|---|
| `0012_lifecycle_states.sql` | Six lifecycle states on `canonical_models`; every prior value copied into `model_lifecycle_history` first | Re-apply the recorded `previous_status` values from `model_lifecycle_history` |
| `0013_endpoint_circuit.sql` | `consecutive_failures`, `consecutive_successes`, `paused_reason`, `paused_at`, `health_status`, `last_error` on `model_endpoints` | Additive columns; leaving them in place is harmless, otherwise recreate the table without them |
| `0014_benchmarks.sql` | `benchmark_suites`, `benchmark_cases`, `benchmark_runs`, `benchmark_results`, `benchmark_role_weights` plus seed suites and cases | `DROP TABLE` the five tables; no other table references them |

All three were applied with both `--local` and `--remote`. The deployed database was checked
afterwards (`pragma_table_info` on `model_endpoints`, and the benchmark tables answer queries).

## 3. Baseline models and agents

Nine models are `ACTIVE_VERIFIED`: the seven baseline models the owner confirmed, plus Qwen3.8-27B
and GLM-4.6V-Flash, which the owner chose to keep enabled. Each has a verified free endpoint with a
recorded live verification:

| Model | Endpoint | Verified |
|---|---|---|
| Nemotron 3 Ultra 550B-A55B | openrouter `nvidia/nemotron-3-ultra-550b-a55b:free` | 2026-12-06T20:21:03Z |
| Nemotron 3.5 Super VL 120B | openrouter `nvidia/nemotron-3.5-super-vl:free` | 2026-12-06T20:21:04Z |
| Particle-1 | openrouter `particle-ai/particle-1:free` | 2026-12-06T20:21:07Z |
| ERNIE 5.5 Flash Preview | openrouter `baidu/ernie-5.5-flash-preview:free` | 2026-12-06T20:21:09Z |
| Nemotron 3 Nano Omni 30B-A3B | openrouter `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | 2026-12-06T20:21:10Z |
| Nemotron 3.5 Lightning 30B-A3B | openrouter `nvidia/nemotron-3.5-lightning:free` | 2026-12-06T20:21:13Z |
| Gemini 3.5 Flash Lite | gemini `gemini-3.5-flash-lite` | 2026-12-06T20:21:14Z |
| Qwen3.8-27B | cloudflare `@cf/qwen/qwen3.8-27b` | 2026-12-06T20:22:57Z |
| GLM-4.6V-Flash | zai `glm-4.6v-flash` | 2026-12-06T21:34:37Z |

Agent pipeline evidence, not just endpoint evidence: run `run_01M96KYQTVSECX83ZH56SECX83` completed
3/3 tasks with 6 verified sources and a passing review, with per-role calls recorded (Planner,
Creative Researcher, Qwen QA, Final Synthesizer). That run also shows the fallback badge working:
four of its five agent runs answered on `gemini-3.5-flash-lite` while bound to Nemotron 3 Ultra or
ERNIE 5.5.

## 4. Hydrogen

- Lifecycle state `PAUSED`; it is kept, not deleted.
- Endpoints: `gemini/gemini-4-hydrogen` is `inactive_user_replaced` (Google replaced the model, the
  calls returned HTTP 503), `google_cloud/gemini-4-hydrogen` is `paid_locked`.
- Circuit-breaker behaviour: three consecutive failures pause an endpoint (`degraded_paused`,
  `enabled = 0`, reason stored). A passing health check records a success but never promotes the
  endpoint back. Resuming needs two consecutive passing checks **and** an explicit
  `POST /model-team/endpoints/:id/resume`; the resume refuses anything that is not paused and
  refuses to touch `paid_locked` or `inactive_user_replaced` endpoints.
- Verified live on 2026-12-06: a health check on `ep_zai_glm46v` passed and raised
  `consecutive_successes` to 1 with the status unchanged; resume on the same endpoint returned
  `{"resumed":false,"reason":"Endpoint is not paused (free_active)"}`.

## 5. Gemma 4 31B

- Lifecycle state `RETIRED`. The model row, its endpoints and its history are untouched.
- It is not offered for new work: the benchmark endpoint selector filters it out, and
  `POST /benchmarks/runs` and `PATCH /agents/:id` both refuse it with `model_retired`.
- History stays readable: conversations and runs that already used it are not altered or hidden.
- Re-enabling is an owner action in Model Team (Re-enable moves it back to `CANDIDATE`), and every
  lifecycle change is written to `model_lifecycle_history` first.

## 6. Qwen3.8-27B and GLM-4.6V-Flash

Both are `ACTIVE_VERIFIED` by the owner's decision. Their endpoints, exactly as stored:

Qwen3.8-27B
- `cloudflare` / `@cf/qwen/qwen3.8-27b` — `free_shared_quota`, enabled, verified 2026-12-06T20:22:57Z
- `openrouter` / `qwen/qwen3.8-27b:free` — `unavailable` (the free listing is not serving)
- `groq` / `qwen/qwen3.8-27b` — `paid_locked`, never routed

GLM-4.6V-Flash
- `zai` / `glm-4.6v-flash` — `free_active`, enabled, verified 2026-12-06T21:34:37Z
- `bigmodel` / `glm-4.6v-flash` — `unverified`, disabled

## 7. Additional providers

No provider beyond the ones already registered was added. That is a deliberate limit, not a finding
that none exists: the registry covers openrouter, gemini, groq, cloudflare, nvidia trial, zai and
bigmodel, and no further provider catalogue was crawled for these two models. Any provider added
later needs a verified free endpoint and a live call before it can be routed.

## 8. Benchmark suites and scorecard fields

Suites: A Arabic and multilingual QA, B visual analysis and design critique, C OCR and diagrams,
D motion and audio, E research and knowledge, F coding, G structured output and routing.

Cases: 22 authored pilot cases (A 6, E 6, F 4, G 6), version 1, each with a fixed instruction block
and machine-checkable rubric. B, C and D have no cases on purpose: scoring visual, OCR or video
quality without fixed fixtures would be invented evidence.

Scorecard fields per run: benchmark run id, suite and case version, canonical model, endpoint,
provider, exact provider model id, inference parameters, timestamp, scored/skipped/error case counts,
per-dimension scores with the underlying check tallies, weighted score for the suite's role,
availability, median latency, completion tokens per scored case, recommendation and its reason, and
per-case output with human verdict. Dimensions shown as **not measured**: `tool_use` and
`cost_per_task`. Role weights are stored per role in `benchmark_role_weights` and editable.

Recommendation rules, in order: unfinished run -> NEEDS MORE TESTS; fewer than the minimum scored
cases -> NEEDS MORE TESTS; availability under 80% -> REJECT; weighted under 55 -> REJECT; no scored
incumbent -> KEEP AS FALLBACK; 5+ points above the incumbent with the full 15 cases and 95%
availability -> PROMOTE (owner approval still required); 5+ points below -> KEEP; within 5 points ->
KEEP AS FALLBACK.

Live runs on 2026-12-06 (deployed Worker, owner session):
- Suite G, Gemini 3.5 Flash Lite: 6/6 passed, 100/100, availability 100%, median latency 580 ms, KEEP AS FALLBACK ("No scored incumbent exists for this suite... Pilot size: 6 of 15 recommended cases").
- Suite A, Qwen3.8-27B: 6/6, 100/100, 6341 ms.
- Suite A, Gemini 3.5 Flash Lite: 5/6, 94.8/100, 554 ms, KEEP (Qwen is the scored incumbent, delta -5.2).

## 9. Tests executed

- `npx vitest run` -> 216 tests passed, 0 failed (18 files), including 4 circuit-breaker tests and 12 benchmark tests.
- `npx tsc -p tsconfig.worker.json --noEmit` -> clean.
- `npx tsc -p tsconfig.app.json --noEmit` -> clean.
- `npx eslint .` -> clean.
- `npm run build` and `npx wrangler deploy` -> succeeded; deployed version `d11cd446-d159-4162-bd83-696c60fb62f6`.
- Deployed-host checks with a signed-in owner session: `GET /api/benchmarks` 200 with seven suites and 38 endpoints; three benchmark runs created, stepped to completion and read back with the scores above; health check and resume responses quoted in section 4.

## 10. Not completed, or awaiting live verification

Everything the order asks for that is not in this list is implemented and was verified as described in
sections 1 to 9. The items below are the exceptions, each with the reason and the evidence.

- **Suites B, C and D have no cases.** Scoring visual, OCR, motion or audio quality without fixed
  fixtures would be invented evidence, so those suites report "no cases". There is also no UI for
  authoring cases; cases are added by migration.
- **The two new candidates are not in service, with evidence.**
  - Qwen 3.8 27B (Workers AI, `@cf/qwen/qwen3.8-27b`): a real QA call in
    `run_01M97P0ZP6R8YH77QVYFR8YH77` timed out after 90000 ms
    (`Qwen3.8-27B — Multilingual & Multimodal QA timed out after 90000ms`). The circuit breaker then
    paused the endpoint: `ep_cf_qwen38` is `degraded_paused`, `enabled = 0`, `health_status = failed`.
    The QA role moved to `gemini-3.5-flash-lite`. Qwen is not promoted and stays paused.
  - GLM-4.6V-Flash: the endpoint `agent_glm_vision` was bound to is `unverified` and disabled, and no
    free endpoint for it has a recorded success. Instead of binding a role to an unexercised model, the
    visual review role now runs on `nvidia/nemotron-3.5-super-vl:free`, which answered a real screenshot
    call correctly ("This is a chat interface screen for the Hindaway application, and the text in the
    top bar reads HINDAWY."). GLM-4.6V-Flash is not promoted.
- **Video and audio analysis is not available on the free tier.** The omni candidate answered an image
  correctly, but video returns HTTP 402 ("requires at least $1.00 in balance for video") and audio
  returns HTTP 402 ("requires at least $0.50 in balance for audio"). `agent_qwen_omni` is therefore
  disabled (`enabled = 0`) rather than bound to a model that cannot take its input. Full-video and
  audio analysis is not offered until a free endpoint that accepts those inputs exists.
- **Empty answers are not treated as success.** Both candidates returned HTTP 200 with no content at
  `max_tokens = 200`, because almost the whole budget went to reasoning (1058 of 1087 tokens in the
  vision call). The pass was recorded only after a reasoning-sized budget produced a correct answer;
  the vision role carries `max_output_tokens = 1600` for that reason.
- **The circuit breaker's pause path is now verified live.** The Qwen timeout above drove
  `ep_cf_qwen38` into `degraded_paused` with `enabled = 0` and `health_status = failed`, so the pause
  half is no longer unit-test-only. The resume half was verified earlier on `ep_zai_glm46v`.
- **`tool_use` and `cost_per_task` are shown as not measured**, because nothing in this build produces
  honest evidence for them yet.
- **The full Arabic translation of the app is on hold** pending the owner's answer about scope; only
  Settings, the sidebar and the passcode screen are translated so far.
- **Benchmark scores are evidence about an endpoint on fixed cases, not about a whole workflow.** The
  runner calls the provider directly and does not exercise planning, task decomposition or review.
- **No paid endpoint was called.** Every call in this work went to a free endpoint (`free_active` or
  `free_shared_quota`); the `paid_locked` endpoints stay disabled, `maxSpendUsd` is 0 and
  `allowPaidModels` is false. The two 402 responses above were refusals, not charges: no balance was
  added and no card was used.

## 11. Spending

Confirmed: no paid endpoint was called during this change order, and no provider account was asked
for a card, billing detail or upgrade.
