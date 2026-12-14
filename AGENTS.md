# Working in this repository

Short rules for anyone (human or agent) changing this code.

- The planner's output is untrusted input. It goes through `validatePlan` (known agents, enabled
  agents, selected team, duplicate keys, dependency cycles, task cap) before anything runs.
- Never call a provider directly. Use `callAgent`, which reserves a quota row first, applies the
  free-only check, retries with a bound, and settles the ledger row afterwards.
- Never add a paid model to a seed or a default. `FREE_ONLY=true` is the product rule, not a flag.
- Every user-visible claim about research must carry its source URL and its verification status.
  Fixture results stay labelled fixture. "Observed" and "interpretation" stay in separate fields.
- All SQL goes through `src/worker/db.ts` helpers with bound parameters. No string concatenation.
- Mutations write an audit row (`audit()`), and run events go through `emitEvent()` so sequence
  numbers stay monotonic per run.
- Secrets are read from `env` only. Never log, echo or store a key; `.dev.vars` is git-ignored.
- Keep `npm run typecheck`, `npm run lint`, `npm test` green. Add tests with the fix.
- Anything unfinished belongs in `docs/KNOWN_LIMITATIONS.md`, not in a comment that nobody reads.
