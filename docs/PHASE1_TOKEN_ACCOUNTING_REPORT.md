# Phase 1 — Token accounting proof

Scope: Phase 1 of the Master Repair Prompt only. Nothing from Phase 2 onward was started.
Branch `repair/master-order-1`. Deployed worker version `e73112f1-bba0-4aa4-b610-f755ab19fbfe`.

Gate result: **BLOCKED** on Change 1.2 (provider-side request-level evidence unavailable).
Everything local that does not claim that verification passed is done and tested.

## Change 1.1 — One canonical accounting source

Table roles, unchanged in the database and now stated in code:

| Table | Meaning | Accounting use |
| --- | --- | --- |
| `usage_ledger` | one row per reservation, settled with the provider's numbers | request and reservation history |
| `provider_attempts` | one row per actual provider attempt | canonical attempt-level token accounting |
| `agent_runs` | agent execution state, last successful attempt only | run display, never a token total |

Verified by inspection and by test:

- No SQL anywhere in the repository sums tokens. A search for `SUM(tokens` returns nothing. `usageSnapshot` (`src/worker/quota.ts:203`) issues `COUNT(*)` per provider, and `recentUsage` (`src/worker/quota.ts:235`) lists single rows. The `/api/agents/usage` handler (`src/worker/routes/agents.ts:352`) therefore cannot add the three tables together, because it never totals tokens at all.
- `recordAttempt` (`src/worker/agents/call.ts`) writes only to `provider_attempts`. A test asserts that no statement it issues mentions `usage_ledger` or `agent_runs`.
- Failed attempts are still recorded, with `status = failed` and no invented token numbers. A retry writes its own row with its own attempt number.
- Historical rows were not rewritten. `provider_attempts` holds 140 rows: 117 predate this change and carry NULL in the new columns, 23 carry normalized usage, 14 carry a provider request id.

## Change 1.2 — Four real calls against the gateway: BLOCKED

Four real FreeModel gateway requests, all `claude-haiku-5.5`, all with a captured raw usage object and a captured gateway request id, all on 2026-12-07 (UTC):

| Request id | Agent | Raw prompt | Raw completion | Raw total | cache_read | cache_creation | Request timestamp |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `chatcmpl-af204ab01c2941824f6830d099eecbc4` | synthesizer | 2004 | 922 | 2926 | 0 | not exposed | 11:17:37.586Z |
| `chatcmpl-3e47c43bbf6c7cd01bd72eb993b05bea` | reviewer | 2523 | 1241 | 3764 | 0 | not exposed | 11:17:48.100Z |
| `chatcmpl-43010353e3f1b033893047e2d5fc1758` | reviewer | 3360 | 1389 | 4749 | 0 | not exposed | 11:18:07.202Z |
| `chatcmpl-1db7c7903e9e3da4dcace57a1bbd2ee4` | reviewer | 4360 | 919 | 5279 | 0 | not exposed | 11:18:23.656Z |

Provider-side fields for those four requests: **not available**. Per-field equality status for every
comparable field is therefore "not comparable", not "match" and not "zero". The fields that would be
compared are request id, model identifier, prompt tokens, completion tokens, total tokens, cached
input tokens, cache creation tokens, request timestamp and HTTP status.

Why it is blocked:

- The gateway exposes no usage or request-log API. Five read-only GETs returned 404: `/v1/usage`, `/v1/dashboard/billing/usage`, `/v1/me`, `/api/usage`, `/v1/user/usage`.
- The dashboard is login-only and there is no saved session for `freemodel.in` in the browser profile available to this agent, so its request list cannot be read.
- The gateway sends no export of per-request records by any route available here.

What was proven instead, and its limit:

- A raw gateway response proves what the gateway returned to the app, not what an upstream vendor billed.
- Provider-side counting was checked directly, without the dashboard: two identical direct gateway calls returned `x-ratelimit-remaining-tokens` 613,361 and then 613,262, a fall of exactly 99, and the second call's own `usage.total_tokens` was 99. So the gateway's counter moves by exactly the number it reports. That supports the accounting mechanism; it does not substitute for per-request records, and the counter is a per-minute rate-limit bucket, not a billing ledger.
- The gateway's correlation id is `x-freemodel-request-id`, repeated as the response body `id`. Both are now captured into `provider_attempts.provider_request_id`, so future calls can be matched to a provider-side log by id instead of by timestamp.

## Change 1.3 — The 113K versus 208,857 versus 184,970 discrepancy

All figures below come from `usage_ledger` only, filtered to `claude-haiku-5.5`, timestamps UTC.

| Snapshot | Window | Rows | Prompt | Completion | Total |
| --- | --- | --- | --- | --- | --- |
| A (audit snapshot) | all rows in the 09:00Z hour | 25 | 172,584 | 36,273 | **208,857** |
| B (most recent 25) | last 25 rows before 11:00Z | 25 | 150,889 | 34,081 | **184,970** |

Hourly breakdown of every `claude-haiku-5.5` row:

