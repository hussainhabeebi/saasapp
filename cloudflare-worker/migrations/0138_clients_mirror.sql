-- Worker copy of the NocoDB Clients table (cloudflare-worker/clients-d1.js) — used only when NocoDB
-- doesn't answer, so login and inbound messages keep working. Also created lazily by the Worker
-- (cmEnsure), so applying this is optional.
CREATE TABLE IF NOT EXISTS clients_mirror (id INTEGER PRIMARY KEY, authentik_email TEXT NOT NULL DEFAULT '', team_emails TEXT NOT NULL DEFAULT '', webhook_secret TEXT NOT NULL DEFAULT '', row_json TEXT NOT NULL, synced_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_clients_mirror_email ON clients_mirror(authentik_email);
CREATE INDEX IF NOT EXISTS idx_clients_mirror_secret ON clients_mirror(webhook_secret);
