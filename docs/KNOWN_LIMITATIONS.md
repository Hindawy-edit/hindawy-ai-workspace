# Known limitations

Honest list of what this build does not do or does not prove. Nothing here is claimed as working.

## Deployment state, 7 December 2026

- Deployed and live on the owner's own Cloudflare account (Worker `hindawy-ai-workspace`,
  Workflow `hindawy-run-workflow`, passcode sign-in). The deployment URL is private and is not
  published in this repository.
- D1 database `hindawy-ai-workspace` on that account, 15 migrations applied;
  the deployed schema and a database built from the migration files agree column for column
  (424 columns each, no differences). See `docs/DATABASE_MIGRATION_REPORT.md`.
- Object storage runs through the KV namespace bound as `UPLOADS`.
- R2 is still not enabled on the account (enabling it asks for billing details), so the build uses KV
  for stored files. The R2 code path exists and is exercised by unit tests with a fake bucket, but it
  has never run against a real R2 bucket.

## Multimodal limits (7 December 2026)

- **Images are transmitted, nothing else is.** A ready image attachment is read from storage, checked
  (ready, jpeg/png/webp/gif, not empty, at most 4 MB, at most 4 files) and sent to an agent whose
  model accepts image input as a `data:` URL content part. Anything else is refused with a reason that
  reaches the prompt and the log, and the agent is told it did not receive those bytes.
- **Video and audio are not transmitted at all.** There is no frame sampling, no transcription and no
  chunked upload path in the Worker, so a video or audio attachment never reaches a model. The
  recorded media limits (`enforceMediaLimits`) are now evaluated per agent and written into the task
  prompt, so an image-only model is told on the record that it cannot take the file. `planChunks` and
  `applyChunkOffset` are unit tested but still have no caller in the run path.
- **Video and audio agents stay disabled.** `qwen_omni_full_video` is disabled: its provider returned
  HTTP 402 for both video and audio. No free endpoint with verified video or audio input exists in
  this deployment, so nothing is bound to those roles.
- **Arabic OCR through a vision model is verified; Arabic speech is not.** No speech model is bound.

## Schema and migrations

- The deployed database's migration bookkeeping stopped at `0012` while the `0013` and `0014` objects
  already existed there, so `wrangler d1 migrations apply --remote` failed with
  `duplicate column name: consecutive_failures`. It was reconciled by recording the applied files in
  `d1_migrations` only, after verifying every object and seed row they create. Nothing was dropped,
  recreated or altered. Details and the rollback statement: `docs/DATABASE_MIGRATION_REPORT.md`.
- There is no automated schema-drift check in CI. The local-versus-deployed comparison was run by hand.
- `0013_endpoint_circuit.sql` uses `ALTER TABLE ... ADD COLUMN`, which SQLite cannot re-run; that file
  must be applied through `wrangler d1 migrations apply`, never by hand.

## Provider coverage

- **Verified live:** Gemini `gemini-3.5-flash-lite`, and six OpenRouter `:free` endpoints (Nemotron 3
  Ultra, ERNIE 5.5 Flash, Nemotron 3.5 Super VL, Nemotron 3 Nano Omni, Nemotron 3.5 Lightning,
  Particle-1). Each was promoted to `free_active` by a real call through the app on 2026-12-06.
- **Groq:** the free account now exists on the owner's Google identity, but no API key could be created
  because the key dialog's Cloudflare Turnstile failed on this browser profile. No Groq endpoint is
  verified and none is routed.
- **NVIDIA NIM trial:** not created. Blocked behind the same Google verification and key flow; also
  trial-only by the provider's terms, so it is refused in production by design.
- **Cloudflare Workers AI:** no account token, so every `@cf/...` endpoint stays `unverified`. Nothing
  was marked free on the strength of a catalogue listing.
- **Gemma 4 26B / 31B through OpenRouter:** upstream 429 on the day; left unverified.
- **Perplexity Decider:** the decisions/extractions contract is not wired. The endpoints exist with
  protocol `openrouter-decisions` and the router refuses them for chat, so they cannot be misused.
- **Tavily:** live search and live source verification are still untested - no key was configured.
- **`gemini-4-hydrogen`:** registered but `access_class = unknown`, so the router cannot select it
  until a real account-level call proves the entitlement.

## Behaviour worth knowing

- In mock mode every model output is fixture text, labelled as such in the UI and in storage.
- Event frames can arrive out of order when a live broadcast interleaves with a replay; each frame
  carries a per-run `sequence_id` and the client sorts and de-duplicates by it.
