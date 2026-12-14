# Free tier and quotas

## Provider limits used by the app

| Provider | Daily | Per minute | Source of the number |
| --- | --- | --- | --- |
| OpenRouter (`:free` variants) | 50 | 20 | OpenRouter's documented free-variant limits; failed attempts count |
| Gemini | not hard-coded | 10 (self-imposed) | Gemini free quotas are model and project specific; the app tracks usage and does not assume a number |
| Tavily | 33 (self-imposed) | 5 (self-imposed) | Free plan is 1000 credits/month; 33/day is a guard, not a vendor figure |
| Fixture (`mock`) | 100000 | 1000 | No external service |

## Application limits

- 16 model calls per run (`MAX_CALLS_PER_RUN`), concurrency 4.
- 8 tasks per plan; `estimated_model_calls` above 24 is rejected.
- At most 2 revision cycles per run.
- 30 runs per conversation per hour.
- 25 MB per upload, 8 attachments per message, 12 agents per selection.
- Per-agent daily request budget, timeout and retry count (Agent Studio).

## How quotas are enforced

`reserveCall` writes a `usage_ledger` row **before** the provider call and throws
`quota_exhausted` (429) when a cap is reached. `settleCall` records the outcome afterwards. Counting
on reservation means a failing provider cannot be used to slip past a free limit, and the ledger is
the single place where usage is read from (`/api/usage`).

## Cost posture

No paid service is configured anywhere: no Workers paid plan features, no paid model, no paid search
plan, no paid image API, no paid browser rendering. Browser Rendering capture is deliberately absent
(`capture_page` reports unavailable) because it needs a paid/limited allowance.
