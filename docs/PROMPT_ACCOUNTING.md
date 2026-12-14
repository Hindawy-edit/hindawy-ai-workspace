# Prompt accounting

Every model call now records the size of each part of the prompt it sent, plus the provider's own
usage numbers when the response carries them. This is measurement only: no prompt was shortened or
rewritten to produce these numbers.

## Where the numbers come from

- `migrations/0026_prompt_section_accounting.sql` and `0027_prompt_other_and_estimate.sql` add the
  columns to `provider_attempts`.
- `src/worker/agents/engine.ts` builds a task prompt from named blocks (task text, user brief,
  sources, prior outputs, media lines, reviewer feedback, rules) and passes their sizes through.
- `src/worker/agents/planner.ts` and `src/worker/agents/deliver.ts` (quality evaluator, reviewer,
  synthesizer) build their prompts the same way, through `promptSectionsFromParts` in
  `src/worker/agents/call.ts`.
- `recordAttempt` writes one row per attempt, so a failover keeps the failed attempt's sizes too.

## Columns

| column | meaning |
| --- | --- |
| `prompt_chars_system` | the agent's system prompt |
| `prompt_chars_brief` | the user's request (the brief block) |
| `prompt_chars_sources` | the sources block (titles, URLs, verification status) |
| `prompt_chars_prior_outputs` | other agents' outputs and, for the reviewer and evaluator, the material under review |
| `prompt_chars_task_text` | the role's own instruction text |
| `prompt_chars_feedback` | reviewer feedback fed into a revision pass |
| `prompt_chars_other` | media lines, rules block, and the separators between blocks |
| `prompt_chars_total` | system prompt plus the exact prompt length. Always equals the sum of the sections above |
| `prompt_tokens_estimated` | script-aware fallback estimate, used only when the provider reports no usage |
| `tokens_prompt`, `tokens_completion` | the provider's own numbers |
| `usage_source` | `provider` when the response carried usage, `none` when it did not |

## Measured example

One `single`-mode Arabic run, `run_01M980BWWD6F2AC8HJ096F2AC8`, five attempts:

| attempt | model | system | sources | prior outputs | task | feedback | brief | other | total chars | provider prompt | completion |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| planner | deepseek-v4.1-flash | 867 | 0 | 0 | 407 | 0 | 99 | 32 | 1,405 | 398 | 1,113 |
| synthesizer (first) | claude-haiku-5.5 | 438 | 66 | 2,229 | 727 | 0 | 97 | 148 | 3,713 | 2,560 | 1,492 |
| reviewer | claude-haiku-5.5 | 441 | 0 | 3,837 | 160 | 0 | 0 | 4 | 4,442 | 3,170 | 1,482 |
| quality evaluator | deepseek-v4.1-flash | 274 | 0 | 3,837 | 204 | 0 | 0 | 2 | 4,317 | 1,631 | 267 |
| synthesizer (revision) | claude-haiku-5.5 | 438 | 66 | 6,496 | 727 | 2,325 | 97 | 148 | 10,307 | 5,922 | 956 |

What this already shows:

- The revision pass costs 2.8x the first synthesis in prompt characters (10,307 vs 3,713), and most of
  the growth is reviewer feedback (2,325 characters) plus a larger prior-output block.
- Prior outputs dominate every prompt that has them. The system prompts are small (274 to 867
  characters); they are not where the tokens go.
- Arabic prompts run about 1.4 characters per provider-reported prompt token on this model, so a
  plain `chars / 4` estimate halves them. The fallback estimate now charges Arabic script at 1.5
  characters per token, calibrated on the three Arabic rows above. Provider-reported usage stays
  authoritative wherever it exists.
- The estimates in the table were produced by the earlier `chars / 4` rule and are shown as recorded;
  after the calibration a row like the reviewer's estimates near its provider number instead of half
  of it.

## Not done, on purpose

No prompt was shortened, reordered or rewritten as part of this work. Prompt optimisation stays
blocked until the owner approves it.
