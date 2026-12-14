# Architecture

## Request path

1. `POST /api/messages` validates the body with Zod, checks the conversation, replays an idempotent
   request (`conversation_id` + `idempotency_key`), refuses a second concurrent run, enforces a
   per-conversation rate limit, then writes the user message and a `queued` run row.
2. Orchestration: `env.ORCHESTRATOR` decides. `workflow` (production default) creates a Workflow
   instance; `inline` (dev default) runs the pipeline with `executionCtx.waitUntil`. If the Workflow
   trigger fails, the route falls back to the inline pipeline and audits the failure.
3. The pipeline (`src/worker/agents/pipeline.ts`): plan → validate/fallback → execute tasks with
   bounded concurrency → blind independent review → at most two revision cycles → synthesize →
   finalize. Every phase emits events; failures are isolated per task.
4. The browser subscribes to `/ws/conversations/:id`, which upgrades into the `RunRoom` Durable
   Object. The room keeps hibernating WebSockets, publishes each event, and replays missed events
   from D1 on `subscribe` with an `after` sequence number.

## Layers

- `src/shared/` — types and Zod schemas shared by worker and UI. One contract, both sides.
- `src/worker/routes/` — HTTP surface. Thin: validate, authorise, delegate, audit.
- `src/worker/agents/` — planning, context assembly, model calls, engine, review, synthesis, delivery.
- `src/worker/providers/` — OpenRouter, Gemini and the fixture provider behind one `ProviderAdapter`.
- `src/worker/research/` — search, extraction, URL normalisation, de-duplication, verification.
- `src/worker/durable/runRoom.ts` — one Durable Object per conversation, hibernation API.
- `src/web/` — the SPA. `lib/app.tsx` holds identity, theme, language, toasts and the event stream.

## Failure behaviour

- Planner output that fails validation is replaced by a deterministic `fallbackPlan`; the run says so.
- A task that fails after its retries is marked `failed` and its dependants are skipped; siblings keep
  going and the final answer carries a partial-result footer.
- Provider quota exhaustion surfaces as `quota_exhausted` (HTTP 429) with the provider, limit and
  usage in the error body. It is never retried into a paid call.
- Validation errors return HTTP 400 `validation_error` with the field-level issues.
