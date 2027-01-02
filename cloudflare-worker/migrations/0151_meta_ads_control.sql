-- Insights → 🎯 Meta Ads (meta-ads-control.js): control settings + runtime state per account, the
-- pauses LeadVyne makes and takes back itself (dayparting, monthly limit), and the reviews of
-- self-applied rule changes. meta-ads-control.js also creates these at runtime (mcEnsureSchema).
CREATE TABLE IF NOT EXISTS meta_ads_control (client_id INTEGER PRIMARY KEY, config_json TEXT NOT NULL DEFAULT '{}', state_json TEXT NOT NULL DEFAULT '{}', active INTEGER NOT NULL DEFAULT 0, last_tick_at TEXT, updated_at TEXT);
CREATE INDEX IF NOT EXISTS idx_meta_ads_control_active ON meta_ads_control(active, last_tick_at);
CREATE TABLE IF NOT EXISTS meta_ads_holds (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, kind TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL, target_name TEXT, action_id INTEGER, held_at TEXT NOT NULL, released_at TEXT, note TEXT);
CREATE INDEX IF NOT EXISTS idx_meta_ads_holds_client ON meta_ads_holds(client_id, kind, released_at);
CREATE TABLE IF NOT EXISTS meta_ads_reviews (action_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL, target_name TEXT, metric TEXT NOT NULL, op TEXT, baseline REAL, after_value REAL, days INTEGER NOT NULL DEFAULT 7, review_at TEXT NOT NULL, done_at TEXT, outcome TEXT);
CREATE INDEX IF NOT EXISTS idx_meta_ads_reviews_due ON meta_ads_reviews(client_id, done_at, review_at);
