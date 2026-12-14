# FreeModel quota report

Everything here was measured against the live gateway on 2026-12-07. Nothing is copied from the provider's marketing copy.

## Who the provider is

| Fact | Value |
| --- | --- |
| Base URL | `https://api.freemodel.in/v1` (OpenAI-compatible) |
| Domain registration | 2026-10-01, GoDaddy, registrant redacted, IN (via `rdap.org/domain/freemodel.in`) |
| Operator | unnamed; the site names no company, no upstream vendors and no support contact |
| Plan | free tier only, no card on file |
| Verdict | a reseller gateway, **not** a verified first-party provider |

The app treats FreeModel as one more free endpoint, not as a trusted source of model identity. Its own model ids (`deepseek-v4.1-flash-1017`, `claude-haiku-5.5`, `gpt-6.2-astra`, `gpt-6-luna`) are catalogue names on the gateway; they are not evidence of which upstream vendor actually served a call.

## Catalogue, as returned by `GET /v1/models`

`claude-haiku-5.5`, `gpt-6.2-astra`, `gpt-6-luna`, `grok-4.7`, `glm-5.3-flash`, `deepseek-v4.1-flash-1017`.

Four are qualified and routed. `grok-4.7` and `glm-5.3-flash` stay reserves: they have not passed the Arabic gates and are not in any chain.

## Quota, as reported in response headers

| Header | Value | Meaning |
| --- | --- | --- |
| `x-ratelimit-limit` | 60 | requests per minute |
| `x-ratelimit-remaining` | observed 47-48 after probes | live remaining |
| `x-ratelimit-limit-tokens` | 1,000,000 | tokens per minute or per day as the gateway counts them |
| `x-ratelimit-remaining-tokens` | observed ~996,600 | live remaining |

The gateway does not publish a per-day call cap in the headers or in `/docs/free-plan`. What it does state, and what the app enforces, is 1,000,000 tokens per 30-day cycle across all endpoints, 30 requests/minute (the live header reported 60, so the internal cap is the stricter one), 400K tokens/minute, 3 concurrent, and about 128K prompt tokens per request. `src/worker/quota.ts` holds those numbers; `src/worker/routing/pool.ts` enforces the 3-concurrent part as a shared semaphore in front of every call.

## What the app spends

| Provider | Calls today (2026-12-07, `usage_ledger`) | Soft cap | Hard cap |
| --- | --- | --- | --- |
| freemodel | 43 | 30 requests/min internal, no daily call cap | 1,000,000 tokens per 30-day cycle |
| openrouter | 38 | 35 | 50 |
| gemini | 51 | — | — |
| cloudflare | 4 | — | — |

OpenRouter is over its soft cap today, which is why the visual role has no eligible endpoint right now. That spend came from acceptance tests, not from the owner's usage.

## Shared account pool

FreeModel is registered as one provider with one shared pool (`quota_pool = pool_freemodel_free`). Four endpoints on one account means the account's rate limit is shared by all four models, so the pool semaphore (3 interactive + 2 background) sits in front of every call regardless of which FreeModel model is chosen.

## Risks recorded

1. The gateway can change its catalogue without notice; a retired slug surfaces as class `G_model_unavailable` and the endpoint leaves routing.
2. The gateway's model names do not prove the upstream vendor, so a quality result is a result for "whatever FreeModel served under that name today".
3. No SLA, no status page, no named operator. A FreeModel outage degrades the app to the OpenRouter and Gemini chains.
4. Zero spend is structural: `maxSpendUsd = 0`, `allowPaidModels = false`, and only free billing statuses are eligible. No call in this report cost anything.
