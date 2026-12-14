# 0001 — Inline orchestrator in development, Workflows in production, free-only by default

## Context

The app must run end to end with no keys and no paid service, and it must also be deployable as a
real Cloudflare app. Workers Workflows give durable, retryable, step-based execution, but they need a
deployed Worker (or `wrangler dev`) and add latency to every local iteration.

## Decision

- `ORCHESTRATOR=inline` in development: the pipeline runs inside the request with
  `executionCtx.waitUntil`, so `vite dev` alone gives a complete, streamed run.
- `ORCHESTRATOR=workflow` in production: the route creates a Workflow instance per run; if the trigger
  throws, the route audits the failure and falls back to the inline pipeline so a brief is never lost.
- `FREE_ONLY=true` is a product rule, enforced in `assertModelAllowed` before any live call, with no
  silent fallback to a paid model.

## Consequences

- Tests and screenshots run against the inline path. The Workflow path is wired and type-checked but
  not exercised by the automated suite (see KNOWN_LIMITATIONS).
- A provider outage or quota exhaustion fails the run honestly instead of spending money.
