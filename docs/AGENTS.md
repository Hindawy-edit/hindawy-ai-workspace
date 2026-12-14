# Agents

Nine seeded agents (`migrations/0003`, `0004`). Each has a prompt, a model profile, a tool list, a
timeout, a retry count, a parallelism cap and a daily request budget.

| Slug | Job |
| --- | --- |
| `planner` | Turns the brief into a validated task graph (JSON only) |
| `creative_researcher` | Finds real references, records source URLs |
| `general_researcher` | Wider background research when the brief is not visual |
| `graphic_analyst` | Visual and style analysis of the references |
| `motion_analyst` | Motion, timing and transition analysis |
| `execution_agent` | Produces artefacts inside the answer; never performs an external side effect |
| `reviewer` | Blind independent review: pass or revise, with objections |
| `quality_evaluator` | Seeded disabled: an optional extra scoring pass |
| `synthesizer` | Writes the single answer, separates observed from inferred, lists what is unverified |

## Execution modes

`auto` (planner chooses, bounded by enabled agents), `full` (all enabled), `single` (one agent),
`custom` (explicit selection), `research`, `creative`, `motion`, `review`.

## Agent Studio

`/agents` edits name, role, description, enabled state, provider, model, fallbacks, prompt, tools,
temperature, output cap, timeout, retries, parallelism and daily budget. A prompt change writes a new
`agent_prompt_versions` row and bumps `version`; `/api/agents/:id/prompts` lists the history.

## Guarantees

- The planner cannot invent an agent, use a disabled one, escape the selected team, create a cycle,
  or exceed the task cap: `validatePlan` rejects it and the deterministic fallback plan runs instead.
- Model calls go through `callAgent`: free-only check, quota reservation, bounded retries, ledger
  settlement, and a timeout per agent.
- The reviewer is blind: it does not see the task outputs' provenance, only the draft and criteria.

## Roster changes

- 2026-12-07: Creative Researcher and General Researcher rebound from `baidu/ernie-5.5-flash-preview:free`
  to `gemini-3.5-flash-lite` (endpoint `ep_gemini_flash_lite`, provider `gemini`, status `free_active`,
  healthy, last success 2026-12-07T07:18:49Z). The Baidu free slug was retired by OpenRouter: it now
  answers 404 "This model is unavailable for free. The paid version is available now", and the endpoint
  `ep_or_ernie` is marked `unavailable` and disabled. Binding the researchers to a working free model
  keeps runs off the fallback path; the switch is in D1 (`agents.model_id`, `agents.canonical_model_id`)
  for both the remote and local databases.

### Roster sweep, 2026-12-07 09:31

A query for agents whose bound model has no usable endpoint (no endpoint row, or status
`unavailable`/`paid_locked`/`unverified`, or `enabled = 0`) returned six roles. Four were rebound to
endpoints with `free_active`, `healthy`, and a success on 2026-12-07:

- `agent_synthesizer`: `baidu/ernie-5.5-flash-preview:free` (retired, 404) to `gemini-3.5-flash-lite`
  (`ep_gemini_flash_lite`, last success 07:26:04Z). Every synthesis in the previous run was running
  as a fallback because the bound slug was dead.
- `agent_qwen_qa`: `@cf/qwen/qwen3.8-27b` was paused by the circuit breaker after a 90 second timeout
  (`degraded_paused`, enabled 0, health failed), so QA moved to `gemini-3.5-flash-lite`.
- `agent_quality_evaluator`: `perplexity/pplx-decider-flash-v1.3:free` (unverified, disabled) to
  `gemini-3.5-flash-lite`.
- `agent_reviewer`: `google/gemma-4-26b-a4b-it:free` (unverified, disabled) to
  `nvidia/nemotron-3-ultra-550b-a55b:free` (`ep_or_ultra`, healthy, last success 07:21:43Z), a
  different model family from the synthesizer so review is not the same model grading itself.

Left unchanged pending a decision: `agent_glm_vision` (`glm-4.6v-flash`) and `agent_qwen_omni`
(`qwen3.8-omni-flash`). Both are vision or omni roles whose endpoints are `unverified` and disabled,
and rebinding them needs a model that actually accepts the image, video or audio input they are given.

### Modality checks, 2026-12-07 09:34

Each candidate was exercised with a real call to `https://openrouter.ai/api/v1/chat/completions`
before any binding. Inputs: a real 390x844 screenshot of this app (`cloud-browser-20261207-071624.png`),
a two second 320x240 test clip with a 440 Hz tone (`ffmpeg testsrc` + `sine`), and a two second WAV tone.

- `nvidia/nemotron-3.5-super-vl:free` with the screenshot: HTTP 200, answer "This is a chat interface
  screen for the Hindaway application, and the text in the top bar reads HINDAWY." Correct input type,
  usable answer, so `agent_glm_vision` is bound to it (`cm_super_vl`, endpoint `ep_or_supervl`,
  free_active, healthy). `max_output_tokens` is set to 1600 because the call spent 1058 of 1087
  completion tokens on reasoning; at 200 tokens the same call returns an empty answer.
- `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free` with the same screenshot: HTTP 200, answer
  naming the conversation title and the top bar labels, 861 reasoning tokens of 898. Image input works.
- The same omni model with video: HTTP 402, "This request requires at least $1.00 in balance for video".
  With audio: HTTP 402, "This request requires at least $0.50 in balance for audio". Neither modality is
  available on the free tier, so `agent_qwen_omni` stays unbound for its own modalities and is disabled
  (`enabled = 0`) rather than pointed at a model that cannot take video or audio. Its video and audio
  analysis is not available until a free endpoint that accepts those inputs exists.
- Empty answers are not a pass. The first pass at `max_tokens = 200` returned 200 with no content for
  both models; only the retry with a reasoning-sized budget produced an answer, which is why the vision
  role now carries a larger output budget.
