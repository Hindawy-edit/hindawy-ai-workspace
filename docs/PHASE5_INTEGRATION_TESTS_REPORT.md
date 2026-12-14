# Phase 5 - Integration and regression tests

Branch `repair/master-order-1`. Deployed worker `584e8a27-3933-4d47-9449-4b3cc2ffe202`. Commit `7092eee`.

## Gate

| Change | Result |
| --- | --- |
| 5.1 Complete test suite | **PASS** - type check, lint, unit, and the 56-check end-to-end suite all pass |
| 5.2 Mock-based failure scenarios | **PASS** - 10 scenarios, 13 new tests, all passing |
| 5.3 Controlled live verification | **NOT RUN - awaiting explicit authorization**, as the assignment requires |

## 5.1 Commands and results

Every command below was run in this session, in this order, against the working tree that was then deployed.

| Command | Result |
| --- | --- |
| `npm run typecheck` | Pass. `tsc -p tsconfig.app.json --noEmit` and `tsc -p tsconfig.worker.json --noEmit` both clean |
| `npm run lint` | Pass after one repair, see below |
| `npx vitest run` | 455 passed, 4 skipped, 0 failed (47 files, 1 file skipped) |
| `node scripts/e2e.mjs` | 56 passed, 0 failed against `npx wrangler dev --port 8788 --var PROVIDER_MODE:mock` |
| `npm run build` | Pass, and the deploy was verified by fetching the live script and grepping for the change |

### Two things repaired, not skipped

1. **Lint failed on first run.** `scripts/shot-owner-mobile.mjs` uses `document`, `window` and
   `localStorage` inside a browser-evaluated function, and eslint had no globals declared for that
   file, so `no-undef` reported 5 errors. Fixed with a `/* global document, window, localStorage */`
   comment at the top of the file. Lint now exits clean.
2. **The end-to-end suite failed against the default dev environment.** `.dev.vars` sets
   `PROVIDER_MODE=live`, and the suite asserts mock mode on purpose: it must not spend quota. Run
   against the default dev server it reported 46 passed and 10 failed, the failures cascading from
   `health reports mock provider mode :: live` (a run cannot complete with live free pools already at
   their caps). Run with `--var PROVIDER_MODE:mock` it is 56 of 56. The suite's own header documents
   this; the report records it because the difference is a real trap for the next reader.

### The 4 skipped tests

`tests/unit/live_source_probe.test.ts` holds four tests that call real public pages
(`saasmotiondesign.com`, `fiverr.com`, and two more) to prove the source verifier rejects 404 and 403
pages. They are skipped unless `RUN_LIVE=1` is set, which the file states at the top. They are skipped
deliberately, not disabled: nothing was removed, and no assertion was weakened.

## 5.2 Deterministic failure scenarios

`tests/unit/phase5_failure_scenarios.test.ts`, 13 tests, all passing. Nothing here reaches a network
or a provider.

| Required scenario | Test | Result |
| --- | --- | --- |
| FreeModel model unavailable, provider still has quota | `keeps the provider in play when only the model is gone` | Pass - 404 classifies as `model_unavailable`, `providerWide` false, the provider's other model is selected |
| FreeModel account quota exhausted | `skips the whole FreeModel account when its quota is exhausted` | Pass - 402 classifies as `provider_quota_exhausted`, provider-wide, not retriable; the account is skipped whole |
| OpenRouter account quota exhausted | `moves off an exhausted OpenRouter account to another qualified provider` | Pass |
| Gemini rate-limited | `treats a Gemini rate limit as provider-wide and retriable, not as exhaustion` | Pass |
| All free providers exhausted | `chooses nothing when every free provider is exhausted` | Pass - `chosen` null, status `quota_exhausted` |
| Image task with no eligible visual endpoint | `refuses an image task when no visual endpoint is qualified` | Pass - `no_capable_endpoint`, reason `missing modality image` |
| Paid endpoint as a fallback candidate | `never returns a paid endpoint as the fallback` and `blocks a paid route at the final boundary before dispatch` | Pass - paid row rejected with `paid endpoint locked by the zero-spend policy`, and `assertZeroSpendRoute` throws `paid_route_blocked` before dispatch |
| Provider succeeds but persistence fails | `keeps a successful answer when the attempt row cannot be written` | Pass - the safe recorder returns `false` instead of throwing |
| Worker crashes after reservation | `releases a reservation abandoned by a crashed worker without counting it as usage` | Pass - hold released, `used` untouched |
| Concurrent requests compete for the final slot | `gives the last units of the hard cap to exactly one of two competing requests` | Pass - one of two 40,000-token critical reservations against 59,645 remaining succeeds; the pool stays at or under 850,000 |

### Three code changes the scenarios forced

Writing the scenarios found two gaps and one hazard. None of the three is a test-only change.

1. **A failed attempt-row write could throw away a good answer.** The success path called
   `recordAttempt` inside the same `try` as the provider call, so a D1 write failure fell into the
   failure branch: the call was settled as failed, the answer was lost, and the retry loop could send
   the same prompt to another provider, billing one question twice. `recordAttemptSafely` now wraps
   the write and returns a boolean; the answer survives.
2. **Nothing ever released a reservation left by a crashed worker.** `settleCall` is the only other
   path that frees a hold and it runs in the process that made the call, so a crash between reserve
   and settle held quota forever. `releaseStaleReservations` marks reservations older than a 15-minute
   grace period `abandoned`, releases their hold, and never adds them to `used`. It runs best-effort at
   the start of every pipeline, so it cannot stop a run if it fails.
3. The same function is what the crash scenario now tests, so the recovery path is not merely written,
   it is exercised.

## 5.3 Controlled live verification - not performed

The assignment says explicitly: do not perform this automatically, only after explicit authorization.
No live provider call was made for Phase 5. Zero quota was spent.

What it would be, once approved: two or three Gemini `gemini-3.5-flash-lite` calls, because FreeModel
refuses ordinary work at its soft stop and OpenRouter is at 38 of 35 for the day; each call recorded
with its gateway request id, the raw usage object, the normalized usage, the endpoint that actually
answered, and the pool it drew on; no user data in the prompts; no paid route; no attempt to exhaust
any quota.

## Files

- `tests/unit/phase5_failure_scenarios.test.ts` (new, 13 tests)
- `src/worker/agents/call.ts` (`RecordAttemptInput`, `recordAttemptSafely`)
- `src/worker/quota.ts` (`releaseStaleReservations`)
- `src/worker/agents/pipeline.ts` (best-effort recovery at run start)
- `scripts/shot-owner-mobile.mjs` (eslint globals)
