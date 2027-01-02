-- Leadvyne Admin → Edit client → "Custom dashboard", kept in D1 instead of a NocoDB column.
-- custom_dashboard: '' = standard dashboard; 'flight-crm' = flight-crm.html (dashboard.html opens it).
-- A client with no row keeps the legacy NocoDB clients.custom_dashboard value, if any.
-- Also created lazily by the Worker (worker.js ensureClientDashboards), so applying this is optional.
CREATE TABLE IF NOT EXISTS client_dashboards (
  client_id INTEGER PRIMARY KEY,
  custom_dashboard TEXT NOT NULL DEFAULT '',
  updated_at TEXT,
  updated_by TEXT
);