| Hour (UTC) | Rows | Prompt | Completion | Total |
| --- | --- | --- | --- | --- |
| 09:00 | 25 | 172,584 | 36,273 | 208,857 |
| 10:00 | 22 | 87,899 | 26,706 | 114,605 |
| 11:00 | 20 | 77,403 | 25,659 | 103,062 |

Findings:

- A and B are different row sets over different windows. A is one hour; B straddles the end of 10:00Z and the start of 11:00Z. They were never the same query, and combining them would be double counting.
- The provider-side value (~113K) cannot be reconciled, because the provider side has no request-level data available here. It is reported as approximate and unresolved.
- Confirmed fact: our two snapshots are each reproducible exactly from `usage_ledger` with the windows above.
- Hypothesis, explicitly not a finding: 113K is close to the 10:00Z hour total of 114,605 (within 1.5%). If the dashboard's window ended around 11:00Z and covered roughly one hour, that would explain the gap without any counting error. This needs the dashboard's stated scope to be checked, not assumed.
- Caching is not the explanation for these calls: `cached_tokens` was 0 on every attempt inspected.
- The 208,857 figure includes two very large prompts (25,701 and 22,007) from the 09:48-09:50Z synthesizer runs, which is why that hour dominates.

## Change 1.4 — Explicit, loss-aware usage parsing

New module `src/worker/providers/usage.ts`, `normalizeUsage(raw)`:

- Reads the OpenAI-compatible shape only (`prompt_tokens`, `completion_tokens`, `total_tokens`, `prompt_tokens_details.cached_tokens`, plus `cache_read_input_tokens` and `cache_creation_input_tokens` when a gateway sends them). Vendor-specific `input_tokens`/`output_tokens` are deliberately **not** mapped onto prompt tokens, because that would assume two different names mean the same thing.
- A field the provider did not report stays `null`, never `0`. A reported zero stays `0`.
- `breakdown` is `complete`, `total_only`, `missing` or `malformed`. A body that carries usage-shaped keys we cannot read is `malformed`, not zero.
- Cache fields are stored beside prompt tokens and never added to them.
- `usage_source` is derived in one place: `provider` when the provider reported the numbers, `estimated` when only our fallback estimate exists, `none` when nothing was reported. An estimate is never labelled provider-reported.
- The raw object is preserved untouched in `provider_attempts.usage_raw` (capped at 4000 characters) beside the normalized values.

Schema (`migrations/0029_usage_normalization.sql`): `usage_total_tokens`, `usage_cache_read`, `usage_cache_creation`, `usage_breakdown`, `provider_request_id`, all nullable.

Live confirmation, `run_01M983H067RNX5H1VY8YRNX5H1`:

| Agent | prompt | completion | total | cache_read | cache_creation | breakdown | source | request id |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| planner | 396 | 1117 | 1513 | 0 | not exposed | complete | provider | `chatcmpl-c973965b...` |
| synthesizer | 2004 | 922 | 2926 | 0 | not exposed | complete | provider | `chatcmpl-af204ab0...` |
| reviewer | 2523 | 1241 | 3764 | 0 | not exposed | complete | provider | `chatcmpl-3e47c43b...` |

## Change 1.5 — Deterministic accounting tests

`tests/unit/usage_normalize.test.ts`: standard usage, cache reads kept separate, Anthropic-style cache
fields, total without a breakdown, missing usage, malformed bodies (string, number, array, empty
object, unknown keys), and reported zero versus missing.

`tests/unit/accounting_attempts.test.ts`: one successful attempt writes exactly one row with the
provider's numbers; placeholder count equals bound parameter count; a failed attempt is recorded with
no invented tokens; a retry keeps its own row and its own numbers; the insert never touches
`usage_ledger` or `agent_runs`; the usage snapshot counts requests and never sums tokens.

No test uses a live provider response.

Full suite: 363 passing, 4 skipped.

## Gate verdict: BLOCKED

Missing provider-side evidence, precisely:

1. A request-level record for each of the four request ids above, from the FreeModel dashboard or an export, showing request id, model, prompt tokens, completion tokens, total tokens, cached tokens if exposed, cache creation tokens if exposed, timestamp and HTTP status.
2. The dashboard's stated scope for any aggregate figure it shows: which account, which model filter, which time zone, and which window.

What the owner has to capture by hand for the gate to pass, any one of these:

- A screenshot or export of the dashboard's request list covering 2026-12-07 11:15Z to 11:25Z (or any window containing the four ids), with the fields listed above.
- A saved `freemodel.in` login in the vault, so the panel can be read directly.
- A statement of the dashboard's account, model filter, time zone and window, plus the request rows for the four ids.

Until then this gate stays BLOCKED. It is not FAIL: nothing observed contradicts the app's numbers, and the provider counter test moved by exactly the reported total. It is not PASS: no provider-side per-request record has been seen.

## Remaining limitations

- No provider-side request log is reachable from this environment, by API or by session.
- `cache_creation_input_tokens` is not exposed by this gateway, so cache writes cannot be measured at all, only cache reads.
- Image tokens are still outside the character-based prompt sections: attachments are sent as content parts, so a vision call's prompt tokens exceed the sum of the text sections by the image tokens.
- `provider_request_id` exists only for attempts made after this deploy (14 rows so far); older rows cannot be backfilled.
