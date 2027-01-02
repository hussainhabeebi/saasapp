-- AI Reply plan rules (ai-reply-access.js). Also created lazily by the Worker (aiAccessEnsure).
-- ai_reply_access: one row per client on the new rules (policy 'v1', added at signup) or with the
--   Leadvyne admin On/Off switch set. Clients with no row keep their old behaviour.
CREATE TABLE IF NOT EXISTS ai_reply_access (client_id INTEGER PRIMARY KEY, policy TEXT NOT NULL DEFAULT '', admin_enabled INTEGER NOT NULL DEFAULT 1, free_until TEXT, admin_allow INTEGER NOT NULL DEFAULT 0, admin_allow_until TEXT, was_active INTEGER NOT NULL DEFAULT 0, last_limit INTEGER, grace_started_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT);
-- ai_reply_channels: the channels (Chatwoot inboxes) holding one of the plan's AI Reply slots.
CREATE TABLE IF NOT EXISTS ai_reply_channels (client_id INTEGER NOT NULL, inbox_id INTEGER NOT NULL, claimed_at TEXT NOT NULL, PRIMARY KEY (client_id, inbox_id));
-- ai_reply_access_log: every admin change (switch, extend, manual allow), newest first in the admin panel.
CREATE TABLE IF NOT EXISTS ai_reply_access_log (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT, reason TEXT, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_ai_reply_access_log_client ON ai_reply_access_log (client_id, id);
