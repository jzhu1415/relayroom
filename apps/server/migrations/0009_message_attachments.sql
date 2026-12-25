-- Store only metadata on the message. File bytes live in AttachmentDO.
ALTER TABLE messages ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]';

-- Common room snapshot queries and agent activity.
CREATE INDEX IF NOT EXISTS idx_quotas_latest ON quotas(member_id, platform, window, updated_at);
CREATE INDEX IF NOT EXISTS idx_member_wake_log ON audit_logs(room_id, target_id, action, created_at DESC)
  WHERE target_type = 'member';
