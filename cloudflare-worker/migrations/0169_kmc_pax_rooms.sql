-- 🛏️ KMC: the room sharing of a passenger (kmc-rooms.js): double, triple or quad. No row = not chosen.
-- Also created lazily by the Worker, so applying this is optional.
CREATE TABLE IF NOT EXISTS kmc_pax_rooms (passenger_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, room TEXT NOT NULL);
