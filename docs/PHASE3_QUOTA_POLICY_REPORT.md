# Phase 3 - Provider quota exhaustion policy

Deployed: `e9088a8e-3237-47f6-bcc0-595ff939b8dd`. Commits `ea82d73`, `071c0b8`, `ab1ee69` on
`repair/master-order-1`. Tests: 414 passed, 4 skipped. `tsc -p tsconfig.worker.json` clean.
Migrations `0031_quota_pools.sql`, `0032_provider_quota_blocks.sql`, `0033_run_attempt_counter.sql`
applied local and remote and read back.

## Gate

**PASS** on the gate as written - provider-wide exhaustion, concurrent reservations, actual token
settlement and zero-spend enforcement all pass tests - with the live-proof boundary stated below.

Proven by test, not by live incident: provider-wide exhaustion pausing every model on a provider,
and the zero-spend guard rejecting a paid route. I did not try to trigger either against a live
provider: one would need a real account-wide quota error, the other a paid endpoint that must never
be called.

Proven live: the reservation path end to end. Run `run_01M984Y49TF4JB9PS5HSF4JB9P` made 8 provider
attempts (`workflow_runs.provider_attempts = 8`, `provider_calls = 7`): seven settled rows in
`usage_ledger` carrying the provider's own token counts, and one still `reserved` while in flight.
`quota_buckets` shows the same shape - FreeModel tokens `used = 20010` (settled actual) and
`reserved = 6597` (in flight), cap 722500, plus per-minute request buckets of 2 and 5.

## 3.1 Provider pools

`quota_buckets(provider, metric, window, window_key, used, reserved, cap)`. Pools belong to the
provider account, so all four FreeModel models draw on one 850,000-token cycle, and every OpenRouter
`:free` variant on one daily request cap. Internal caps: FreeModel 850,000 tokens/30-day cycle with
ordinary work stopping at 722,500 (85%); OpenRouter 35/day soft and 50/day hard; Cloudflare 7,500
Neurons/day; Tavily 33 credits/day and 1,000/month, both enforced so the daily guard cannot outrun
the monthly budget; Gemini per-minute only, with the daily bucket track-only because the provider
publishes no generic daily number for this project.

## 3.2 Atomic reservation

Reservation is a conditional `UPDATE ... WHERE used + reserved + ? <= cap`; zero rows affected is a
rejection. A rejection releases anything already reserved for that call, writes no ledger row, and
makes no provider request. Settlement is once-only (`settled_at` guard) and replaces the token
reservation with the provider-reported tokens.

Tests: 20 concurrent 100,000-token reservations against the 850,000 pool, exactly 8 succeed and the
pool lands on 800,000; shared pool across two FreeModel models; separate pools per provider;
soft-vs-hard cap for ordinary vs critical; no ledger row on rejection; double settlement counts once.

## 3.3 Token and unit budgets

`call.ts` now reserves the prompt estimate plus the output allowance
(`promptTokensEstimated + maxTokens`) instead of the 2,000-token default. Providers with unit pools
(Cloudflare Neurons, Tavily credits) reserve units. Missing provider usage settles at the reserved
amount, so an estimate is never silently recorded as provider-reported usage.

## 3.4 Provider-wide circuit

A hard quota answer records `provider_quota_blocks(provider, window, window_key)` and
`providerCapacity` reports that provider as exhausted, so every model on it is skipped rather than
rediscovered one failing call at a time. A temporary rate limit is not recorded: it only steers the
current call to another provider. This is the separation the Phase 2 amendment also depends on.

## 3.5 Per-run attempt budget

`takeAttemptSlot` moves a `workflow_runs.provider_attempts` counter with a conditional UPDATE at the
point each attempt is reserved, so failed attempts, retries, route switches and the delivery calls
all count. `RESERVED_CALLS_FOR_DELIVERY` is now 3 (review, evaluation, synthesis) instead of 2.

## 3.6 Zero-spend guard at the boundary

`assertZeroSpendRoute` runs immediately before the adapter call. It reads the endpoint's own billing
class and refuses paid, trial, unknown or unverified classes, disabled endpoints, and routes with no
registry row (cost class cannot be trusted), and refuses everything when `FREE_ONLY` is off.

## Not proven live, and why

- A provider-wide quota error did not occur during this work, so 3.4's pause is proven by test only.
- No paid endpoint was called, by design, so 3.6's rejection is proven by test only.
- Token-per-minute budgets are enforced in the reservation path but were not driven to their cap live.
