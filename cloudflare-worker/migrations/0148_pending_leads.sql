-- New leads NocoDB couldn't create (timeout / 5xx / down), with the messages of that turn. The
-- every-minute cron creates each lead once NocoDB answers again and replays the messages into
-- Chats. See pending-leads.js. (pending-leads.js also creates this table itself if it's missing.)
CREATE TABLE IF NOT EXISTS pending_leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL,
  phone TEXT NOT NULL,
  body_json TEXT NOT NULL DEFAULT '{}',
  messages_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  tries INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  lead_id INTEGER,
  last_error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pending_leads_due ON pending_leads(status, next_at);
CREATE INDEX IF NOT EXISTS idx_pending_leads_phone ON pending_leads(client_id, phone, status);
