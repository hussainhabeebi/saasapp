-- Bot replies Chatwoot couldn't take right now, sent again once it answers
-- (cloudflare-worker/chatwoot-outbox.js). Also created lazily by the Worker (cwoEnsure).
CREATE TABLE IF NOT EXISTS chatwoot_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, conv_id TEXT NOT NULL, content TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, claimed_until INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_chatwoot_outbox_due ON chatwoot_outbox(status, next_at);
CREATE INDEX IF NOT EXISTS idx_chatwoot_outbox_client ON chatwoot_outbox(client_id, status);
