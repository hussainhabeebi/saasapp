-- Settings → Persona & Tone → 🧠 Smarter WhatsApp agent → "Learn our voice" (bot-persona.js).
-- Replies the team types in Chatwoot (source 'agent', newest 150 kept per account) and samples the
-- business adds or edits itself (source 'manual', never trimmed). Enabled samples are shown to the
-- AI as tone examples. Also created lazily by the Worker (engineBpEnsureVoice).
CREATE TABLE IF NOT EXISTS bot_voice_samples (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, text TEXT NOT NULL, customer_text TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'agent', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_bot_voice_samples_client ON bot_voice_samples (client_id, source, created_at);
