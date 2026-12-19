-- ⚡ Fast Ecom (cloudflare-worker/ecom-d1.js) — D1 primary for ecommerce orders of clients who switched
-- it on (or new signups). Also created lazily by the Worker (ecEnsure), so applying this is optional.
CREATE TABLE IF NOT EXISTS ecom_d1_rows (kind TEXT NOT NULL, id INTEGER NOT NULL, client_id TEXT NOT NULL, table_id TEXT NOT NULL, nocodb_id INTEGER, data_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (kind, id));
CREATE INDEX IF NOT EXISTS idx_ecom_d1_rows_client ON ecom_d1_rows(kind, client_id, deleted, id);
CREATE TABLE IF NOT EXISTS ecom_d1_clients (client_id TEXT NOT NULL, kind TEXT NOT NULL, table_id TEXT NOT NULL, state TEXT NOT NULL, enabled_at TEXT NOT NULL, enabled_by TEXT NOT NULL DEFAULT '', copy_pass INTEGER NOT NULL DEFAULT 1, copy_offset INTEGER NOT NULL DEFAULT 0, copy_done_at TEXT, switched_at TEXT, last_error TEXT NOT NULL DEFAULT '', PRIMARY KEY (client_id, kind));
CREATE TABLE IF NOT EXISTS ecom_d1_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, row_id INTEGER NOT NULL, client_id TEXT NOT NULL, table_id TEXT NOT NULL, op TEXT NOT NULL, fields_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'pending', tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, claimed_until INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_ecom_d1_outbox_due ON ecom_d1_outbox(status, next_at);
CREATE INDEX IF NOT EXISTS idx_ecom_d1_outbox_row ON ecom_d1_outbox(kind, row_id, status);
CREATE TABLE IF NOT EXISTS ecom_d1_seq (kind TEXT PRIMARY KEY, next_id INTEGER NOT NULL);
