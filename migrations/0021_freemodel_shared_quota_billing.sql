-- 0021 — FreeModel endpoints are billed as a shared free quota pool.
--
-- The zero-spend gate accepts a verified endpoint only when its billing status is one of the free
-- kinds; "free" was not one of them, so every FreeModel call was refused before it was attempted.
-- These four endpoints draw on one account-level free allowance, which is what free_shared_quota means.
UPDATE model_endpoints
SET billing_status = 'free_shared_quota', updated_at = '2026-12-07T11:00:00.000Z'
WHERE endpoint_id IN ('ep_fm_gpt62_astra', 'ep_fm_deepseek_v41', 'ep_fm_claude_haiku55', 'ep_fm_gpt6_luna');
