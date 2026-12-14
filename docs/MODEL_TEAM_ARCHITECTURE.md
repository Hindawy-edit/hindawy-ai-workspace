# Model team architecture

How a user message becomes a set of provider calls, which account pays for them, and what happens when one of them cannot serve the call.

## Layers

| Layer | Table / module | Holds |
| --- | --- | --- |
| Provider | `providers` | One row per upstream account: `freemodel`, `openrouter`, `gemini`, `cloudflare`, `mock` |
| Canonical model | `canonical_models` | The model as the app thinks of it (`cm_fm_deepseek_v41`, `cm_super_vl`, …) with a lifecycle status |
| Endpoint | `model_endpoints` | One provider's serving of one canonical model: `provider_model_id`, `billing_status`, `enabled`, `health_status`, `input_modalities`, `consecutive_failures` |
| Role | `role_routes` | An ordered chain of canonical model ids for a job: planner, research, coding, review, synthesis, classification, visual, video, audio |
| Pool | `pool_slots` | The shared concurrency semaphore, 3 interactive and 2 background slots across every provider |

A call never names a model. It names a **role**; `resolveRoleRoute()` in `src/worker/routing/roles.ts` picks the endpoint.

## Resolution order

1. `roleForModalities(agent.input_modalities, agent.role)` — video, audio and image input decide the role before the agent's title does, so an image task can never land on a text role.
2. `loadRoleRoute()` loads the chain and every endpoint registered for its models, then `resolveRoleRoute()` walks the chain in order.
3. Within one model, endpoints are ordered by measured latency (`agent_runs.latency_ms` average), with registry order as the tiebreak.
4. An endpoint is eligible only when all of these hold: `enabled = 1`, provider daily capacity not spent, `billing_status` in the free set, model not RETIRED or PAUSED, circuit not open, and every required input modality present.
5. If nothing on the chain is eligible the call fails with `no_capable_model` and the message names the role and says nothing was sent outside the chain. There is no silent fallback to the old selector.

## The free-only gate

`billing_status` must be one of `free`, `free_active`, `free_shared_quota`, `free_trial`, and the model's prompt and completion prices must be zero. A paid or unverified status is never eligible, whatever its price. `maxSpendUsd` stays 0 and `allowPaidModels` stays false; there is no billing upgrade path in the code.

## Shared pool semaphore

`src/worker/routing/pool.ts`. Every provider call takes a slot before it reserves quota and releases it in every exit path (success, provider error, quota refusal). The registry is a fixed table (`pool_slot_registry`, seeded with 3 interactive and 2 background slots by migration 0024); admission is one conditional `UPDATE … RETURNING` that only claims a slot whose lease is free or expired, so two calls can never both take the last slot. Release is matched on `lease_id`, so a request that overran its lease cannot free a slot that now belongs to another call. Leases last 180 seconds. When the lane is full the call waits briefly, then fails with `pool_saturated` and sends nothing.

Proven against real D1 (2026-12-07): 20 concurrent probe requests per lane — interactive admitted 3, refused 17 with `pool_saturated`, max concurrent holders 3; background admitted 2, refused 18, max concurrent holders 2; all leases released afterwards.



## Error classes

`src/worker/providers/error_classes.ts` maps a failure to a class, and the class decides the action. The message text no longer decides anything by itself.

| Class | Trigger | Retry same endpoint | Switch provider | Counts for circuit | Leaves routing |
| --- | --- | --- | --- | --- | --- |
| A_auth | 401, 403, invalid key | no | yes | no | no |
| B_quota | 402, quota, daily free limit | no | yes | no | no |
| C_rate_limit | 429, per-minute limit | yes | yes | no | no |
| D_timeout | 408, 504, timeout | yes | yes | yes | no |
| E_bad_request | 400, 422, schema | no | no | no | no |
| F_provider_5xx | 500, 502, 503, 529 | yes | yes | yes | no |
| G_model_unavailable | 404, retired slug | no | yes | no | yes |
| H_unknown | anything else | yes | no | yes | no |

Reasoning-without-content is handled separately: it is not a failure class, it doubles the token budget and retries the same endpoint.

## Failover

`callAgent` (`src/worker/agents/call.ts`) runs up to `agent.retries + 1` attempts and at most three route switches. A quota, rate-limit, auth or unavailable-model answer excludes that endpoint and re-resolves the route, so the same call continues on the next eligible provider instead of failing the task. A route switch does not consume an attempt. The adapter is created per attempt, so a switch changes the network destination as well as the badge.

## Attempt history and activity log

- `provider_attempts`: one row per attempt with `provider`, `model_id`, `endpoint_id`, `quota_pool`, `http_status`, `provider_error_code`, `error_class`, `retry_decision`, `failover_reason` (which names the provider the call came from), latency and tokens.
- `provider_activity_log`: an ordered trail per call — `primary_selected`, `primary_failed` or `provider_exhausted`, `backup_selected`, `backup_completed`. Written by `src/worker/observability/activity.ts`, which never fails a call.

Reading the activity log in order tells the whole story: `Primary → Failed/Exhausted → Backup selected → Backup completed`.

## What is not built

- Audio routing is empty on purpose: no free audio endpoint is qualified, so an audio call is refused rather than sent to a text model.
- Vision runs on OpenRouter only (see `ROLE_FALLBACK_MATRIX.md`), because every qualified FreeModel model is text-only.
