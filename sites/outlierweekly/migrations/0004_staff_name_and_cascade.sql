-- Duplicate staff names (audit Batch 4).
-- Two people with the same name may register if their PINs differ. Login
-- matches name + PIN hash. Child rows are cleaned up when a staff row goes.

ALTER TABLE staff RENAME TO staff_old;

CREATE TABLE staff (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_norm TEXT NOT NULL,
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

INSERT INTO staff (
  id, name, name_norm, employee_id, pin_hash, role, acknowledged_version,
  acknowledged_at, verified_by, verified_at, created_at, last_seen_at
)
SELECT
  id, name, name_norm, employee_id, pin_hash, role, acknowledged_version,
  acknowledged_at, verified_by, verified_at, created_at, last_seen_at
FROM staff_old;

DROP TABLE staff_old;

CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_name_pin ON staff (name_norm, pin_hash);
CREATE INDEX IF NOT EXISTS idx_staff_name ON staff (name_norm);

CREATE TRIGGER IF NOT EXISTS staff_delete_attempts
AFTER DELETE ON staff
BEGIN
  DELETE FROM attempts WHERE staff_id = OLD.id;
END;

CREATE TRIGGER IF NOT EXISTS staff_delete_exam_runs
AFTER DELETE ON staff
BEGIN
  DELETE FROM exam_runs WHERE staff_id = OLD.id;
END;
