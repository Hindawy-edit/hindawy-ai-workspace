-- The token burn is only visible as a total, so it cannot be attributed. These columns record the
-- character size of each prompt section on every attempt, plus the provider-reported usage source, so
-- the next optimisation is measured instead of guessed.
ALTER TABLE provider_attempts ADD COLUMN prompt_chars_system INTEGER;
ALTER TABLE provider_attempts ADD COLUMN prompt_chars_sources INTEGER;
ALTER TABLE provider_attempts ADD COLUMN prompt_chars_prior_outputs INTEGER;
ALTER TABLE provider_attempts ADD COLUMN prompt_chars_task_text INTEGER;
ALTER TABLE provider_attempts ADD COLUMN prompt_chars_feedback INTEGER;
ALTER TABLE provider_attempts ADD COLUMN prompt_chars_brief INTEGER;
ALTER TABLE provider_attempts ADD COLUMN prompt_chars_total INTEGER;
ALTER TABLE provider_attempts ADD COLUMN prompt_tokens_estimated INTEGER;
ALTER TABLE provider_attempts ADD COLUMN usage_source TEXT;
