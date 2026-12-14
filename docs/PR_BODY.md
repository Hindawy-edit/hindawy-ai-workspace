# Instinct edition v1

Private, owner-only creative intelligence workspace on Cloudflare's free tier.

## What is in this branch

- Hono API on Workers: projects, conversations, messages, runs, agents, models, uploads, research,
  references, moodboards, usage, audit.
- Message → planner → researchers/analysts → independent review → synthesis pipeline, with validated
  plans, per-task failure isolation, bounded revision cycles and a partial-result footer.
- Durable Object per conversation streaming a monotonic event sequence over hibernating WebSockets,
  with replay from D1.
- Model registry with free-only enforcement, capability tests and a quota ledger that reserves before
  every call.
- React SPA: workspace, projects, project detail, Agent Studio, model registry, runs, research,
  references, files, usage and settings. Dark/light, LTR/RTL, mobile layout.
- Fixture provider so the whole app runs with no keys (`PROVIDER_MODE=mock`).

## Verification

- `npm test`: 75 passed (6 files).
- `npm run test:e2e`: 56 passed, 0 failed against a real local Workers runtime.
- `npm run typecheck`, `npm run lint`, `npm run build`: clean.
- Screenshots: `docs/screenshots/` (14 screens).

## Not included

No deployment, no live provider results, no image generation. See `docs/KNOWN_LIMITATIONS.md`.
