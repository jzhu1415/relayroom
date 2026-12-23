-- Message read receipts (monotonic per-member seq watermark)

CREATE TABLE IF NOT EXISTS read_receipts (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (room_id, member_id)
);

CREATE INDEX IF NOT EXISTS idx_read_receipts_room ON read_receipts(room_id);
