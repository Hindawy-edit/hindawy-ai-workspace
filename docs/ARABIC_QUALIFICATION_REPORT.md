# Arabic qualification report

Twenty live probes, four FreeModel models, five prompts each, run on 2026-12-07 against `https://api.freemodel.in/v1`. Every probe returned HTTP 200 and passed its check. Raw responses are kept outside the repo in the run artifacts; the pass/fail and the measured numbers are below.

## What each probe checks

| Probe | Pass condition |
| --- | --- |
| msa | answers in Modern Standard Arabic; Arabic character ratio at or above 0.5; names the actual difference asked about |
| egyptian | answers in Egyptian colloquial Arabic, not MSA |
| mixed | keeps the Arabic/English mix of the prompt; does not translate technical terms into Arabic coinages |
| role_planner | returns a plan with tasks, and the Arabic stays readable; a lower Arabic ratio is allowed because agent slugs and keys are English |
| role_reviewer | gives a concrete correction with the right rule named, in Arabic |

## Results

| Model | msa | egyptian | mixed | role_planner | role_reviewer | Slowest probe |
| --- | --- | --- | --- | --- | --- | --- |
| claude-haiku-5.5 | pass (2.0 s, ratio 1.00) | pass (1.4 s, 1.00) | pass (2.4 s, 0.83) | pass (2.5 s, 0.27) | pass (2.8 s, 1.00) | 2.8 s |
| deepseek-v4.1-flash-1017 | pass (4.2 s, 1.00) | pass (2.7 s, 1.00) | pass (3.6 s, 0.84) | pass (3.6 s, 0.22) | pass (3.7 s, 1.00) | 4.2 s |
| gpt-6-luna | pass (13.6 s, 1.00) | pass (8.6 s, 1.00) | pass (2.6 s, 0.90) | pass (7.3 s, 0.63) | pass (3.1 s, 1.00) | 13.6 s |
| gpt-6.2-astra | pass (3.7 s, 1.00) | pass (48.8 s, 1.00) | pass (2.7 s, 0.83) | pass (14.7 s, 0.63) | pass (2.3 s, 1.00) | 48.8 s |

20 of 20 probes passed. Arabic character ratio is measured on the returned text: 1.00 means every character was Arabic script, lower values mean the answer kept English keys or terms, which is expected for the planner probe.

## What the probes actually produced

- Egyptian, claude-haiku-5.5: "أهلاً بيك في محلنا، نورتنا وإن شاء الله تلاقي اللي يعجبك!"
- Reviewer, claude-haiku-5.5: "غير صحيحة لغوياً: الصواب «إلى» بالألف المقصورة بدلاً من «الى»، و«و» بدون مسافة («واشتروا»)، و«جديدة» بالتاء المربوطة بدلاً من «جديده»." — a real correction with the rule named.
- MSA, gpt-6-luna: "الخطة تحدد الخطوات والمهام والموارد اللازمة لتحقيق هدف محدد. أما الاستراتيجية فتحدد التوجه العام والخيارات التي تقود إلى تحقيق الأهداف على المدى الطويل." — correct distinction, correct register.

## Structured output gate

`gpt-6.2-astra` was additionally tested with a strict JSON schema (keys `intent`, `tasks`, `estimated_calls`; agent ids constrained to an enum). It returned valid JSON with two tasks and agent ids from the enum. That is why it is the planner primary.

## Latency observations that shaped the chains

- gpt-6.2-astra took 48.8 s on the Egyptian probe. It is the planner primary because the planner call is not latency-critical and its schema discipline is the best of the four, but it is not used for research.
- gpt-6-luna is the slowest on short Arabic answers (13.6 s on MSA) and is used for classification and as a backup.
- deepseek-v4.1-flash-1017 is the most consistent (2.7-4.2 s across all five probes) and is the research and coding primary.
- claude-haiku-5.5 is the fastest and the most precise on review language, so it is the review and synthesis primary.

## Classification

| Class | Models | Basis |
| --- | --- | --- |
| PRIMARY | deepseek-v4.1-flash-1017 (research, coding), gpt-6.2-astra (planner), claude-haiku-5.5 (review, synthesis), gpt-6-luna (classification) | passed all five Arabic probes plus the schema test where relevant |
| QUALIFIED BACKUP | the same four, in their backup positions in each chain | same probe results |
| CONDITIONAL | grok-4.7, glm-5.3-flash | in the catalogue, never probed, not in any chain |
| DISABLED | cm_glm46v endpoints | no credential on this deployment |
| RETIRED | none | |

## Limits of this report

- These are gateway outputs. FreeModel does not prove which upstream vendor served a call, so a pass is a pass for "whatever FreeModel served under this model id today".
- Five prompts per model is a gate, not a benchmark. It is enough to keep an unqualified model out of a chain; it is not a claim about Arabic quality across tasks.
- The full Arabic UI translation remains on hold by the owner's instruction.
