# Phase 4 — Usage UI report

Status: **gate PASS.** All of Phase 4 is built, deployed and checked in the live application,
including the five accounting filters.

Deployed versions this phase: `8f114564`, `b0f1d242`, `39f0fa7d`, `399f4d6d`, `3bbbe9bd`, `71ce16bd`,
`a043a4f3`, `3532b23d`, `ff8fd430`, `10473ec6`. Branch `repair/master-order-1`. PR #1 untouched.

## 4.1 Provider quota pools (done)

`GET /api/quota/pools` returns one row per provider account and window, with `used`, `reserved`,
`cap` (soft stop), `remaining`, `hard_cap`, `remaining_hard`, `state`, `provider_blocked`, `window_key`
and a note. The page shows a card per pool.

Two defects were found and fixed while building this:

1. A pool created after the account had already spent quota started at zero and reported 9% when the
   real figure was 91%. `reserveBucket` now seeds a new bucket from `provider_attempts` inside its own
   window (`windowBounds()`), and migration `0035_pool_backfill.sql` backfilled the existing rows.
   FreeModel now reads 790,355 of 850,000 for the current cycle, not a comforting zero.
2. The headline read `790,355 / 722,500`, a numerator larger than its denominator. The denominator is
   now the hard cap, and the soft stop is a separate labelled marker:
   `790,355 / 850,000 tokens this 30-day cycle` and `soft stop at 722,500 for ordinary work · hard cap 850,000`.

States used: available, near_limit, exhausted, unknown. A provider with no published figure is
labelled unknown and its remaining is `null`, never a fabricated number. The page says these are the
application's own consumption against internal safety caps, not the provider's meter.

## 4.2 Token accounting panel and filters (done)

`GET /api/accounting/summary` aggregates `provider_attempts` only, with optional `since`, `provider`,
`model`, `status` and `source` filters (`summarizeAttempts`). The panel renders attempts, succeeded,
failed, prompt, completion, total, provider-reported, estimated and unknown counts, and states the
source. Backend totals read from the live API while writing this: 186 attempts, 178 succeeded,
8 failed, 669,267 prompt + 197,087 completion = 866,354 total, 113 provider-reported, 12 estimated,
61 unknown.

The panel carries five controls: time period (24 hours, 7, 30 or 90 days), provider, model id, status
and usage source, plus Reset. They drive the same endpoint, so the totals narrow without changing what
a total means.

Proven through the interface, reading the panel text after each change:

- no filters: 186 attempts, 178 succeeded, 8 failed, 866,354 tokens
- provider = openrouter: 5 attempts, 3 succeeded, 2 failed, 30,672 tokens
- provider = openrouter and status = failed: 2 attempts, 0 succeeded, 2 failed, 0 tokens

Every step is the same aggregation over `provider_attempts`, restricted further.

## 4.3 Per-run attempt timeline (done)

`GET /api/runs/:id/attempts` returns one row per provider call with the endpoint and model that
actually answered, attempt number, status, latency, prompt and completion tokens, `usage_source`,
`failover_reason` and `error_class`. No prompts and no raw provider responses are returned.

The run view has a collapsed `Provider attempts` section, fetched only when opened. Verified live on
run `run_01M984F57SV26V6T745RV26V6T`: 5 attempts, first row "Chief Planner · success ·
freemodel/gpt-6.2-astra · 25,943 ms · prompt 4,804 · completion 1,383 · usage: provider-reported ·
endpoint ep_fm_gpt62_astra", and the Gemini attempt shown as failed with http 503 and the provider's
message, not as if the primary had answered.

## 4.4 Understandable exhaustion messages (done)

`GET /api/runs/:id/usage-notice` classifies the attempts into a structured notice:
`provider_quota_exhausted`, `provider_rate_limited`, `model_unavailable`, `no_qualified_free_model`,
`unsupported_modality`, `provider_error`, or none. The page shows the reason, the provider that ran
out, the endpoint the work moved to, the Arabic line and the English line together, and a retry button
only when the backend says a retry is meaningful.

