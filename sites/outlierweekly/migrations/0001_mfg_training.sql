-- MFG training platform, Phase 1.
-- Apply with: wrangler d1 migrations apply mfg-training --remote

CREATE TABLE IF NOT EXISTS staff (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_norm TEXT UNIQUE NOT NULL,
  employee_id TEXT DEFAULT '',
  pin_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  acknowledged_version TEXT DEFAULT '',
  acknowledged_at INTEGER,
  verified_by TEXT DEFAULT '',
  verified_at INTEGER,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  staff_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  section TEXT,
  dish_name TEXT,
  is_allergen INTEGER NOT NULL DEFAULT 0,
  is_correct INTEGER NOT NULL,
  chosen_text TEXT NOT NULL,
  menu_version TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS exam_runs (
  id TEXT PRIMARY KEY,
  staff_id TEXT NOT NULL,
  role TEXT NOT NULL,
  menu_version TEXT NOT NULL,
  total_questions INTEGER NOT NULL,
  correct_count INTEGER NOT NULL,
  allergen_total INTEGER NOT NULL,
  allergen_correct INTEGER NOT NULL,
  passed INTEGER NOT NULL,
  duration_sec INTEGER NOT NULL,
  attestation_name TEXT NOT NULL,
  attested_at INTEGER NOT NULL,
  breakdown_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attempts_staff_created ON attempts (staff_id, created_at);
CREATE INDEX IF NOT EXISTS idx_attempts_question ON attempts (question_id);
CREATE INDEX IF NOT EXISTS idx_exam_runs_staff_created ON exam_runs (staff_id, created_at);
