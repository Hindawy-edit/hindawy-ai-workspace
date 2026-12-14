# Data model (D1)

Migrations in `migrations/`. Every table is scoped to the single owner workspace.

| Table | Purpose |
| --- | --- |
| `users`, `workspaces` | Owner identity and the one workspace |
| `projects` | Creative projects (soft delete via `deleted_at`) |
| `conversations`, `messages` | Threads and turns; `messages.provider_mode` labels fixture output |
| `attachments` | R2 keys, MIME, size, status (`pending` → `ready`), linked message |
| `agents`, `agent_prompt_versions` | Agent configuration and an append-only prompt history |
| `agent_tool_permissions` | Which tools an agent may use |
| `providers`, `model_profiles`, `model_capability_checks`, `provider_health` | Registry, free eligibility, capability tests, health |
| `workflow_runs` | One run per message: status, mode, plan, provider calls, `event_seq`, `idempotency_key` |
| `tasks`, `task_dependencies` | The plan's tasks, their agents and dependency edges |
| `agent_runs`, `agent_events` | Per-agent executions and the monotonic event stream |
| `project_memory`, `memory_sources` | Project facts and where they came from |
| `research_sources` | Every captured source with `normalized_url`, domain, verification status |
| `visual_references`, `moodboards`, `moodboard_items` | Reference library with observed/interpreted fields |
| `usage_ledger` | One row per provider call attempt: reserved → success/failed/quota_error/blocked |
| `audit_events` | Actor, action, target, detail, timestamp |

Notes:

- `workflow_runs.(conversation_id, idempotency_key)` is unique: that is the idempotency guarantee.
- `agent_events.sequence_id` is per run and monotonic; the Durable Object replays from it.
- `usage_ledger` is the quota source of truth: a call is counted when it is reserved, not when it
  succeeds, so failed attempts cannot be used to exceed a free limit.
