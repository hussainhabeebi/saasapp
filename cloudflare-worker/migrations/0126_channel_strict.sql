-- Channels → Connected Channels → 🔒 Strict: a strict channel's leads and chats are visible only to
-- its assigned user and the account owner — admins and general managers included in the hiding.
--
-- The `strict` column (and bot_reply_disabled) on channel_inbox_assignments is added at runtime by
-- ensureInboxAssignmentsTable in worker.js, so it already exists on live databases. SQLite has no
-- "ADD COLUMN IF NOT EXISTS", and repeating the ALTER here failed with
-- "duplicate column name: strict", so this migration is intentionally a no-op.
SELECT 1;
