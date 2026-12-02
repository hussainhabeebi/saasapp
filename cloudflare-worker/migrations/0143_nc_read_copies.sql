-- Last good answer of each NocoDB read made through the dashboard's /nocodb/* passthrough, per
-- client and exact request, served when NocoDB doesn't answer (nc-read-copy.js). The Worker also
-- creates this on first use; this migration is for fresh databases.
CREATE TABLE IF NOT EXISTS nc_read_copies (client_id TEXT NOT NULL, req_key TEXT NOT NULL, body BLOB NOT NULL, hash TEXT NOT NULL, saved_at TEXT NOT NULL, PRIMARY KEY (client_id, req_key));
CREATE INDEX IF NOT EXISTS idx_nc_read_copies_saved ON nc_read_copies(saved_at);
