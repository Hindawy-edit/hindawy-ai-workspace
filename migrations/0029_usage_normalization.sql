-- Normalized usage beside the raw object. A NULL here means the provider did not report that field;
-- 0 means it reported zero. Cache fields are stored separately and are never added to prompt tokens,
-- because the provider's own total already accounts for them.
ALTER TABLE provider_attempts ADD COLUMN usage_total_tokens INTEGER;
ALTER TABLE provider_attempts ADD COLUMN usage_cache_read INTEGER;
ALTER TABLE provider_attempts ADD COLUMN usage_cache_creation INTEGER;
ALTER TABLE provider_attempts ADD COLUMN usage_breakdown TEXT;
-- The gateway's own request id, when it sends one. Without it a provider-side request log can never
-- be matched to an attempt row by anything better than a timestamp.
ALTER TABLE provider_attempts ADD COLUMN provider_request_id TEXT;
