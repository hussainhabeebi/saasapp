-- ✉️ Email Inbox (mail-inbox.js MAIL_SCHEMA; also created on first use). SETUP.md "Email Inbox".
CREATE TABLE IF NOT EXISTS mail_accounts (
    client_id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL DEFAULT 1, mailboxes TEXT NOT NULL DEFAULT '',
    verified_at INTEGER NOT NULL DEFAULT 0, last_received_at INTEGER NOT NULL DEFAULT 0, confirm_code TEXT NOT NULL DEFAULT '', confirm_link TEXT NOT NULL DEFAULT '', confirm_at INTEGER NOT NULL DEFAULT 0,
    send_mode TEXT NOT NULL DEFAULT '', smtp_host TEXT NOT NULL DEFAULT '', smtp_user TEXT NOT NULL DEFAULT '', smtp_pass_enc TEXT NOT NULL DEFAULT '', from_email TEXT NOT NULL DEFAULT '', from_name TEXT NOT NULL DEFAULT '',
    signature TEXT NOT NULL DEFAULT '', auto_draft INTEGER NOT NULL DEFAULT 1, create_leads INTEGER NOT NULL DEFAULT 1, followup_on INTEGER NOT NULL DEFAULT 1, followup_days INTEGER NOT NULL DEFAULT 3,
    quiet_hours INTEGER NOT NULL DEFAULT 72, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mail_threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, subject TEXT NOT NULL DEFAULT '', folder TEXT NOT NULL DEFAULT 'review', tag TEXT NOT NULL DEFAULT 'other', tag_by TEXT NOT NULL DEFAULT '', confidence REAL NOT NULL DEFAULT 0,
    reason TEXT NOT NULL DEFAULT '', contact_email TEXT NOT NULL DEFAULT '', contact_name TEXT NOT NULL DEFAULT '', contact_phone TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '', urgency TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT '',
    lead_id INTEGER NOT NULL DEFAULT 0, assignee TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', unread INTEGER NOT NULL DEFAULT 1, last_at INTEGER NOT NULL, last_dir TEXT NOT NULL DEFAULT 'in', preview TEXT NOT NULL DEFAULT '', has_files INTEGER NOT NULL DEFAULT 0,
    draft_text TEXT NOT NULL DEFAULT '', draft_src TEXT NOT NULL DEFAULT '', followups INTEGER NOT NULL DEFAULT 0, send_failed INTEGER NOT NULL DEFAULT 0, invoice_json TEXT NOT NULL DEFAULT '', bill_id INTEGER NOT NULL DEFAULT 0,
    first_reply_at INTEGER NOT NULL DEFAULT 0, first_reply_by TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ix_mail_threads_list ON mail_threads(client_id, folder, status, last_at DESC);
CREATE INDEX IF NOT EXISTS ix_mail_threads_out ON mail_threads(last_dir, status, last_at);
CREATE INDEX IF NOT EXISTS ix_mail_threads_spam ON mail_threads(folder, last_at);
CREATE TABLE IF NOT EXISTS mail_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, thread_id INTEGER NOT NULL, dir TEXT NOT NULL, message_id TEXT NOT NULL, refs TEXT NOT NULL DEFAULT '', from_email TEXT NOT NULL DEFAULT '', from_name TEXT NOT NULL DEFAULT '',
    to_json TEXT NOT NULL DEFAULT '[]', cc_json TEXT NOT NULL DEFAULT '[]', reply_to TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', quoted TEXT NOT NULL DEFAULT '', store_key TEXT NOT NULL DEFAULT '', has_html INTEGER NOT NULL DEFAULT 0,
    files_json TEXT NOT NULL DEFAULT '[]', auto INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'received', error TEXT NOT NULL DEFAULT '', tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0, sent_by TEXT NOT NULL DEFAULT '',
    ai_state TEXT NOT NULL DEFAULT '', ai_tries INTEGER NOT NULL DEFAULT 0, ai_next INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS ux_mail_messages_mid ON mail_messages(client_id, message_id);
CREATE INDEX IF NOT EXISTS ix_mail_messages_thread ON mail_messages(thread_id, at);
CREATE INDEX IF NOT EXISTS ix_mail_messages_ai ON mail_messages(ai_state, ai_next);
CREATE INDEX IF NOT EXISTS ix_mail_messages_send ON mail_messages(status, next_at);
CREATE INDEX IF NOT EXISTS ix_mail_messages_when ON mail_messages(client_id, at);
CREATE TABLE IF NOT EXISTS mail_contacts (client_id INTEGER NOT NULL, email TEXT NOT NULL, lead_id INTEGER NOT NULL DEFAULT 0, claim_at INTEGER NOT NULL DEFAULT 0, trusted INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (client_id, email));
CREATE TABLE IF NOT EXISTS mail_rules (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL, tag TEXT NOT NULL, created_by TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, UNIQUE (client_id, kind, value));
