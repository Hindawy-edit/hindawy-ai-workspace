# Changelog

## 2026-12-07 - Gemini usage recording and Agent Studio badge repairs

### Fixed

- Gemini attempts were written as `tokens_prompt 0` / `tokens_completion 0` with `usage_source`
  "estimated" while the provider's real counts sat unread in `usage_raw`: the normalizer only read
  OpenAI-shaped usage keys. It now also reads Gemini's own `promptTokenCount`,
  `candidatesTokenCount` and `totalTokenCount`, and an attempt takes the adapter's numbers when the
  raw object cannot be read, so a readable answer is never overwritten with zeros. Migration `0037`
  repairs the 14 rows already written (36,660 prompt and 5,198 completion tokens recovered).
- Usage panel: the unknown-usage figure now says how it splits, between attempts that recorded no usage at
  all and attempts whose token counts were recorded without a source. Those legacy rows stay unlabelled;
  the caption states that their tokens are inside the totals but are not provider-reported measurements.
- Agent Studio showed an agent's assigned provider and model as a single badge, which read as what
  the agent runs on. The badge is now labelled "assigned", and `GET /api/agents` returns
  `last_answer`, the endpoint that answered the agent's most recent successful call, shown beside it.

## Unreleased - quota-aware multi-provider routing

Two owner change orders (mid-flight model strategy, then the final model team order), implemented as
additive work on the existing build.

### Added

- Canonical model registry (`canonical_models`) plus provider endpoints (`model_endpoints`): one model
  identity, many provider endpoints, endpoint-level modalities, quota fields, data-use policy and a
  credential *reference* only.
- Provider adapters for Groq, Cloudflare Workers AI and an isolated `nvidia_nim_trial` provider that is
  refused in production.
- Billing status model (`free_active`, `free_trial`, `free_quota_exhausted`, `paid_locked`,
  `unverified`, `deprecated`) enforced server-side.
- Account-scoped quota buckets: one spent OpenRouter bucket blocks every OpenRouter endpoint.
- Internal soft caps: OpenRouter 35/day with 15 reserved, Groq 700/day and 6000 tpm / 150000 tpd,
  Cloudflare 7500 Neurons/day.
- Hydrogen supervisor budget: 0 calls for trivial work, 1 in auto, 2 in full, hard maximum 2.
- Model Team page: canonical cards with endpoint rows, per-endpoint test and enable controls, provider
  account quotas, Hydrogen budget panel, provider data-use panel, and a visible
  "Automatic paid calls: OFF" state.
- API: `GET /api/model-team`, `PATCH /api/model-team/endpoints/:id`,
  `POST /api/model-team/endpoints/:id/test`, `GET/PATCH /api/settings`.
- Migrations `0005` (Gemini free models), `0006` (access policy columns and provider rows),
  `0007` (canonical models, endpoints, workspace settings, agent canonical mapping).
- Workspace setting recording the owner's provider data-processing consent, granted by him in
  conversation on 2026-12-06 20:46 EET.

### Verified live

Seven endpoints promoted to `free_active` by real calls through the app: Gemini 3.5 Flash Lite and six
OpenRouter free variants (Nemotron 3 Ultra, ERNIE 5.5 Flash, Nemotron 3.5 Super VL, Nemotron 3 Nano
Omni, Nemotron 3.5 Lightning, Particle-1).

### Fixed

- Reasoning models returned an empty completion at a small `max_tokens`; the adapter now reports
  "reasoning but no content" and the endpoint test allows 256 tokens.
- The endpoint mapper overwrote parsed modality arrays with raw JSON strings, which blanked the Model
  Team page.
- Two end-to-end assertions assumed no provider key was configured; they now assert the reported flags
  match reality.

## 1.0.0

First working build: worker API, pipeline, provider adapters, D1 schema, web shell and workspace.
