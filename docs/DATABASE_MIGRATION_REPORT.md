# Database migration report

Migration files are the single source of truth for the schema. This report records the one place
where the deployed database's migration bookkeeping had drifted from the files, how it was
reconciled without touching data, and the evidence that a fresh environment builds the same schema.

## 1. Inventory

Fifteen versioned migrations, `migrations/0001_*.sql` through `migrations/0015_login_attempts.sql`.
`wrangler d1 migrations apply DB --local` applies all fifteen to an empty database; that is the
definition of a fresh environment used below.

## 2. The drift that was found

Applying migrations to the deployed database failed:

```
Migrations to be applied: 0013_endpoint_circuit.sql, 0014_benchmarks.sql, 0015_login_attempts.sql
✘ A request to the Cloudflare API (/accounts/.../d1/database/.../query) failed.
  duplicate column name: consecutive_failures: SQLITE_ERROR [code: 7500]
```

`d1_migrations` stopped at `0012_lifecycle_states.sql`, but the objects from `0013` and `0014`
already existed in the deployed database: they had been created out of band earlier, without the
bookkeeping row. Re-running `0013` therefore tried to add a column that was already there.

## 3. What was verified before anything changed

Read back from the deployed database (`wrangler d1 execute --remote`), all present:

- `model_endpoints` columns `consecutive_failures`, `consecutive_successes`, `paused_reason`, `paused_at`
- `workspace_settings` row `circuit_breaker_policy`
- tables `benchmark_suites`, `benchmark_cases`, `benchmark_runs`, `benchmark_results`, `benchmark_role_weights`
- indexes `idx_benchmark_runs_suite`, `idx_benchmark_results_run`
- seed rows: 7 suites, 22 cases, 6 role weights

So the deployed objects matched what the files create. The files were correct; only the record of
having applied them was missing.

## 4. What was changed, and why this way

- `0013_endpoint_circuit.sql` cannot be made idempotent in SQLite: there is no
  `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, and rewriting it as a table rebuild would touch data.
  It is left as it is, because a fresh database must run it exactly once.
- `0014_benchmarks.sql` already uses `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS` and
  `INSERT OR IGNORE`, so it is safe to re-run.
- `0015_login_attempts.sql` uses `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`.
- The deployed database's bookkeeping was reconciled by inserting the three missing rows into
  `d1_migrations` only. No schema and no data was altered by that step. It is reversible with:

  ```sql
  DELETE FROM d1_migrations
  WHERE name IN ('0013_endpoint_circuit.sql', '0014_benchmarks.sql', '0015_login_attempts.sql');
  ```

After the insert, `wrangler d1 migrations apply DB --remote` reports `✅ No migrations to apply!`.

`0015` was created on the deployed database with `wrangler d1 execute --remote --file
migrations/0015_login_attempts.sql` before the bookkeeping was reconciled, because the login route
needs the table. The statement is `CREATE TABLE IF NOT EXISTS`, so recording it afterwards is
accurate rather than a guess.

## 5. Fresh-environment proof

```
rm -rf .wrangler/state
npx wrangler d1 migrations apply DB --local     # 15 migrations, all ✅
```

Schema comparison, every table and column, local versus deployed:

```
SELECT m.name || '.' || p.name FROM sqlite_master m JOIN pragma_table_info(m.name) p
WHERE m.type='table' AND m.name NOT LIKE 'sqlite_%' AND m.name NOT LIKE '_cf%' ORDER BY 1
```

- local: 424 columns
- deployed: 424 columns
- only in local: none
- only in deployed: none

Migration count: local 15, deployed 15.

The application was then started against that fresh local database (`npx wrangler dev --port 8788
--var PROVIDER_MODE:mock`) and the integration suite passed: 56 passed, 0 failed.

## 6. Rules for future migrations

1. Every schema change is a numbered file in `migrations/`. Nothing is applied to the deployed
   database by hand.
2. Prefer statements that are safe to re-run (`IF NOT EXISTS`, `INSERT OR IGNORE`) so a repeated
   apply cannot fail on objects that already exist.
3. `ALTER TABLE ... ADD COLUMN` is not re-runnable in SQLite. A migration that needs one must be
   applied through `wrangler d1 migrations apply`, never by hand.
4. Every migration gets applied to both `--local` and `--remote`, and the result is read back
   (`pragma_table_info`, `sqlite_master`, seed counts), not inferred from the apply output.
5. No destructive statement: no `DROP TABLE`, no `DROP COLUMN`, no data deletion in a migration.
   Historical rows, conversations, attachments and benchmark records are never removed.

## 6b. 0016, applied after the reconciliation

`0016_vision_agent_provider.sql` was applied through `wrangler d1 migrations apply` to both `--local`
and `--remote` and read back: `glm_vision_ocr` is now `openrouter` / `nvidia/nemotron-3.5-super-vl:free`,
and `ep_zai_glm46v` is `unverified`, disabled, with the reason recorded. A real OCR run afterwards
(`run_01M97SWQN6MAZ9FCTDZ4MAZ9FC`) completed that agent in 6.0 s on the OpenRouter endpoint.

## 7. Known gap

There is no automated schema-drift check in CI; the comparison in section 5 was run by hand. A
script that diffs `pragma_table_info` between a local database built from migrations and the
deployed one would catch this class of drift before it blocks a deploy. It is not implemented yet
and is recorded in `docs/KNOWN_LIMITATIONS.md`.
