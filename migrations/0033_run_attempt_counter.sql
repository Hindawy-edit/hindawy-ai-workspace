-- Phase 3.5: count every provider attempt a run makes, at the moment it is reserved.
-- usage_ledger counts attempts too, but a read-then-write check races under concurrency; this
-- counter is moved by a conditional UPDATE so two attempts cannot both take the last slot.
ALTER TABLE workflow_runs ADD COLUMN provider_attempts INTEGER NOT NULL DEFAULT 0;
