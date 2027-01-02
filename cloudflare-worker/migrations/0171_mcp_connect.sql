-- Claude connector (mcp-oauth.js). Also created on first use.
-- mcp_auth: one sign-in being approved, then its single-use code. mcp_grants: one connected app.
CREATE TABLE IF NOT EXISTS mcp_auth (
  id TEXT PRIMARY KEY, app_name TEXT NOT NULL DEFAULT '', issuer TEXT NOT NULL, oauth_client TEXT NOT NULL, redirect_uri TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT '', challenge TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '', expires_at INTEGER NOT NULL,
  client_id INTEGER, email TEXT, code_hash TEXT, grant_id TEXT
);
CREATE INDEX IF NOT EXISTS ix_mcp_auth_code ON mcp_auth(code_hash);
CREATE TABLE IF NOT EXISTS mcp_grants (
  id TEXT PRIMARY KEY, client_id INTEGER NOT NULL, email TEXT NOT NULL, app_name TEXT NOT NULL DEFAULT '',
  oauth_client TEXT NOT NULL, scope TEXT NOT NULL, gen INTEGER NOT NULL DEFAULT 1, gen_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL, revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS ix_mcp_grants_client ON mcp_grants(client_id, email);
