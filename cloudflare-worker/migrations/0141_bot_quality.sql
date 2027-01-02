-- Settings → Persona & Tone → 🛡️ Answer quality & safety (bot-quality.js). Also created lazily by the
-- Worker (engineBqEnsure).
-- bq_memory: what each customer already told the bot (dates, people, budget, route, name) for
--   "Never ask twice", and what they asked for last visit for "Remember returning customers".
CREATE TABLE IF NOT EXISTS bq_memory (client_id INTEGER NOT NULL, phone TEXT NOT NULL, facts_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL, PRIMARY KEY (client_id, phone));
-- bq_corrections: a team member replied right after a bot reply → the pair the bot learns from
--   ("Learn from staff corrections", newest 200 kept per account).
CREATE TABLE IF NOT EXISTS bq_corrections (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, conv_id TEXT NOT NULL DEFAULT '', customer_text TEXT NOT NULL DEFAULT '', bot_text TEXT NOT NULL, staff_text TEXT NOT NULL, staff_name TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_bq_corrections_client ON bq_corrections (client_id, created_at);
-- bq_usage: today's counters for "Daily limits" (key 'day', 'ai' or 'chat:<conversation>').
CREATE TABLE IF NOT EXISTS bq_usage (client_id INTEGER NOT NULL, day TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (client_id, day, key));
