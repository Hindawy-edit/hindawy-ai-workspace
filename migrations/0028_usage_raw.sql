-- The provider's usage object, kept whole. Until now only prompt_tokens and completion_tokens were
-- read, so cache reads and any other field the gateway reports were dropped on the floor and the
-- ledger could not be reconciled against a provider console.
ALTER TABLE provider_attempts ADD COLUMN usage_raw TEXT;