Verified live on `run_01M984F57SV26V6T745RV26V6T`, which shows:
"Route changed · provider error", then "أعاد مزود gemini خطأ في الخادم. انتقل النظام إلى
claude-haiku-5.5 على freemodel.", then "Provider gemini returned a server error. The system moved to
claude-haiku-5.5 on freemodel.", then "the run continued on another endpoint, so there is nothing to
retry".

A retry is never offered once tasks have completed, because the retry endpoint starts a new run that
redoes the pipeline. For a partial run the page says so: "this run already completed 2 tasks, and a
retry starts a new run that would redo them" (verified live on `run_01M97WAJVH0ZS4BY8X3S0ZS4BY`).

No live provider-exhaustion event exists in the account right now, so the quota-specific copy is
proven by unit test (`tests/unit/usage_notice.test.ts`, 9 cases) and not by a live exhausted provider.
Driving a real account to exhaustion to demonstrate it was not acceptable.

## 4.5 Arabic RTL and responsive layout (done)

Checked at 1440x900, 390x844 and 390x500 with the Arabic toggle on: `html dir="rtl"`, computed
direction rtl, `scrollWidth 390 = clientWidth 390` at both 390 widths, no page errors.

Technical content is forced LTR inside the RTL page: the pool cards, the accounting panel and the
accounting explanation carry `dir="ltr"`, so `790,355 / 850,000` no longer renders reversed as
`850,000 / 790,355` and `2026-12-07` stays one token. That reversal was visible in the first RTL
screenshot and is fixed in `ff8fd430`; the English prose lines are fixed in `10473ec6`.

## 4.6 Accounting explanation (done)

The Usage page carries a short block naming the three tables: `provider_attempts` as the source for
attempt-level provider usage, `usage_ledger` as reservations and settlement, `agent_runs` as logical
agent execution, with the statement that the three are never added together and that provider-reported,
gateway-reported and estimated figures are different evidence. Verified in the live page text.

## Gate

| Requirement | Result |
| --- | --- |
| Usage UI totals match backend accounting | Pass. Same endpoint, same numbers; backend totals quoted above |
| Provider pools represented correctly | Pass. Hard cap as denominator, soft stop as marker, unknown labelled unknown |
| Mobile RTL/LTR tests pass | Pass at 390x844 and 390x500, no horizontal overflow |
| 4.2 filters available in the UI | Pass. Five controls, totals narrow as shown above |

Physical iPhone keyboard behaviour remains unverified and this work does not claim it.

## One number per question (counter reconciliation)

Two places on screen counted the same word differently: the run sidebar showed OpenRouter 38 and Gemini
69 while the pool cards showed 5 and 21. The sources were different tables, and one of them was wrong.

- The sidebar read `usage_ledger`, the reservation log the limiter counts, covering the whole day.
- The pool card read `quota_buckets.used`, which was seeded when the bucket was created from
  `provider_attempts`. The attempt log only starts at 08:52 today, so every request before that was
  invisible: OpenRouter had 38 reservations and the bucket said 5.

Fixed in two places. `reserveBucket` now seeds a new request bucket from `usage_ledger` within its own
window (tokens still seed from `provider_attempts`, the only table with per-call token usage), and
migration `0036_request_bucket_from_ledger.sql` reconciled the existing buckets with
`used = max(used, ledger count)`. After it ran, read back from D1: OpenRouter 38 of 50, Gemini 69.

Verified live afterwards: the sidebar now reads "Requests today (our reservation log)" with OpenRouter
38 / 50, Gemini 69, FreeModel 168, Cloudflare 4, and the cards read "38 / 50 requests this day" and
"69 / unknown cap requests this day". The labels now say what is counted.

## Bidi footnote

The English footnote under the cards rendered its final full stop at the start of the line in Arabic
mode. Every English line on the page now sits in its own LTR isolation (page subtitle, pool heading,
card bodies, accounting panel and its note, the explanation block, the ledger heading and cards, the
recent-calls table), and the live page reads "These are this application's own consumption against
internal safety caps, not the provider's meter." with the full stop where it belongs.