- Image generation is not implemented. The workspace analyses and directs; it does not produce images.
- Browser Rendering page capture is not enabled (`capture_page` returns `available: false`).
- The production Workflow orchestrator compiles and is wired, but every test ran through the inline
  orchestrator.
- Voice, email and calendar integrations are out of scope for this build.
- The demo project and conversation are seed data, labelled as demo in the UI.

## Model roster v2 (Qwen + GLM)

- **GLM-4.6V-Flash is registered but not usable yet.** Its two endpoints (Z.ai `glm-4.6v-flash` and
  BigModel `glm-4.6v-flash`) are `unverified` and disabled, because both need an account key the
  owner has not created. No key was requested in chat and none was invented.
- **Qwen3.8-27B is live on one endpoint only.** `@cf/qwen/qwen3.8-27b` on Workers AI answered a real
  request (HTTP 200) and is `free_shared_quota`, so it draws from the account-wide daily Neuron pool.
- **OpenRouter's `qwen/qwen3.8-27b:free` does not exist for this account.** A live call returned
  HTTP 404 "This model is unavailable for free", so the endpoint is recorded `unavailable`.
- **Groq's `qwen/qwen3.8-27b` is `paid_locked`.** It answers, but its published prices are non-zero,
  so the zero-spend router never selects it.
- **Gemma 4 31B left the active QA slot** (agent `reviewer` is disabled and carries an `archived_at`
  timestamp). Its rows, endpoints and history are kept and it can be switched back on.
- **The two new agents are enabled as roster members while their endpoints are unverified.** A task
  assigned to GLM cannot route until Z.ai or BigModel is verified, and the run record shows the model
  that actually answered rather than the one requested.

## Owner passcode mode

- One shared passcode, one owner. There are no per-person accounts, no invitation flow and no
  per-device session list.
- The owner can change the passcode in Settings. The current passcode is verified against a
  PBKDF2-SHA256 hash stored in `workspace_settings`, the new one must be 10-200 characters and
  different from the current one, and neither value is returned, logged or audited. Sessions
  survive the change because the session signing key no longer derives from the passcode, so
  changing it does not sign other devices out; signing every device out is not offered yet.
- A wrong current passcode returns one clear error and no lockout. The endpoint is reachable only
  with a valid session, and it is not rate limited inside the Worker.
- The login endpoint is not rate limited inside the Worker. Cloudflare's own edge protections apply;
  a dedicated rate-limiting rule on `/api/auth/login` is the recommended hardening step, and it is
  not configured in this build.
- The session cookie is `Secure`, so it is only sent over HTTPS (browsers still accept it on
  `http://localhost` during development).
- Sessions are stateless: there is no server-side revocation list beyond rotating the secret.

## Deliberately absent

- Any paid feature: no paid model, no paid search, no paid rendering, no paid storage tier.
- Automatic paid fallback of any kind, and any automatic credit purchase.
- Local inference of any kind: every model call goes to a cloud API.
- Multi-user collaboration, sharing, invitations and roles beyond the single owner.

## Arabic interface

- Arabic is a right-to-left mode with translated sidebar labels and a translated Settings page,
  including the change-passcode panel. Free-form text takes its direction from its own content,
  headings and labels align to the start edge, and passcodes, ids and URLs stay left-to-right.
- The rest of the product (Workspace, Projects, Agents, Models, Model Team, Runs, Research,
  References, Files, Usage) still shows English labels and headings in Arabic mode. The layout
  mirrors correctly, but full translation of those pages is not done yet.
- Dates use the `ar-EG` locale; counts and lengths use Western digits.

## Free-provider failover

- A quota or rate-limit failure moves the call to the next eligible free endpoint (up to three
  switches) and the run record shows the model that actually answered.
- The free pool is capped by provider: OpenRouter's free variants stop at 35 calls a day, and the
  Workers AI allowance is a Neuron budget. When every eligible free endpoint is out, the task is
  parked as `waiting` and the run finishes as `partial` with an explicit quota message rather than
  falling back to a paid model.
- Reasoning models on Workers AI can spend the whole output budget on reasoning and return no
  answer. The call retries once with a budget floor of 4000 tokens, and Qwen3.8-27B is configured
  at 4000 so its QA answers have room after reasoning.

## Benchmark scorecards (sixth change order, section 8)

