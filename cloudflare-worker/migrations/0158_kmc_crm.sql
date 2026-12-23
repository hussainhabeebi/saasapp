-- KMC CRM (kmc-crm.js): automation rules and their runs, per-customer pause, follow-up reminders,
-- sent-document history, permanent traveller IDs. The Worker also creates these on first use.
CREATE TABLE IF NOT EXISTS kmc_rules (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, priority INTEGER NOT NULL DEFAULT 50, trigger_on TEXT NOT NULL, conditions TEXT NOT NULL DEFAULT '[]', actions TEXT NOT NULL DEFAULT '[]', builtin TEXT, updated_at TEXT, updated_by TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS kmc_rules_builtin ON kmc_rules (client_id, builtin);
CREATE TABLE IF NOT EXISTS kmc_rule_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, rule_id INTEGER NOT NULL, rule_name TEXT NOT NULL DEFAULT '', lead_id INTEGER NOT NULL, lead_name TEXT NOT NULL DEFAULT '', event_key TEXT NOT NULL, actions TEXT NOT NULL DEFAULT '[]', from_stage TEXT, to_stage TEXT, status TEXT NOT NULL DEFAULT 'pending', error TEXT, at TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS kmc_rule_runs_once ON kmc_rule_runs (client_id, rule_id, lead_id, event_key);
CREATE INDEX IF NOT EXISTS kmc_rule_runs_at ON kmc_rule_runs (client_id, at);
CREATE TABLE IF NOT EXISTS kmc_holds (client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, until TEXT, by TEXT, at TEXT, PRIMARY KEY (client_id, lead_id));
CREATE TABLE IF NOT EXISTS kmc_reminders (client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, due TEXT NOT NULL, sent_to TEXT, at TEXT, PRIMARY KEY (client_id, lead_id, due));
CREATE TABLE IF NOT EXISTS kmc_doc_sends (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL, doc_key TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, title TEXT, recipient TEXT, traveller_no TEXT, status TEXT NOT NULL DEFAULT 'sending', error TEXT, sent_by TEXT, at TEXT NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS kmc_doc_sends_once ON kmc_doc_sends (client_id, lead_id, kind, doc_key, attempt);
CREATE TABLE IF NOT EXISTS kmc_travellers (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, traveller_no TEXT NOT NULL, phone_key TEXT NOT NULL, name_key TEXT NOT NULL DEFAULT '', name TEXT, lead_id INTEGER, booked INTEGER NOT NULL DEFAULT 0, created_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS kmc_travellers_no ON kmc_travellers (client_id, traveller_no);
CREATE UNIQUE INDEX IF NOT EXISTS kmc_travellers_who ON kmc_travellers (client_id, phone_key, name_key);
CREATE TABLE IF NOT EXISTS kmc_passenger_traveller (passenger_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, traveller_no TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kmc_seq (client_id INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (client_id, kind));
-- The receipt template's Meta review status (wa-invoice-template.js).
CREATE TABLE IF NOT EXISTS wa_receipt_tpl (client_id INTEGER PRIMARY KEY, status TEXT NOT NULL DEFAULT 'NONE', reason TEXT NOT NULL DEFAULT '', checked_at TEXT NOT NULL DEFAULT '');
