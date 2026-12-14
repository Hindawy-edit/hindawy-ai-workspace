# Testing

Three layers, all runnable locally. Unit and integration suites need no provider keys.

## 1. Unit - `npm test` (Vitest, node environment)

126 tests in 9 files:

| File | Covers |
| --- | --- |
| `tests/unit/planner.test.ts` (23) | intent classification, agent selection per mode, plan validation, deterministic fallback plan |
| `tests/unit/research.test.ts` (11) | URL normalisation, domain extraction, de-duplication, fixture URL sanity |
| `tests/unit/providers.test.ts` (13) | free-only enforcement, access class, disabled models, trial-only in production, fixture determinism |
| `tests/unit/quota.test.ts` (10) | documented limits, daily and per-minute refusal, reservation before the call, settlement, UTC keys |
| `tests/unit/events.test.ts` (6) | monotonic per-run sequence, unique ids, room broadcast, replay mapping, audit write |
| `tests/unit/schemas.test.ts` (15) | message, upload, agent patch, reference and plan contracts with their caps |
| `tests/unit/routing.test.ts` (17) | zero-spend policy, complexity estimate, Hydrogen budget 0/1/2 and hard max 2, capability-aware selection, embedding/rerank never used as chat, quota exhaustion instead of paid fallback, OpenRouter soft cap with the last 15 reserved, Groq token caps, Cloudflare Neuron budget |
| `tests/unit/hydrogen.test.ts` (12) | Hydrogen settings clamps, complexity from plan, budget enforcement per run, route selection from the registry, paid/disabled refusal |
| `tests/unit/team.test.ts` (13) | one canonical model with several endpoints, endpoint priority, fallback to another provider, shared account bucket blocks all its endpoints, paid endpoint never chosen even when enabled, unsupported modality filtered, decisions-contract endpoint refused for chat, priced endpoint cannot be marked free-active, no credential value in the schema, consent provenance |

## 2. Integration - `npm run test:e2e` (56 checks)

Runs against a real dev server (real D1, R2, Durable Objects, real HTTP). Start `npm run dev` first.

Covers health, bootstrap, the free model registry, conversation creation, sending a brief, idempotent
replay, the WebSocket event stream and its gap-free sequence, run completion, plan and task states,
agent runs, the persisted answer and its fixture label, upload presign -> body -> complete -> download,
the MIME signature guard, research search and de-duplication, unverified labelling in mock mode,
references, moodboards, agent prompt versioning, model capability tests, the usage ledger, provider
health truthfulness, the audit trail, the error contract, and the security headers.

## 3. Screenshots - `npm run screenshots`

Captures the 15 screens in `docs/screenshots/` from a running dev server with headless Chrome,
including the Model Team page.

## Last recorded results (6 December 2026)

- `npm test`: 126 passed, 0 failed (9 files).
- `npm run test:e2e`: 56 passed, 0 failed.
- `npm run typecheck`: clean. `npm run lint`: clean. `npm run build`: succeeds.
- Live provider smoke tests through `POST /api/model-team/endpoints/<id>/test`: 7 endpoints passed
  (Gemini 3.5 Flash Lite, and six OpenRouter free variants). See `docs/MODEL_PROVIDERS.md`.

### Provider mode for the end-to-end suite

`.dev.vars` sets `PROVIDER_MODE=live`, and the suite asserts mock mode on purpose so a test run can
never spend quota. Start the dev server with the override, or 10 checks fail and cascade from
`health reports mock provider mode`:

```
npx wrangler dev --port 8788 --var PROVIDER_MODE:mock
node scripts/e2e.mjs
```

Against the default live dev vars the suite reported 46 passed and 10 failed; with the override it is
56 of 56.
