-- Settings → Voice → Voice message log: voice notes received and how each was answered, for
-- clients with their own Sarvam key. (The worker also creates this on first use — voiceLogEnsure.)
CREATE TABLE IF NOT EXISTS voice_message_log (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, phone TEXT, conv_id TEXT, event TEXT NOT NULL, text TEXT, provider TEXT, ms INTEGER, detail TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_voice_message_log_client_time ON voice_message_log(client_id, created_at DESC);
