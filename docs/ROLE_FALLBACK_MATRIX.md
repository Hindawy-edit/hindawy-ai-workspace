# Role fallback matrix

State read from the live database on 2026-12-07. Chains are ordered; the first eligible endpoint serves the call.

## Chains

| Role | Chain | Served today by | Note |
| --- | --- | --- | --- |
| planner | cm_fm_gpt62_astra → cm_fm_deepseek_v41 → cm_nemotron_ultra → cm_gemini_flash_lite | FreeModel | gpt-6.2-astra also passes the strict JSON schema test |
| research | cm_fm_deepseek_v41 → cm_fm_gpt6_luna → cm_gemini_flash_lite → cm_nemotron_lightning | FreeModel | deepseek-v4.1-flash-1017 is the fastest Arabic-capable entry |
| coding | cm_fm_deepseek_v41 → cm_fm_gpt6_luna → cm_particle1 → cm_nemotron_lightning → cm_gemini_flash_lite | FreeModel | |
| review | cm_fm_claude_haiku55 → cm_fm_gpt62_astra → cm_gemini_flash_lite → cm_nemotron_ultra | FreeModel | claude-haiku-5.5 is the review primary |
| synthesis | cm_fm_claude_haiku55 → cm_fm_gpt6_luna → cm_gemini_flash_lite → cm_nemotron_ultra | FreeModel | |
| classification | cm_fm_gpt6_luna → cm_nemotron_lightning → cm_gemini_flash_lite | FreeModel | |
| visual | cm_gemini_flash35 → cm_gemini_flash_lite → cm_super_vl | Gemini (when Flash has capacity) | see below |
| video | cm_nano_omni | OpenRouter | 402 on video for the free account |
| audio | (empty) | nothing | no free audio endpoint is qualified |

## Per-endpoint state

| Endpoint | Canonical model | Enabled | billing_status | Input | Usable |
| --- | --- | --- | --- | --- | --- |
| ep_fm_* (4) | cm_fm_deepseek_v41, cm_fm_claude_haiku55, cm_fm_gpt62_astra, cm_fm_gpt6_luna | 1 | free_shared_quota | text | yes |
| ep_or_supervl | cm_super_vl (nemotron) | 1 | free_active | text, image, video | yes when OpenRouter capacity is left |
| ep_or_nano_omni | cm_nano_omni | 1 | free_active | text, image, video, audio | yes for image, 402 for video/audio |
| ep_zai_glm46v | cm_glm46v | 0 | unverified | text, image | no — no ZAI credential on this deployment |
| ep_bigmodel_glm46v | cm_glm46v | 0 | unverified | text, image | no — no credential |
| ep_nim_supervl | cm_super_vl | 0 | unverified | text, image, video | no — no NIM credential |
| ep_nim_nano_omni | cm_nano_omni | 0 | unverified | text, image, video, audio | no |
| ep_deepinfra_nano_omni | cm_nano_omni | 0 | paid_locked | text, image, video, audio | no — paid |

## The visual role, stated plainly

Every qualified FreeModel model is text-only, so the visual chain is built only from image-capable endpoints and is now independent of OpenRouter:

| Position | Endpoint | State after the vision qualification suite |
| --- | --- | --- |
| 1 | `ep_gemini_flash35` (Gemini 3.5 Flash) | **unqualified today**: every suite attempt returned HTTP 503 "experiencing high demand" after 30-39 s, though a single-image probe answered correctly earlier (200, 4.9 s). Intended primary once it holds up. |
| 2 | `ep_gemini_flash_lite` (Gemini 3.5 Flash Lite) | **qualified**: 4/4 per-poster checks passed (read each poster's own headline) and the cross-poster check named all four posters. A real image call through the app completed on this endpoint (`run_01M97YBPNTD0DYD75N3RD0DYD7`). |
| 3 | `ep_or_supervl` (nemotron via OpenRouter) | image-capable, but only while OpenRouter's daily soft cap (35) has room |

Because Flash fails with 503 the breaker pauses it after three consecutive failures and the same call moves to Flash Lite, so vision keeps working while Flash is short of capacity.

The suite lives in `scripts/vision-qualify.mjs`; results are in `docs/vision-qualification.json`. It sends the same four posters with the same prompt to each model, per-poster and as one cross-poster call, and checks the answer against the text actually printed on each poster ("EVERY SECOND", "EVERY SCROLL", "Attention is the new CURRENCY", "And Most People ARE BROKE"). Nothing is graded by another model.

## Eligibility rules applied to every entry

1. `enabled = 1`
2. provider daily capacity not spent (soft cap for ordinary calls, hard cap for critical ones)
3. `billing_status` in {free, free_active, free_shared_quota, free_trial}
4. canonical model not RETIRED and not PAUSED
5. circuit not open (`health_status <> 'failed'`, `status <> 'paused'`)
6. every required input modality present on the endpoint

## Classification

| Class | Models |
| --- | --- |
| PRIMARY | deepseek-v4.1-flash-1017 (research, coding), gpt-6.2-astra (planner), claude-haiku-5.5 (review, synthesis), gpt-6-luna (classification) |
| QUALIFIED BACKUP | the same four in their backup positions; cm_super_vl for image input while OpenRouter capacity lasts |
| CONDITIONAL | grok-4.7 and glm-5.3-flash (in the catalogue, never routed until they pass the same Arabic gates); cm_nano_omni for video/audio (402 on the free account); cm_glm46v (no credential) |
| DISABLED | ep_zai_glm46v, ep_bigmodel_glm46v, ep_nim_supervl, ep_nim_nano_omni, ep_deepinfra_nano_omni |
| RETIRED | none |
