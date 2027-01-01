-- 🧒 KMC: adults, children and infants (kmc-groups.js). A passenger without a row is an adult; a group's rate per adult
-- stays on kmc_groups. Also created lazily by the Worker, so applying this is optional.
CREATE TABLE IF NOT EXISTS kmc_pax_types (passenger_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, type TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kmc_group_rates (group_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, child_rate REAL, infant_rate REAL);
