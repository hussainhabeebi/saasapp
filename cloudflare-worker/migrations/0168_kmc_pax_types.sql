-- KMC group bookings: adults, children and infants, each with their own rate (kmc-groups.js). A passenger without a
-- row here is an adult. Also created lazily by the Worker, so applying this is optional.
CREATE TABLE IF NOT EXISTS kmc_pax_types (passenger_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, type TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kmc_group_rates (group_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, child REAL, infant REAL);
