-- 🧳 Traveller Vault (traveller-vault-routes.js) — travel agency accounts. Also created lazily by the
-- Worker (tvEnsureSchema), so applying this is optional. Needs 0136_passenger_profiles.sql.
-- tv_links: a lead (the chat contact who books) ↔ a 👤 profile (a traveller), many-to-many; a row with a
-- negative lead_id remembers a traveller staff removed from that chat. tv_captures: documents customers
-- sent on WhatsApp, what was read and who they were saved to. tv_suggestions: profile facts read from
-- chats until accepted or dismissed. tv_settings: per-account switches.
CREATE TABLE IF NOT EXISTS tv_links (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, profile_id INTEGER NOT NULL, relation TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, UNIQUE(client_id, lead_id, profile_id));
CREATE INDEX IF NOT EXISTS idx_tv_links_profile ON tv_links(client_id, profile_id);
CREATE TABLE IF NOT EXISTS tv_captures (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER, phone_key TEXT NOT NULL DEFAULT '', msg_id TEXT NOT NULL, media_url TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT '', reading_json TEXT NOT NULL DEFAULT '{}', note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'reading', profile_id INTEGER, ask_json TEXT NOT NULL DEFAULT '[]', asked_at TEXT, resolved_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(client_id, msg_id));
CREATE INDEX IF NOT EXISTS idx_tv_captures_lead ON tv_captures(client_id, lead_id, id);
CREATE INDEX IF NOT EXISTS idx_tv_captures_ask ON tv_captures(client_id, phone_key, status);
CREATE TABLE IF NOT EXISTS tv_suggestions (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, profile_id INTEGER, field TEXT NOT NULL, value TEXT NOT NULL, relation TEXT NOT NULL DEFAULT '', hint TEXT NOT NULL DEFAULT '', quote TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, decided_by TEXT NOT NULL DEFAULT '', decided_at TEXT);
CREATE INDEX IF NOT EXISTS idx_tv_suggestions_lead ON tv_suggestions(client_id, lead_id, status);
CREATE TABLE IF NOT EXISTS tv_settings (client_id INTEGER PRIMARY KEY, json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL);
