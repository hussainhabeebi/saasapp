-- 🏔️ KMC skin (frontend/kmc.html) → Trip Accounts: trips, departure batches, passengers, instalment
-- payments, expenses, receipts and the change history. Also created lazily by the Worker
-- (kmc-trips.js kmcEnsureSchema), so applying this is optional.
CREATE TABLE IF NOT EXISTS kmc_settings (client_id INTEGER PRIMARY KEY, json TEXT NOT NULL DEFAULT '{}', updated_at TEXT, updated_by TEXT);
CREATE TABLE IF NOT EXISTS kmc_seq (client_id INTEGER NOT NULL, kind TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (client_id, kind));
CREATE TABLE IF NOT EXISTS kmc_trips (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, name TEXT NOT NULL, notes TEXT, status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT, created_by TEXT, updated_at TEXT, updated_by TEXT);
CREATE TABLE IF NOT EXISTS kmc_departures (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, trip_id INTEGER NOT NULL, code TEXT NOT NULL, depart_date TEXT, return_date TEXT,
  coordinator TEXT, status TEXT, capacity INTEGER, notes TEXT, created_at TEXT, created_by TEXT, updated_at TEXT, updated_by TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS kmc_departures_code ON kmc_departures (client_id, code);
CREATE TABLE IF NOT EXISTS kmc_passengers (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, booking_no TEXT NOT NULL, departure_id INTEGER NOT NULL, name TEXT NOT NULL,
  phone TEXT, email TEXT, plan TEXT, package_cost REAL NOT NULL DEFAULT 0, notes TEXT, lead_id INTEGER, status TEXT NOT NULL DEFAULT 'active', cancel_reason TEXT,
  created_at TEXT, created_by TEXT, updated_at TEXT, updated_by TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS kmc_passengers_no ON kmc_passengers (client_id, booking_no);
CREATE INDEX IF NOT EXISTS kmc_passengers_dep ON kmc_passengers (client_id, departure_id);
CREATE TABLE IF NOT EXISTS kmc_payments (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, passenger_id INTEGER NOT NULL, instalment TEXT NOT NULL, amount REAL NOT NULL,
  paid_on TEXT, method TEXT, reference TEXT, ref_key TEXT, received_by TEXT, notes TEXT, status TEXT NOT NULL DEFAULT 'pending', receipt_no TEXT,
  verified_by TEXT, verified_at TEXT, reversed_by TEXT, reversed_at TEXT, reverse_reason TEXT, created_at TEXT, created_by TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS kmc_payments_receipt ON kmc_payments (client_id, receipt_no);
CREATE INDEX IF NOT EXISTS kmc_payments_pax ON kmc_payments (client_id, passenger_id);
CREATE TABLE IF NOT EXISTS kmc_expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, departure_id INTEGER NOT NULL, spent_on TEXT, category TEXT, amount REAL NOT NULL,
  vendor TEXT, bill_no TEXT, remarks TEXT, status TEXT NOT NULL DEFAULT 'active', reversed_by TEXT, reversed_at TEXT, reverse_reason TEXT,
  created_at TEXT, created_by TEXT, updated_at TEXT, updated_by TEXT);
CREATE TABLE IF NOT EXISTS kmc_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, entity TEXT, entity_id INTEGER, action TEXT, detail TEXT, by TEXT, at TEXT);
CREATE INDEX IF NOT EXISTS kmc_audit_ent ON kmc_audit (client_id, entity, entity_id);
