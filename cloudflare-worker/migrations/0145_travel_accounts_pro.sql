-- Travel accounts, professional features: payment plans, B2B agents, supplier blocks, office expenses,
-- BSP reconciliation, attachments, staff commission, online payment events; bill check and foreign-currency columns.
-- (The worker also creates these on first use — travel-accounts.js TF_SCHEMA / TF_ALTERS.)
CREATE TABLE IF NOT EXISTS tf_plans (client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, data_json TEXT NOT NULL DEFAULT '[]', by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL DEFAULT '', PRIMARY KEY(client_id, trip_id));
CREATE TABLE IF NOT EXISTS tf_agents (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', credit_limit REAL NOT NULL DEFAULT 0, terms_days INTEGER NOT NULL DEFAULT 0, commission_pct REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', UNIQUE(client_id, name));
CREATE TABLE IF NOT EXISTS tf_blocks (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, supplier_id INTEGER NOT NULL, name TEXT NOT NULL, package TEXT NOT NULL DEFAULT '', depart_date TEXT NOT NULL DEFAULT '', release_date TEXT NOT NULL DEFAULT '', units INTEGER NOT NULL DEFAULT 0, unit_cost REAL NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', writeoff REAL NOT NULL DEFAULT 0, writeoff_date TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS tf_expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, no TEXT NOT NULL, date TEXT NOT NULL, branch TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'other', amount REAL NOT NULL, method TEXT NOT NULL DEFAULT 'Cash', payee TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'posted', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT '', decided_by TEXT NOT NULL DEFAULT '', decided_at TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '', UNIQUE(client_id, no));
CREATE TABLE IF NOT EXISTS tf_bsp (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, ticket TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'sale', date TEXT NOT NULL DEFAULT '', amount REAL NOT NULL DEFAULT 0, pax TEXT NOT NULL DEFAULT '', airline TEXT NOT NULL DEFAULT '', imported_by TEXT NOT NULL DEFAULT '', imported_at TEXT NOT NULL DEFAULT '', UNIQUE(client_id, ticket, kind));
CREATE TABLE IF NOT EXISTS tf_files (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, entity TEXT NOT NULL, entity_id INTEGER NOT NULL, trip_id INTEGER, r2_key TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT '', size INTEGER NOT NULL DEFAULT 0, by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_tf_files_ent ON tf_files(client_id, entity, entity_id);
CREATE TABLE IF NOT EXISTS tf_comm (client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, email TEXT NOT NULL, amount REAL NOT NULL, month TEXT NOT NULL, by TEXT NOT NULL DEFAULT '', at TEXT NOT NULL DEFAULT '', PRIMARY KEY(client_id, trip_id));
CREATE TABLE IF NOT EXISTS tf_pay_events (client_id INTEGER NOT NULL, txn TEXT NOT NULL, trip_id INTEGER, amount REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT '', money_id INTEGER, at TEXT NOT NULL, PRIMARY KEY(client_id, txn));
ALTER TABLE tf_lines ADD COLUMN expected REAL NOT NULL DEFAULT 0;
ALTER TABLE tf_lines ADD COLUMN bill_no TEXT NOT NULL DEFAULT '';
ALTER TABLE tf_lines ADD COLUMN bill_ok INTEGER NOT NULL DEFAULT 1;
ALTER TABLE tf_lines ADD COLUMN fc_currency TEXT NOT NULL DEFAULT '';
ALTER TABLE tf_lines ADD COLUMN fc_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE tf_lines ADD COLUMN fx_rate REAL NOT NULL DEFAULT 1;
ALTER TABLE tf_lines ADD COLUMN block_id INTEGER;
ALTER TABLE tf_money ADD COLUMN fc_currency TEXT NOT NULL DEFAULT '';
ALTER TABLE tf_money ADD COLUMN fc_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE tf_money ADD COLUMN fx_rate REAL NOT NULL DEFAULT 1;
ALTER TABLE tf_money ADD COLUMN block_id INTEGER;
ALTER TABLE tf_suppliers ADD COLUMN currency TEXT NOT NULL DEFAULT '';
