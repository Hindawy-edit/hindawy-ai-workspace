# HINDAWY AI WORKSPACE - Instinct edition

## Final delivery report (Phase 6)

Live application: private deployment on the owner's Cloudflare account (URL withheld)
Repository: `hindawy-ai-workspace-instinct` (private working repository), branch `repair/master-order-1`, 85 commits,
220 files changed against `main` (+21,350 / -1,661).
Deployed worker: `584e8a27-3933-4d47-9449-4b3cc2ffe202`, built from commit `7092eee`.
Pull request #1 is untouched and nothing was pushed to `main`.

Reading rule for this document: every claim names the evidence behind it. Where a claim is proven only
by unit test, or not proven at all, that is said in the same sentence. Nothing here is labelled
production-ready because tests pass.

---

# Part A - Handoff (the ten items the assignment asks for)

## 1. Repository and components reused (item 1)

The existing repository was upgraded in place, not rebuilt. Reused unchanged in shape: the Hono worker
and its route modules, the D1 schema and its migration chain, the React/Vite single-page app with its
design system, the role-based agent model, the provider adapters, the quota ledger, the activity log
and the run pipeline. The change order replaced routing policy, quota enforcement, accounting and the
Usage surface; it did not replace the application.

## 2. Files changed and migrations added (item 2)

220 files changed against `main`. 33 migrations were added on this branch:

`0005` seed Gemini models, `0006` model access policy, `0007` canonical endpoints, `0008` roster v2
(Qwen, GLM), `0009` Qwen endpoint findings, `0010` video/visual agents, `0011` agent output budgets,
`0012` lifecycle states, `0013` endpoint circuit, `0014` benchmarks, `0015` login attempts, `0016`
vision agent provider, `0017` enable review, `0018` benchmark cases and quota, `0019` FreeModel
provider and attempts, `0020` enable FreeModel and role routes, `0021` FreeModel shared quota billing,
`0022` pool semaphore and activity log, `0023` visual chain Gemini second, `0024` pool slot registry,
`0025` Gemini Flash vision endpoint, `0026` prompt section accounting, `0027` prompt other and estimate,
`0028` usage raw, `0029` usage normalization, `0030` role chains (Phase 2), `0031` quota pools, `0032`
provider quota blocks, `0033` run attempt counter, `0034` endpoint recovery, `0035` pool backfill,
`0036` request buckets from the reservation ledger.

All were applied to the deployed database and read back. Note for the next operator: on the deployed
database they are applied with `wrangler d1 execute --file`, not `wrangler d1 migrations apply`,
because the remote `d1_migrations` table only records up to `0017`; `apply` would replay `0018` onward
and fail on a duplicate column. This is in `docs/KNOWN_LIMITATIONS.md`.

Current deployed counts, read from D1: 45 endpoint rows, 28 canonical models, 12 agent rows, 186
`provider_attempts` rows, 373 `usage_ledger` rows.

## 3. Final logical agent roster and roles (item 3)

Read from the deployed `agents` table:

| Agent | Role |
| --- | --- |
| Chief Planner | Orchestrator |
| Creative Researcher | Research |
| General Researcher | Research |
| Execution Agent | Execution |
| Quality Evaluator | Scoring |
| Independent Reviewer | Review |
| Final Synthesizer | Synthesis |
| Nemotron 3.5 Super VL - Vision & OCR Reviewer | Visual review |
| Nemotron 3.5 Super VL - Visual & Keyframe Analyst | Visual, keyframe and design analysis |
| Nemotron 3 Nano Omni - Audio & Temporal Analyst | Short-video, audio and temporal evidence |
| Qwen3.8-27B - Multilingual & Multimodal QA | QA review |
| Qwen3.8-Omni-Flash - Full-Video Analyst | Full-video and long-form multimodal |

Each agent keeps its own identity, prompt, task scope and status. The canonical model list (19 models)
and the role each one serves is in the handoff report, section 4.

## 4. Gemma 4 deactivation (item 4)

Gemma 4 was removed from the active QA slot and replaced by two distinct agents (Qwen3.8-27B for
multilingual and multimodal QA, GLM-4.6V-Flash for independent vision/OCR/UI review), per migration
`0008_roster_v2_qwen_glm.sql`. Historical rows were not deleted: the roster change inserts and updates
lifecycle state, so old agent runs and their outputs still resolve. The Gemma 4 endpoints remain
registered as `UNVERIFIED` rather than deleted, with the reason recorded (upstream 429 on the live
probe).

