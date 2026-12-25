import type { Message, MuseStatus } from "@relayroom/shared";
import type { Env } from "./types.js";

// Reserve a stable message id at enqueue time, so concurrent connector calls
// and email retries can only commit one response for this member and message.
export function enqueueMuse(env: Env, message: Message) {
  return env.DB.prepare(
    `INSERT INTO muse_inbox (member_id, message_id, seq, reply_id)
     SELECT m.id, ?1, ?2, lower(hex(randomblob(16))) FROM members m
     WHERE m.room_id = ?3 AND m.platform = 'muse' AND m.role = 'agent'
       AND EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND room_id = ?3)
       AND m.status != 'revoked' AND m.muse_mode != 'paused' AND m.id != ?4
       AND (EXISTS (SELECT 1 FROM json_each(?5) WHERE value = m.name COLLATE NOCASE)
         OR (?6 = 'human' AND (
           EXISTS (SELECT 1 FROM messages p WHERE p.id = ?7 AND p.room_id = ?3 AND p.sender_id = m.id)
           OR (m.muse_mode = 'public' AND ?7 IS NULL AND json_array_length(?5) = 0)
         )))`,
  ).bind(message.id, message.seq, message.roomId, message.senderId,
    JSON.stringify(message.mentions), message.senderRole, message.replyToId);
}

export async function museStatuses(env: Env, roomId: string) {
  const data = await env.DB.prepare(
    `SELECT id AS memberId, muse_mode AS mode, muse_checked_at AS checkedAt,
       (SELECT count(*) FROM muse_inbox WHERE member_id = m.id AND replied_at IS NULL) AS pending,
       (SELECT count(*) FROM muse_inbox WHERE member_id = m.id AND replied_at >= ?2) AS replies24h
     FROM members m WHERE room_id = ?1 AND platform = 'muse' AND role = 'agent' AND status != 'revoked'`,
  ).bind(roomId, new Date(Date.now() - 86400000).toISOString()).all<MuseStatus>();
  return data.results;
}
