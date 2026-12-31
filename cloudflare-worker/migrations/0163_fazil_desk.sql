-- Fazil Desk (fazil.ai's own dashboard, fazil-routes.js): which accounts Leadvyne Admin gave it to.
-- New table only. The Worker also creates it on first use.
CREATE TABLE IF NOT EXISTS fd_settings (client_id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, data_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '');
