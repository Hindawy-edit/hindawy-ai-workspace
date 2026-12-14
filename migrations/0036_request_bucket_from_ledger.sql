-- Phase 4.1 follow-up: request buckets were seeded from provider_attempts, which only starts when the
-- attempt log started, so a bucket could report 5 OpenRouter requests on a day the reservation ledger
-- had already recorded 38. Reconcile every request bucket with the ledger, keeping the larger of the
-- two so a bucket that already counted more is never lowered.
UPDATE quota_buckets
   SET used = max(used, COALESCE((SELECT COUNT(*) FROM usage_ledger l
                                   WHERE l.provider = quota_buckets.provider
                                     AND l.day = quota_buckets.window_key), 0)),
       updated_at = datetime('now')
 WHERE metric = 'requests' AND window = 'day';

UPDATE quota_buckets
   SET used = max(used, COALESCE((SELECT COUNT(*) FROM usage_ledger l
                                   WHERE l.provider = quota_buckets.provider
                                     AND l.minute = quota_buckets.window_key), 0)),
       updated_at = datetime('now')
 WHERE metric = 'requests' AND window = 'minute';