## 5. Endpoints: what is live-qualified, what is not (item 5)

Verification status as of the handoff probe (2026-12-06), recorded in the handoff report, section 5:

- **Verified live and routable (10):** Gemini 3.5 Flash Lite (`gemini-3.5-flash-lite`, Google AI
  Studio free tier); on OpenRouter `nvidia/nemotron-3-ultra-550b-a55b:free`,
  `baidu/ernie-5.5-flash-preview:free`, `nvidia/nemotron-3.5-super-vl:free`,
  `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free`, `nvidia/nemotron-3.5-lightning:free`,
  `particle-ai/particle-1:free`; on Groq `openai/gpt-oss-120b`, `openai/gpt-oss-20b`,
  `qwen/qwen3.8-27b`.
- **Added after that probe and exercised live since:** the FreeModel endpoints (migrations `0019`-`0021`).
  `ep_fm_gpt62_astra`, `ep_fm_claude_haiku55` and `ep_fm_deepseek_v41` are the endpoints actually
  answering work today; the Phase 2 and Phase 4 evidence names them per run.
- **Registered, not enabled:** everything in the handoff report's second table - Gemini 4 Hydrogen (no
  proven entitlement), Gemini 3 Flash preview (never probed), Gemma 4 on OpenRouter and NVIDIA NIM
  (429 or no account), Perplexity Decider (wrong contract), ERNIE via Baidu Qianfan and Particle direct
  (no accounts), Cloudflare Workers AI models (no account token), the embed and rerank models
  (non-chat).
- **Paid and unreachable:** the non-`:free` Nemotron 3 Ultra variant on OpenRouter is `PAID_LOCKED`.

## 6. Independent versus shared quota pools (item 6)

Shared, per provider account, and therefore not additive capacity:

- **FreeModel** - one 30-day token cycle shared by every FreeModel model.
- **OpenRouter** - one account bucket shared by all `:free` variants (20 rpm, 50 rpd, internal soft
  stop 35).
- **Groq** - one account (30 rpm, 1000 rpd, token caps binding first).
- **Cloudflare Workers AI** - one daily Neuron allowance, counted in units, not requests.
- **Gemini** - Google AI Studio free tier per project; no published generic daily number, so the daily
  bucket is track-only and per-minute limits are enforced.

Independent pools that are *not* available today: NVIDIA NIM, Baidu Qianfan, Particle direct, Google
Cloud. Real capacity is therefore a small number of shared pools, not one pool per model.

## 7. `PAID_LOCKED` and `UNVERIFIED`, and why (item 7)

- `PAID_LOCKED`: priced endpoints, and any endpoint whose cost class is unknown. They are unreachable
  by design; the operator API refuses to mark a priced endpoint free (`paid_endpoint_locked`).
- `UNVERIFIED`: a catalogue listing is not proof of a free entitlement. An endpoint stays here until a
  real account-level call proves it. The exact reason per endpoint (429, no account, wrong contract,
  never probed) is in the handoff report, section 5.

## 8. Live probe outcomes (item 8)

Recorded latencies from the app's own test route: Gemini text 736 ms, json 424 ms; OpenRouter 1050,
490, 708, 561, 1020 and 3262 ms; Groq 501, 232 and 54 ms. The visual chain head (Gemini 3.5 Flash Lite)
returned 503 on every attempt during Phase 2, which is why no live image answer was produced then; it
was produced later in Phase 4 (see section B1's sibling evidence: run `run_01M9859D0HTQ5S8NP352TQ5S8N`
returned a real Arabic description of the attached image from `gemini-3.5-flash-lite`).

## 9. Tests, type checks, lint and build, with actual results (item 9)

| Command | Result |
| --- | --- |
| `npm run typecheck` | Pass, both tsconfigs clean |
| `npm run lint` | Pass (after repairing 5 `no-undef` errors in a script) |
| `npx vitest run` | 455 passed, 4 skipped, 0 failed (47 files) |
| `node scripts/e2e.mjs` | 56 passed, 0 failed, against `wrangler dev --var PROVIDER_MODE:mock` |
| `npm run build` | Pass; deploy verified by grepping the live script for the change |

## 10. Manual setup a reader must complete (item 10)

- Provider credentials live in the worker's secrets, never in the repository, the database, logs or
  this report. Anyone redeploying must set them again in Cloudflare.
- The login passcode and the vault entries are the owner's; they are not reproduced here.
- Nothing in this build asks the owner to paste a secret into chat.

