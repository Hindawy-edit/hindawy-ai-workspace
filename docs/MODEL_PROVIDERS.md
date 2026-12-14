# Models and providers

Two levels, deliberately separate:

- **Canonical model** (`canonical_models`) - one identity per model: publisher, family, role tags,
  modalities, context window, terms URL.
- **Provider endpoint** (`model_endpoints`) - one row per provider that serves that model, with its own
  exact model id, protocol, modalities, quota fields, data-use policy, billing status and priority.

One model can therefore be served by several providers without becoming several agent cards. The
router prefers the agent's own canonical model, then the rest of the team, and never selects an
endpoint whose free entitlement is not verified.

## Adapters

| Provider | Protocol | Notes |
| --- | --- | --- |
| `gemini` | Google Generative Language `generateContent` | Free tier; prompts may be used to improve Google products |
| `openrouter` | OpenAI-compatible chat completions | `:free` variants only; one shared account quota |
| `groq` | OpenAI-compatible | Free tier; token caps bind before request caps |
| `cloudflare` | Workers AI | Shared daily Neuron allowance, tracked as units not requests |
| `nvidia_nim_trial` | OpenAI-compatible | Trial only; blocked from production routing in code |
| `mock` | deterministic fixtures | No network, no key, labelled as fixture everywhere |

## Billing status (change order section 3)

`free_active`, `free_trial`, `free_quota_exhausted`, `paid_locked`, `unverified`, `deprecated`.

Enforced server-side, not only in the UI:

- `paid_locked` can never be selected, even if an operator enables it.
- `unverified` can never be selected: a catalogue listing is not proof of a free entitlement.
- `free_trial` is refused whenever `ENVIRONMENT=production`.
- An operator cannot mark a priced endpoint `free_active` (API returns `paid_endpoint_locked`).
- When every free endpoint is spent the call fails with `quota_exhausted`. Nothing falls back to paid.

## Live verification, 6 December 2026

Promoted to `free_active` only by a real call through the app
(`POST /api/model-team/endpoints/<id>/test`):

| Endpoint | Provider model id | Result |
| --- | --- | --- |
| ep_gemini_flash_lite | `gemini-3.5-flash-lite` | text + json passed (736ms / 424ms) |
| ep_or_ultra | `nvidia/nemotron-3-ultra-550b-a55b:free` | passed, 1050ms |
| ep_or_ernie | `baidu/ernie-5.5-flash-preview:free` | passed, 490ms |
| ep_or_supervl | `nvidia/nemotron-3.5-super-vl:free` | passed, 708ms |
| ep_or_nano_omni | `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` | passed, 561ms |
| ep_or_lightning | `nvidia/nemotron-3.5-lightning:free` | passed, 1020ms |
| ep_or_particle1 | `particle-ai/particle-1:free` | passed, 3262ms |

Recorded failures, left unroutable:

- `google/gemma-4-26b-a4b-it:free` and `google/gemma-4-31b:free` - upstream 429 "Provider returned
  error" on the day. Not proven free-and-working, so not enabled.
- `perplexity/pplx-decider-v1.3:free` and its flash variant - 400 "is a decisions model and cannot be
  used" on chat completions. They need their own decisions contract; the router already refuses them
  for chat.
- Every Groq, Cloudflare Workers AI and NVIDIA NIM endpoint - no credential, so `unverified`.

## Quota accounting

- OpenRouter free variants share one account bucket: 20 rpm, 50 rpd, internal soft cap 35/day with the
  last 15 reserved for critical calls. One spent bucket blocks every OpenRouter endpoint.
- Groq: 30 rpm, 1000 rpd, internal 700 rpd; tokens 8000 tpm / 200000 tpd, internal 6000 / 150000.
- Cloudflare Workers AI: 7500 Neurons/day internal cap against a 10000/day allocation.
- Gemini: no invented daily number. Usage is counted locally and the UI says the limit is project
  specific.
- NVIDIA NIM: no published universal limit, trial only.

## Hydrogen budget

`gemini-4-hydrogen` is the strategic supervisor, not the workforce:

- 0 calls for trivial tasks, 1 in auto mode, 2 in full mode for complex or critical runs, hard maximum 2.
- Enforced by `assertHydrogenBudget` before any Hydrogen call; going over returns
  `hydrogen_budget_exceeded`.
- Registered with `access_class = unknown` until a real account-level call proves it, so it is
  currently unroutable by design.

## Adding a provider

Implement `ProviderAdapter` (`id`, `isConfigured`, `listModels`, `chat`), register it in
`getProvider`, add its documented limits to `PROVIDER_LIMITS`, then add canonical models and endpoints
with `billing_status = 'unverified'` and promote them only through a live endpoint test.
