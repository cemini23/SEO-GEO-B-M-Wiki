-- Live menu editor, Phase 3.
-- Baseline menu stays in src/mfg-data.js and src/mfg-bev.js. These tables hold
-- only the deltas: edited/custom items and the publish history.
-- Apply with: wrangler d1 migrations apply mfg-training --remote

CREATE TABLE IF NOT EXISTS menu_overrides (
  item_key TEXT PRIMARY KEY,
  item_type TEXT NOT NULL,
  action TEXT NOT NULL,
  payload_json TEXT,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS menu_changelog (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version TEXT NOT NULL,
  summary TEXT NOT NULL,
  item_name TEXT DEFAULT '',
  require_reack INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_menu_changelog_created ON menu_changelog (created_at DESC);