---

# Part B - The six answers Phase 6 asks for

## B1. Token accounting

**Canonical source.** `provider_attempts` is the single source for attempt-level token accounting: one
row per provider attempt, including failed ones. `usage_ledger` holds reservations and their
settlement. `agent_runs` holds logical agent execution and its latest successful usage. The three are
never summed together, and no SQL in the repository sums tokens across tables.

**Four-request verification: BLOCKED, and honestly so.** Four real FreeModel gateway calls on
2026-12-07 were captured with their gateway request ids (`chatcmpl-af204ab0...`, `chatcmpl-3e47c43b...`,
`chatcmpl-43010353...`, `chatcmpl-1db7c790...`), each with prompt, completion and total tokens and the
raw usage object. The provider-side fields for those requests are **not available**: the gateway
exposes no usage or request-log API (five read-only GETs returned 404) and its dashboard is login-only
with no saved session. Every comparable field is therefore recorded as "not comparable", not as a
match and not as zero. The assignment says this case must be BLOCKED rather than PASS, and it is.

What was proven instead, and its limit: two identical direct gateway calls moved
`x-ratelimit-remaining-tokens` from 613,361 to 613,262 - a fall of exactly 99, which was the second
call's own `usage.total_tokens`. That supports the counting mechanism. It is a per-minute rate-limit
bucket, not a billing ledger, and it does not substitute for per-request records.

**The 113K versus ~209K question.** Our two figures are each exactly reproducible from `usage_ledger`
for `claude-haiku-5.5`, and they cover different windows, so they were never the same number:
208,857 tokens for the 09:00Z hour (25 rows) and 184,970 for the last 25 rows before 11:00Z, which
straddles two hours. Adding them would be double counting. The provider-side ~113K cannot be
reconciled because the provider side has no request-level data available here. The closest of our
windows is the 10:00Z hour at 114,605, within 1.5% of 113K; that is a **hypothesis, not a finding**,
and it needs the dashboard's stated scope to be checked rather than assumed.

**Unresolved upstream limitation.** Without a provider-side request log, no app can prove its numbers
match a vendor's billing. This build captures the provider's request id and the raw usage object on
every attempt so a future match is possible by id.

## B2. Role fallback

Final chains (Phase 2), each a fixed ordered list read from `role_routes`, never a registry-wide
search:

| Role | Chain |
| --- | --- |
| planner | astra, gemini_lite, nemotron_ultra |
| research | gemini_lite, nemotron_lightning, particle1 |
| coding | gemini_lite, nemotron_lightning, particle1 |
| synthesis | claude_haiku55, astra, gemini_lite, nemotron_ultra |
| visual | gemini_lite, super_vl |
| review | claude_haiku55, astra, gemini_lite, nemotron_ultra |
| classification | gpt6_luna, nemotron_lightning, gemini_lite |
| video | empty, reported unsupported |
| audio | empty, reported unsupported |

A transition inside a chain is **model-level** when the endpoint failed as a model (404, model
withdrawn): the provider keeps its place and its next model can answer. It is **provider-level** when
the failure is a quota answer (402/quota) or a rate limit (429): the whole provider account is excluded
for the rest of the call, because every model on it draws on the same allowance. That distinction is
tested (Phase 5 scenarios) and encoded in `classifyRouteFailure`.

Live-qualified versus unverified is answered in Part A, item 5.

## B3. Quota policy

- **Provider-level caps** in `quota_buckets(provider, metric, window, window_key, used, reserved, cap)`.
  FreeModel 850,000 tokens per 30-day cycle with ordinary work stopping at 722,500; OpenRouter 35/day
  soft and 50/day hard; Cloudflare 7,500 Neurons/day; Tavily 33 credits/day and 1,000/month; Gemini
  per-minute enforced, daily track-only because the provider publishes no number.
- **Atomic reservation**: a conditional `UPDATE ... WHERE used + reserved + ? <= cap`; zero rows
  affected is a rejection, which releases anything already taken for that call and writes no ledger
  row. Proven by test: 20 concurrent 100,000-token reservations against 850,000 land exactly 8
  successes and a pool at 800,000.
- **Token and unit enforcement**: the call reserves the prompt estimate plus the output allowance, and
  providers with unit pools (Neurons, credits) reserve units. Settlement replaces the reservation with
  the provider's reported tokens, once only (`settled_at` guard).
