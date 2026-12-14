# Failover test report

Two kinds of evidence: deterministic unit tests that run with no network, and the live runs that exercised the real path.

## Deterministic tests

`tests/unit/failover_classes.test.ts` — 10 tests, all passing (`npx vitest run tests/unit/failover_classes.test.ts`).

| Test | What it proves |
| --- | --- |
| spent free quota is class B_quota, switch yes, retry no, circuit no | an exhausted provider is skipped, not retried |
| retired free slug is class G_model_unavailable and leaves routing | a dead endpoint cannot be chosen again |
| 429 is class C_rate_limit, switch yes, circuit no | rate limits fail over without opening the breaker |
| 503 counts toward the circuit, 504 is class D_timeout | server errors pause the endpoint |
| 400 is class E_bad_request with no switch | a malformed request is not blamed on another provider |
| reasoning-without-content is recognised separately | a reasoning model that answers nothing is retried with a larger budget, not treated as a dead endpoint |
| three interactive slots then `pool_saturated` | the shared semaphore enforces 3 concurrent interactive calls |
| a separate background lane of 2 | background work cannot starve interactive calls |
| release frees a slot for the next call | slots are returned in every exit path |
| laneFor routes planner/reviewer to background, visual to interactive | lane assignment is deterministic |

Full suite: `npx vitest run` → 32 files, 333 tests passing, 4 skipped.

## Live evidence

| Run | What happened | Attempt rows |
| --- | --- | --- |
| `run_01M97VZZW7V4MH4GTR5PV4MH4G` | completed on FreeModel end to end | 12 attempts, all provider `freemodel`; models deepseek-v4.1-flash-1017 and claude-haiku-5.5 |
| `run_01M97WAJVH0ZS4BY8X3S0ZS4BY` | 7 attempts: deepseek-v4.1-flash-1017 failed twice, then gpt-6-luna and claude-haiku-5.5 succeeded | shows failover inside the same run |
| `run_01M97WGCVDKXZTH1CKEHKXZTH1` | visual task refused: every model on the visual chain ineligible | no attempt row, no provider call — the honest refusal path |

### The refusal, in full

The four-image run produced this task error and nothing else for the visual part:

```
Every model on the visual chain was ineligible for this call. Nothing was sent to a model outside the visual chain.
```

Cause, read from `usage_ledger`: OpenRouter at 38 calls against a soft cap of 35. The vision chain's only image-capable entry is `cm_super_vl` on OpenRouter. The app did not substitute a text-only answer and did not send the images to a model that cannot see them.

## Not yet proven live

Provider-level failover triggered by **exhausting a provider on purpose** in a live run. The path is proven deterministically (unit tests above) and has fired for real on quota and rate-limit answers inside a run, but no run has yet been driven past a provider's daily cap deliberately. Doing so would burn a live free quota, which the owner has now ruled out for tests. Recorded as an open item.

## How to reproduce without spending quota

```
npx vitest run tests/unit/failover_classes.test.ts   # classes, pool, lanes
npx vitest run                                        # whole suite, no network
```
