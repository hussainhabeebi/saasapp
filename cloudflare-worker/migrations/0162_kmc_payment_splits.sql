-- ☑️ KMC: one payment for several passengers (kmc-many.js). Each passenger keeps a payment row of their own; this
-- only says which rows came in together. Also created lazily by the Worker, so applying this is optional.
CREATE TABLE IF NOT EXISTS kmc_payment_splits (payment_id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, split_no TEXT NOT NULL, pax INTEGER NOT NULL, paid_by TEXT);
CREATE INDEX IF NOT EXISTS kmc_payment_splits_no ON kmc_payment_splits (client_id, split_no);
