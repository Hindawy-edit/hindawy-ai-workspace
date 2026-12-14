# Phase 2 - Role fallback chains

Deployed version: `e999d4a9-d700-4b5d-9c96-fba96dc984ff`
Tests: 386 passed, 4 skipped (`npx vitest run`); `tsc -p tsconfig.worker.json` clean.

## Gate

**PASS** for the gate as written: every role chain is deterministic (an ordered list read from
`role_routes`, no registry-wide fallback), tested, and restricted to endpoints that are enabled,
on a free billing status, qualified, healthy, not circuit-open, and carrying the required
modalities. Two live caveats are recorded under Known limits, not hidden:

1. No live image answer was produced. The visual chain head (Gemini 3.5 Flash Lite) returned 503
   on every attempt today, and the only backup (`super_vl` on OpenRouter) has its free daily cap
   spent (38 of 35). The wiring is proven - the visual task is created, the image is transmitted,
   the correct endpoint is selected - but the model itself was unavailable.
2. Per Change 2.5 a failed endpoint stays out until recovery is recorded explicitly, so one 503
   removes that endpoint from every chain it serves until a qualification run passes.

## Chain changes (live before -> after)

| role | before | after |
| --- | --- | --- |
| planner | astra, deepseek_v41, nemotron_ultra, gemini_lite | astra, gemini_lite, nemotron_ultra |
| research | deepseek_v41, gpt6_luna, gemini_lite, nemotron_lightning | gemini_lite, nemotron_lightning, particle1 |
| coding | deepseek_v41, gpt6_luna, particle1, nemotron_lightning, gemini_lite | gemini_lite, nemotron_lightning, particle1 |
| synthesis | claude_haiku55, gpt6_luna, gemini_lite, nemotron_ultra | claude_haiku55, astra, gemini_lite, nemotron_ultra |
| visual | gemini_flash35, gemini_lite, super_vl | gemini_lite, super_vl |
| video | nano_omni | (empty - reported unsupported) |
| review | unchanged | claude_haiku55, astra, gemini_lite, nemotron_ultra |
| classification | unchanged | gpt6_luna, nemotron_lightning, gemini_lite |
| audio | unchanged | (empty - reported unsupported) |

`deepseek_v41`, `gpt6_luna`, `nano_omni` and `gemini_flash35` left the chains because they have no
eligible endpoint (unverified, missing, or 503 on every qualification attempt). `particle1` entered
research and coding because `ep_or_particle1` is a qualified free endpoint.

## What changed in code

- `src/worker/routing/outcomes.ts` - `RoutingOutcome` union, `classifyRouteFailure`, `selectionOutcome`,
  `describeOutcome`. Every failure now carries a machine-readable outcome instead of a free-text note.
- `src/worker/routing/roles.ts` - blocked endpoint statuses, health, qualification, excluded providers,
  `consecutive_failures`/`updated_at` on the candidate.
- `src/worker/agents/call.ts` - provider-wide outcomes exclude the whole provider and re-resolve the
  role chain; the retry loop carries `excludedProviders`; activity log and failover reason start with
  the outcome.
- `src/worker/agents/planner.ts` - `ensureVisualTask` on all three return paths, so an image request
  always produces a visual task even when the plan is rejected or the planner call fails.
- `src/worker/routing/roles.ts` - `roleForAgentRole` now recognises the seeded role names
  ("Orchestrator", "Scoring", "Execution"). Before this, those three agents fell through to the
  research chain and the planner and coding chains were never used.
- `migrations/0030_role_chains_phase2.sql` - applied local and remote, read back.

## Live evidence

| run | what it showed |
| --- | --- |
| `run_01M98421NSHWZJ41YYHDHWZJ41` | pre-fix: planner ran on `gemini-3.5-flash-lite` (research chain), visual task created, image transmitted, visual call 503 |
| `run_01M984ABD65MG23ZC4H15MG23Z` | post-fix: planner `ep_fm_gpt62_astra` success, evaluator `ep_fm_claude_haiku55` |
| `run_01M984F57SV26V6T745RV26V6T` | planner `ep_fm_gpt62_astra` success; `attachment.transmitted` `can_receive_images: true`, poster.jpg 105183 bytes to `agent_graphic_analyst`; visual call to `ep_gemini_flash_lite` 503; research task honestly reported "every model on the research chain was ineligible" because flash_lite had just failed and OpenRouter is capped |

Live model calls used: 13 across 3 runs.

## Deploy trap found and fixed

`.wrangler/deploy/config.json` points at `dist/hindawy_ai_workspace/wrangler.json`, so
`wrangler deploy` uploads the last `npm run build` output, not the working tree. A deploy without a
build silently ships stale code - that is why the first Phase 2 deploy carried the old
`roleForAgentRole`. Deploys are now verified by fetching the live script from the Cloudflare API and
grepping for the change.
