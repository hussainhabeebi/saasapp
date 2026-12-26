-- Follow-up V3 · Campaign builder (followup-v3-builder.js): hand-built drip campaigns per pipeline
-- stage. fbEnsureSchema also creates all of this lazily, so a deploy that hasn't run this migration
-- still works.

-- One row per campaign. nodes_json / trigger_json / settings_json = the draft being edited;
-- version = the latest published version (followup_v3_sequence_versions). status: draft, published,
-- paused, archived, deleted. priority orders campaigns that start at the same stage (lower wins).
-- baseline_at = when the first sweep after the first publish marked leads already at the stage.
CREATE TABLE IF NOT EXISTS followup_v3_sequences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  priority INTEGER NOT NULL DEFAULT 100,
  trigger_json TEXT NOT NULL DEFAULT '{}',
  settings_json TEXT NOT NULL DEFAULT '{}',
  nodes_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  baseline_at TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fv3_sequences_client ON followup_v3_sequences(client_id, status);

-- Each published version, frozen. Enrolments run the version they started on.
CREATE TABLE IF NOT EXISTS followup_v3_sequence_versions (
  sequence_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  client_id INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  trigger_json TEXT NOT NULL,
  settings_json TEXT NOT NULL,
  nodes_json TEXT NOT NULL,
  published_by TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL,
  PRIMARY KEY(sequence_id, version)
);

-- One row per lead per stage visit per campaign. status: active, paused, completed, exited, skipped
-- (already at the stage when the campaign went live). path = the next step to run, anchor_at = when
-- the previous step finished (waits count from it). left_at = the lead left `stage`.
CREATE TABLE IF NOT EXISTS followup_v3_enrollments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL,
  lead_id INTEGER NOT NULL,
  sequence_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  stage TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  path TEXT,
  anchor_at TEXT,
  entered_at TEXT NOT NULL,
  left_at TEXT,
  next_due_at TEXT,
  next_label TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  exit_reason TEXT NOT NULL DEFAULT '',
  last_send_at TEXT,
  sends INTEGER NOT NULL DEFAULT 0,
  retries INTEGER NOT NULL DEFAULT 0,
  defer_until TEXT,
  history_json TEXT NOT NULL DEFAULT '[]',
  lead_name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'stage',
  by_email TEXT NOT NULL DEFAULT '',
  ended_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fv3_enrollments_client ON followup_v3_enrollments(client_id, status);
CREATE INDEX IF NOT EXISTS idx_fv3_enrollments_lead ON followup_v3_enrollments(client_id, lead_id, sequence_id);
CREATE INDEX IF NOT EXISTS idx_fv3_enrollments_seq ON followup_v3_enrollments(sequence_id, status);

-- Campaign messages in the follow-up send log (kind 'custom', step 50) are tagged with
-- followup_sends.seq_id / seq_node and indexed by idx_followup_sends_seq. Those columns are NOT added
-- here: fbEnsureSchema adds them at runtime (skipping a duplicate column), and SQLite has no
-- ADD COLUMN IF NOT EXISTS, so an ALTER here fails with "duplicate column name: seq_id" on any
-- database the Worker has already touched. No ALTERs here, so re-applying can never fail.
