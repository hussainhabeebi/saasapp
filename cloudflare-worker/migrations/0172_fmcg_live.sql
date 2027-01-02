-- 🌶️ FMCG order flow: when our team last wrote in a chat, and which turn is answering it now
-- (ecom-fmcg-store.js). The Worker also makes it on first use.
CREATE TABLE IF NOT EXISTS fmcg_live (client_id INTEGER NOT NULL, phone TEXT NOT NULL, staff_at TEXT, turn_at TEXT, PRIMARY KEY (client_id, phone));