- Suites B (visual), C (OCR and diagrams) and D (motion and audio) exist but have **no authored cases**. Scoring visual, OCR or video quality without fixed image/video fixtures would be invented evidence, so those suites report "no cases" and cannot produce a score until fixtures are added.
- The pilot case set is 22 cases across suites A, E, F and G (6, 6, 4, 6). The order recommends 15 to 30 cases per suite; a run below the recommended count can recommend KEEP, REJECT or KEEP AS FALLBACK but can never recommend PROMOTE.
- Scoring is deterministic and rule-based (substring, word count, JSON keys, citations, Arabic script ratio, bullets, latency, availability, tokens per case). It does not judge writing quality or visual taste. `tool_use` and `cost_per_task` are shown as **not measured**, because nothing in this build produces honest evidence for them yet.
- Benchmark cases run against a provider endpoint directly through the same quota reservation and circuit breaker as agent calls, but they do not exercise the agent pipeline (planning, task decomposition, review). A benchmark score is evidence about the endpoint, not about a whole workflow.
- Suite cases are versioned (v1) and stored in D1. There is no UI for authoring new cases yet; adding cases means a migration.

## Phone layout (defect fix, December 7)

- The conversation header sits above the message list and never scrolls away; the message list is
  the only scrolling region, and the composer is a separate block below it with 28px of list bottom
  padding, so nothing runs underneath the input box.
- Verified in the cloud browser at 390x844 and at 390x500 (a short viewport standing in for the
  on-screen keyboard): header 38-78px, list ends where the composer starts, no page-level scroll.
- Not verified on a physical iPhone with the real keyboard open. The viewport meta now asks for
  `interactive-widget=resizes-content`, which Chrome on Android and Safari 17+ honour; older Safari
  ignores it, and there the keyboard can still cover the composer.
- The shell height uses `100dvh`; browsers without `dvh` fall back to `height: 100%`.

## Source quality (defect fix, December 7)

- "Verified" now means the page returned 2xx **and** its visible text mentions the query terms.
  404 pages, parking pages, "Site Not Found" shells and pages that never mention the terms are
  recorded as failed and are not presented as verified sources.
- Page titles are taken from `og:title`, then `<title>`, then `<h1>`; a nav label is no longer used
  as the source title. A PDF with no title falls back to its URL.
- Sites that refuse datacenter traffic (403) are dropped even when a person could read them in a
  browser, because the verifier cannot confirm what the page says.
- Verification is a single fetch with a 12 second timeout. It cannot see past a paywall, and a
  JavaScript-only page that serves an empty shell is judged on that shell.
- Each research task now searches with its own task title plus the brief instead of one shared
  query, identical queries inside a run are cached, and duplicate URLs are skipped when sources are
  collected.

## Model availability (defect fix, December 7)

- OpenRouter retired the free slug `baidu/ernie-5.5-flash-preview:free`; it now answers 404
  "This model is unavailable for free. The paid version is available now". The endpoint
  `ep_or_ernie` is marked unavailable and disabled in D1, so it cannot be picked for new work.
  Runs that already used it keep their history.
- A "model unavailable" refusal is permanent: it stops the task at once, records the provider
  message, and the role switches to the next eligible endpoint on the first refusal. It no longer
  consumes the retry budget, which is what let the same dead endpoint be called six times.
- Restoring a retired free slug is a manual step: an admin has to re-enable the endpoint in
  `model_endpoints` after confirming the slug is back in the provider catalogue.

## Image-bearing turns can miss the visual role (open, diagnosed 2026-12-07)

