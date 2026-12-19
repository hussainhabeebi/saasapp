-- Products & Services: a video link per item (Google Drive file → sent as a WhatsApp video when it
-- fits WhatsApp's 16 MB; a YouTube/other link, or a larger Drive video, is sent as a link).
--
-- The `video_url` column on pc_items is added at runtime by pcEnsureSchema in worker.js, so it
-- already exists on live databases. SQLite has no "ADD COLUMN IF NOT EXISTS", and repeating the
-- ALTER here failed with "duplicate column name: video_url", so this migration is intentionally a no-op.
SELECT 1;
