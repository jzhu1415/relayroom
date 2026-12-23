-- Enqueue only new messages. Read receipts never acknowledge an outstanding reply.
ALTER TABLE members ADD COLUMN muse_mode TEXT NOT NULL DEFAULT 'mentions'
  CHECK (muse_mode IN ('mentions', 'public', 'paused'));
ALTER TABLE members ADD COLUMN muse_checked_at TEXT;

CREATE TABLE muse_inbox (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  reply_id TEXT NOT NULL UNIQUE,
  replied_at TEXT,
  PRIMARY KEY (member_id, message_id)
);
CREATE INDEX idx_muse_pending ON muse_inbox(member_id, seq) WHERE replied_at IS NULL;
CREATE INDEX idx_muse_activity ON muse_inbox(member_id, replied_at);
