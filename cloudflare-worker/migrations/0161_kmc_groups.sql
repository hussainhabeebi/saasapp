-- 👥 KMC group bookings (kmc-groups.js): one leader, many passengers, payments shared between them; refunds and
-- adjustments of cancelled passengers. Also created lazily by the Worker, so applying this is optional.
CREATE TABLE IF NOT EXISTS kmc_groups (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, group_no TEXT NOT NULL, departure_id INTEGER NOT NULL, leader_id INTEGER, rate REAL NOT NULL DEFAULT 0, notes TEXT,
    created_at TEXT, created_by TEXT, updated_at TEXT, updated_by TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS kmc_groups_no ON kmc_groups (client_id, group_no);
CREATE TABLE IF NOT EXISTS kmc_group_members (passenger_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, group_id INTEGER NOT NULL, named INTEGER NOT NULL DEFAULT 1, at TEXT);
CREATE INDEX IF NOT EXISTS kmc_group_members_grp ON kmc_group_members (client_id, group_id);
CREATE TABLE IF NOT EXISTS kmc_group_payments (payment_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, group_id INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS kmc_group_payments_grp ON kmc_group_payments (client_id, group_id);
CREATE TABLE IF NOT EXISTS kmc_moves (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, move_no TEXT, kind TEXT NOT NULL, group_id INTEGER, payment_id INTEGER, src_move_id INTEGER, from_passenger INTEGER, to_passenger INTEGER,
    amount REAL NOT NULL, moved_on TEXT, method TEXT, reference TEXT, note TEXT, status TEXT NOT NULL DEFAULT 'active', by TEXT, at TEXT, reversed_by TEXT, reversed_at TEXT, reverse_reason TEXT);
CREATE INDEX IF NOT EXISTS kmc_moves_from ON kmc_moves (client_id, from_passenger);
CREATE INDEX IF NOT EXISTS kmc_moves_to ON kmc_moves (client_id, to_passenger);