Observed live on run `run_01M97WAJVH0ZS4BY8X3S0ZS4BY` (owner's four-image request, four JPEG attachments):

- All four files were transmitted (`attachment.transmitted` events list each filename and byte size, `skipped: []`), but every receiving agent recorded `can_receive_images: false`, so no image ever reached a model.
- The plan for that run contained only `research` and `review`. Neither task's agent declares `image` input, so `roleForModalities` resolved the text roles and every provider attempt was a text-only FreeModel model.
- Cause: the analyst task is only added when the brief classifies as visual or the mode is creative (`src/worker/agents/planner.ts`, `fallbackPlan`: `wantsVisual || wantsMotion`). An image-bearing brief that classifies as research produces no visual task, and the LLM planner path can do the same.
- Required fix: when a run's attachments include an image, guarantee a visual task on an image-capable agent (`graphic_analyst`) before execution, independently of the planner's task keys.
- Also fixed this cycle: `ep_or_supervl` was stuck at `health_status = 'failed'` from a "reasoning but no content (raise max_tokens)" call; reset to healthy.

### FreeModel and image input

All four qualified FreeModel models (deepseek-v4.1-flash-1017, claude-haiku-5.5, gpt-6.2-astra, gpt-6-luna) are text-only in the live catalogue. The vision role therefore has **no eligible FreeModel endpoint**. Image-capable endpoints in the catalogue are `cm_super_vl` (OpenRouter, nemotron) and `cm_glm46v` (no ZAI credential on this deployment, disabled). Visual work is served by `cm_super_vl` only, and the app must say so rather than substitute a text-only answer.

## Shared pool, error classes and activity log (added 2026-12-07)

- The pool semaphore used to be count-then-insert and could over-admit under concurrency. It is now a fixed slot registry (`pool_slot_registry`, migration 0024) with one conditional `UPDATE … RETURNING` for admission and a lease-id-matched release. Proven against real D1 with 20 concurrent requests per lane: interactive admitted 3 and refused 17, background admitted 2 and refused 18, max concurrent holders 3 and 2, every lease released afterwards.
- The semaphore is now proven under concurrent load against real D1 (see above). The activity log is still only unit-proven; the next live run should be read back from `provider_activity_log` to confirm the trail.
- Remote `d1_migrations` only records up to 0017, so `wrangler d1 migrations apply --remote` tries to re-run 0018 and aborts on a duplicate column. Apply later migrations with `d1 execute --file` and verify the schema afterwards.
- The visual role depends entirely on OpenRouter's free tier. While OpenRouter's daily soft cap is spent, image analysis cannot run at all; the app refuses with `Every model on the visual chain was ineligible for this call.` and produces no substitute answer.

## Token accounting (Phase 1, added 2026-12-07)

- The four-call provider reconciliation is BLOCKED: the FreeModel gateway exposes no usage or request-log API (five read-only GETs returned 404) and its dashboard is login-only with no saved session here. Four app-side requests are recorded with request ids and raw usage in `docs/PHASE1_TOKEN_ACCOUNTING_REPORT.md`, but no provider-side per-request record has been seen.
- The gateway's correlation id is `x-freemodel-request-id`, mirrored as the response body `id`. It is captured from this deploy onward only, so older attempt rows cannot be matched to a provider log by id.
- `cache_creation_input_tokens` is never exposed by this gateway, so cache writes cannot be measured, only cache reads (`prompt_tokens_details.cached_tokens`, 0 on every call seen so far).
- Image tokens stay outside the character-based prompt sections: attachments are sent as content parts, so a vision call's prompt tokens exceed the sum of the text sections by the image tokens.
- The provider's `x-ratelimit-remaining-tokens` counter moves by exactly the reported `total_tokens` (measured: 613,361 to 613,262 for a 99-token call), but it is a per-minute rate-limit bucket, not a billing ledger.

## Phase 2 (role fallback chains)

- Vision cannot produce an answer while Gemini 3.5 Flash Lite returns 503 and OpenRouter's free cap
  is spent. The visual chain has two members and both are currently unavailable; the run reports the
  task as failed instead of routing the image to a text model.
- A failed endpoint is rejected until recovery is recorded explicitly (Change 2.5), so a single 503
  takes that endpoint out of every chain it serves. Today `ep_gemini_flash_lite` sits in that state:
  it serves the head of research, coding and visual.
- Video and audio chains are empty and both modalities are reported unsupported. No video or audio
  bytes reach a model.
- `wrangler deploy` uploads the last `vite build` output. Run `npm run build` before every deploy.

## Phase 3 (quota policy)

- Provider-wide exhaustion and the paid-route guard are proven by unit tests only; no live incident
  triggered either during implementation.
- Token-per-minute caps are enforced at reservation but have not been driven to their limit live.
- `quota_buckets` counts only this application's own calls. It cannot see usage made elsewhere on the
  same provider account, so it is a safety limit, not a mirror of the provider's meter.

## Phase 4 — Usage UI

- The Arabic and English exhaustion messages are proven for a provider server error live; the
  provider-quota wording is proven by unit test only, because no live provider is exhausted in the
  account at the time of writing and driving one to exhaustion was not acceptable.
- Attempt numbers are per agent, so two different agents in one run can both show attempt #1.
- Remote D1 migrations are applied with `d1 execute --file`, not `d1 migrations apply`, because the
  remote `d1_migrations` table only records up to 0017 and `apply` would try to replay 0018 onward.
- The usage-source filter offers provider, estimated and unknown. A gateway-reported source exists in
  the data model but has no control of its own; it is reachable through the API.
- Physical iPhone keyboard behaviour remains unverified.