- **Circuit breaker**: a hard quota answer records `provider_quota_blocks` and `providerCapacity`
  reports that provider exhausted, so every model on it is skipped instead of rediscovered call by
  call. A rate limit is not recorded; it only steers the current call. The Phase 2 amendment also
  proves that a cooldown expiry or a successful probe cannot lift a `provider_quota_block` (unit test).
- **Zero spend**: `maxSpendUsd = 0`, no paid fallback, `assertZeroSpendRoute` refuses paid, trial,
  unknown or unverified classes and rows with no registry entry immediately before dispatch. Proven by
  test; no paid endpoint was ever called.

## B4. Usage UI

- **Provider pools**: one card per provider account and window, with used, remaining (only when
  knowable), limit type, reset window, state, and a plain statement that these are this application's
  own counts against internal caps, not the provider's meter. FreeModel shows `790,355 / 850,000` with
  a separate soft-stop marker at 722,500; OpenRouter `38 / 50` with a soft stop at 35; Gemini `69 /
  unknown cap` and says the provider publishes no figure.
- **Token accounting**: attempts, succeeded, failed, prompt, completion, total, provider-reported,
  estimated and unknown, from `provider_attempts` only, with five filters (period, provider, model,
  status, usage source). Proven through the interface: unfiltered 186 attempts / 866,354 tokens;
  provider=openrouter 5 / 30,672; plus status=failed 2 / 0.
- **Per-run attempt timeline**: one row per provider call with the endpoint and model that actually
  answered, attempt number, status, latency, prompt and completion tokens, usage source, failover
  reason and error class, collapsed by default, no prompts or raw responses.
- **Exhaustion messages** in Arabic and English, naming the provider and the endpoint the work moved
  to, with a retry only when retrying cannot duplicate completed work.
- **RTL/LTR and mobile**: verified at 1440x900, 390x844 and 390x500 with the Arabic toggle on;
  `dir="rtl"`, no horizontal overflow (390 = 390), technical identifiers and numbers kept LTR so
  `790,355 / 850,000` never renders reversed. Screenshots accompany the Phase 4 report.

## B5. Tests

| Group | Command | Tests | Passed | Failed | Skipped |
| --- | --- | --- | --- | --- | --- |
| Type check | `npm run typecheck` | - | pass | 0 | 0 |
| Lint | `npm run lint` | - | pass | 0 | 0 |
| Unit and integration (vitest) | `npx vitest run` | 459 | 455 | 0 | 4 |
| End-to-end HTTP against a real local Workers runtime | `node scripts/e2e.mjs` | 56 | 56 | 0 | 0 |
| Build | `npm run build` | - | pass | 0 | 0 |

The 4 skipped tests are `tests/unit/live_source_probe.test.ts`, four live-network probes of real pages,
skipped unless `RUN_LIVE=1`. They are deliberate and documented in the file; nothing was removed or
weakened to make the suite green.

## B6. Remaining risks and limitations

1. **Provider-side billing is unverifiable.** No provider-side request log exists here, so the
   four-request field-by-field comparison is BLOCKED, not passed. The 113K versus ~209K gap is
   explained only as a window difference plus a stated hypothesis.
2. **The Arabic quota wording is proven by unit test only.** No live provider was exhausted during this
   work and none was driven to exhaustion to demonstrate the message.
3. **Provider-wide exhaustion and the zero-spend refusal are proven by test only.** Neither was
   triggered against a live provider, by design.
4. **FreeModel is at 91% of its cycle cap** (790,355 of 850,000) and refuses ordinary work at its soft
   stop. That is why the page shows it as exhausted rather than healthy, and why further live probes
   should use Gemini.
5. **Remote migrations go through `d1 execute --file`.** The remote bookkeeping table stops at `0017`,
   so `wrangler d1 migrations apply` would replay old migrations and fail.
6. **Physical iPhone keyboard behaviour is unverified.** The mobile layout was checked in a desktop
   browser at phone viewport sizes; that is not the same test, and this report does not claim it.
7. **Controlled live verification (Change 5.3) has not run.** It awaits explicit authorization.
8. **Attempt numbers are per agent**, so two agents in one run can both show attempt #1.
9. **The visual chain is thin.** It has two endpoints, and the head was returning 503 for a period;
   when both are unavailable a visual task reports itself unsupported rather than silently degrading.
10. **Passing tests are not production readiness.** The gates in Phases 1-5 passed on the evidence
    above, with the four-request comparison explicitly BLOCKED and the live-verification step unrun.
