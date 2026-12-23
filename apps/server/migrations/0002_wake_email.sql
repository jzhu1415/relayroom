ALTER TABLE members ADD COLUMN wake_email TEXT;

CREATE TABLE wake_email_batches (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  recipient TEXT NOT NULL,
  events_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'sending', 'finished')),
  due_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX idx_wake_email_queued ON wake_email_batches(member_id)
WHERE state = 'queued';

CREATE UNIQUE INDEX idx_wake_email_sending ON wake_email_batches(member_id)
WHERE state = 'sending';

CREATE INDEX idx_wake_email_due ON wake_email_batches(state, due_at);
CREATE INDEX idx_wake_email_member ON wake_email_batches(member_id, state, due_at);
