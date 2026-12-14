-- Fixed slot registry for the shared pool. A count-then-insert can over-admit two calls that read
-- the same free count in the same millisecond; a pre-seeded registry plus one conditional UPDATE
-- makes admission a single atomic statement, and a lease_id-matched release stops an old request
-- from freeing a slot that now belongs to a newer one.
CREATE TABLE IF NOT EXISTS pool_slot_registry (
  pool_name TEXT NOT NULL,
  lane TEXT NOT NULL,
  slot_number INTEGER NOT NULL,
  lease_id TEXT,
  owner_id TEXT,
  expires_at INTEGER,
  PRIMARY KEY (pool_name, lane, slot_number)
);

INSERT OR IGNORE INTO pool_slot_registry (pool_name, lane, slot_number, lease_id, owner_id, expires_at) VALUES
  ('shared', 'interactive', 1, NULL, NULL, NULL),
  ('shared', 'interactive', 2, NULL, NULL, NULL),
  ('shared', 'interactive', 3, NULL, NULL, NULL),
  ('shared', 'background', 1, NULL, NULL, NULL),
  ('shared', 'background', 2, NULL, NULL, NULL);
