-- Login rate limiting (audit Batch 2).
-- One row per (route, ip, name) key. Five failures inside the window lock the
-- key for fifteen minutes. A successful login deletes the row.
-- Apply with: wrangler d1 migrations apply mfg-training --remote

CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_locked ON login_attempts (locked_until);
