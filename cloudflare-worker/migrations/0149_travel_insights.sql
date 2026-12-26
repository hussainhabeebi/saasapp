-- 🧾 Travel Insights (travel-insights.js) — D1 only: one row per travel enquiry (customer code, phone
-- country, Not Saved, route + destination country, travel date, lowest fare, WhatsApp times) for the
-- customer card and the country-wise dashboard, plus staff follow-ups with reminders. The Worker also
-- creates these on first use (tiEnsure), so applying this file is optional.

CREATE TABLE IF NOT EXISTS travel_enquiries (
  client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL, customer_code TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '', phone_iso TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '',
  saved INTEGER NOT NULL DEFAULT 0, photo_url TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL DEFAULT '', destination TEXT NOT NULL DEFAULT '', dest_iso TEXT NOT NULL DEFAULT '',
  route TEXT NOT NULL DEFAULT '', travel_date TEXT NOT NULL DEFAULT '', return_date TEXT NOT NULL DEFAULT '',
  enquiry_type TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '',
  lowest_fare REAL, fare_currency TEXT NOT NULL DEFAULT '', fare_note TEXT NOT NULL DEFAULT '', fare_at TEXT NOT NULL DEFAULT '',
  first_in_at TEXT NOT NULL DEFAULT '', last_in_at TEXT NOT NULL DEFAULT '', last_out_at TEXT NOT NULL DEFAULT '',
  first_reply_at TEXT NOT NULL DEFAULT '', first_reply_secs INTEGER, msgs_in INTEGER NOT NULL DEFAULT 0, msgs_out INTEGER NOT NULL DEFAULT 0,
  last_agent_at TEXT NOT NULL DEFAULT '', last_agent_name TEXT NOT NULL DEFAULT '',
  created_day TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (client_id, lead_id));
CREATE INDEX IF NOT EXISTS idx_tenq_phone_country ON travel_enquiries(client_id, phone_iso, created_day);
CREATE INDEX IF NOT EXISTS idx_tenq_dest_country ON travel_enquiries(client_id, dest_iso, created_day);
CREATE INDEX IF NOT EXISTS idx_tenq_day ON travel_enquiries(client_id, created_day);
CREATE INDEX IF NOT EXISTS idx_tenq_phone ON travel_enquiries(client_id, phone);
CREATE INDEX IF NOT EXISTS idx_tenq_code ON travel_enquiries(client_id, customer_code);
CREATE TABLE IF NOT EXISTS travel_insights_sync (client_id INTEGER PRIMARY KEY, lead_cursor TEXT NOT NULL DEFAULT '', msg_cursor INTEGER NOT NULL DEFAULT 0, quote_cursor TEXT NOT NULL DEFAULT '', synced_at TEXT);
CREATE TABLE IF NOT EXISTS travel_customer_seq (client_id INTEGER PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS travel_followups (
  id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, lead_id INTEGER NOT NULL,
  due_at TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', assignee TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'scheduled', notified_at TEXT, done_at TEXT,
  created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_tfu_due ON travel_followups(status, due_at);
CREATE INDEX IF NOT EXISTS idx_tfu_lead ON travel_followups(client_id, lead_id, status);
CREATE INDEX IF NOT EXISTS idx_lm_client_rowid ON lead_messages(client_id, id);
