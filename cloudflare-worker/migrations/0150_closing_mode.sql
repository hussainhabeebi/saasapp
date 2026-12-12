-- 🎯 Closing Mode (closing-mode.js): per-account settings, one row per lead in closing mode, and an
-- event log (entries, stage moves, follow-ups, concessions, payment link opens/payments).
-- Applying this file is optional: closing-mode.js creates the same tables lazily (cmEnsureSchema).
-- No ALTERs here, so re-applying can never fail on a duplicate column.
CREATE TABLE IF NOT EXISTS closing_settings (client_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, enabled_at TEXT, config TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT, sweep_lock_until TEXT, last_run_at TEXT, last_result TEXT);
CREATE TABLE IF NOT EXISTS closing_leads (client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, mode TEXT NOT NULL DEFAULT 'full', stage TEXT NOT NULL DEFAULT 'quoted',
  trigger TEXT, quoted_amount REAL, quoted_item TEXT, currency TEXT, quoted_at TEXT, quote_expires_at TEXT, started_at TEXT,
  blocker TEXT, parked_until TEXT, followups_sent INTEGER NOT NULL DEFAULT 0, followups_since_reply INTEGER NOT NULL DEFAULT 0, last_followup_at TEXT,
  last_customer_at TEXT, last_bot_at TEXT, concessions_json TEXT NOT NULL DEFAULT '[]',
  pay_link_id TEXT, pay_link_url TEXT, pay_token TEXT, pay_amount REAL, pay_link_at TEXT, pay_link_opened_at TEXT, pay_paid_at TEXT, unpaid_nudged_at TEXT, link_resent_at TEXT,
  alerted_at TEXT, closed_at TEXT, closed_reason TEXT, next_due_at TEXT, updated_at TEXT, PRIMARY KEY (client_id, lead_id));
CREATE INDEX IF NOT EXISTS idx_closing_leads_open ON closing_leads (client_id, stage, next_due_at);
CREATE INDEX IF NOT EXISTS idx_closing_leads_token ON closing_leads (pay_token);
CREATE TABLE IF NOT EXISTS closing_events (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT);
CREATE INDEX IF NOT EXISTS idx_closing_events_lead ON closing_events (client_id, lead_id, at);
