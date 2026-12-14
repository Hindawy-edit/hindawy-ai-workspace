# ADR 0002 - Quota-aware multi-provider routing

Date: 2026-12-06. Status: accepted.

## Context

The owner wants one model team served by several free providers, with a hard zero-spend rule and a
scarce Gemini 4 Hydrogen reserved for strategic supervision. A single flat model table could not express
"same model, several providers, different limits and terms".

## Decision

1. Split identity from endpoint: `canonical_models` for the model, `model_endpoints` for each provider.
2. Give every endpoint a billing status and enforce it server-side; `unverified` and `paid_locked` are
   never routable, `free_trial` is never routable in production.
3. Bucket quotas by provider account, not by model, so a shared allowance is never multiplied.
4. Prefer the agent's canonical model, then the rest of the team; refuse with `quota_exhausted` rather
   than ever reaching a paid endpoint.
5. Promote an endpoint to `free_active` only through a live call, never from a catalogue listing.

## Consequences

- Adding a provider is data plus an adapter, not a new agent card.
- A stale or mispriced endpoint fails closed.
- The UI must show per-endpoint state, which is why the Model Team page exists.
