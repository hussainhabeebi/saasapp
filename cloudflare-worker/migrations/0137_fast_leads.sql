-- ⚡ Fast Leads (cloudflare-worker/leads-d1.js) — opt-in per client from Settings → Integrations.
-- Also created lazily by the Worker (ldEnsure) the first time a client switches it on, so applying
-- this is optional. Nothing here is read for clients who never switch it on.
CREATE TABLE IF NOT EXISTS leads_d1 (id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, phone TEXT, conv_id TEXT, stage TEXT, owner TEXT, created_at TEXT, updated_at TEXT, data_json TEXT NOT NULL DEFAULT '{}', has_big INTEGER NOT NULL DEFAULT 0, nc_synced_at TEXT, pushed_at TEXT);
CREATE INDEX IF NOT EXISTS idx_leads_d1_phone ON leads_d1(client_id, phone);
CREATE INDEX IF NOT EXISTS idx_leads_d1_conv ON leads_d1(client_id, conv_id);
CREATE INDEX IF NOT EXISTS idx_leads_d1_created ON leads_d1(client_id, created_at);
CREATE INDEX IF NOT EXISTS idx_leads_d1_updated ON leads_d1(client_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_leads_d1_stage ON leads_d1(client_id, stage);
CREATE INDEX IF NOT EXISTS idx_leads_d1_owner ON leads_d1(client_id, owner);
CREATE TABLE IF NOT EXISTS leads_d1_big (lead_id INTEGER PRIMARY KEY, data_json TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS leads_d1_bigfields (name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS leads_d1_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL, client_id INTEGER NOT NULL, op TEXT NOT NULL, fields_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'pending', tries INTEGER NOT NULL DEFAULT 0, next_at TEXT NOT NULL, claim TEXT, claimed_until TEXT, last_error TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_leads_d1_outbox_due ON leads_d1_outbox(status, next_at);
CREATE INDEX IF NOT EXISTS idx_leads_d1_outbox_lead ON leads_d1_outbox(lead_id, status);
CREATE TABLE IF NOT EXISTS leads_d1_clients (client_id INTEGER PRIMARY KEY, enabled_at TEXT NOT NULL, enabled_by TEXT NOT NULL DEFAULT '', backfill_after INTEGER NOT NULL DEFAULT 0, backfill_done_at TEXT, reconcile_cursor TEXT, reconcile_at TEXT, last_error TEXT NOT NULL DEFAULT '');
