import type { ReadReceipt } from "@relayroom/shared";
import type { AuthActor, Env } from "../types.js";
import { assertRoomExists, broadcastEvent } from "./common.js";

export interface ReadReceiptRow {
  room_id: string;
  member_id: string;
  member_name: string;
  last_read_seq: number;
  updated_at: string;
}

export function mapReadReceiptRow(row: ReadReceiptRow): ReadReceipt {
  return {
    roomId: row.room_id,
    memberId: row.member_id,
    memberName: row.member_name,
    lastReadSeq: row.last_read_seq,
    updatedAt: row.updated_at,
  };
}

export async function listReadReceipts(
  env: Env,
  roomId: string,
): Promise<ReadReceipt[]> {
  await assertRoomExists(env, roomId);
  const result = await env.DB.prepare(
    `SELECT r.room_id, r.member_id, m.name AS member_name, r.last_read_seq, r.updated_at
     FROM read_receipts r
     JOIN members m ON m.id = r.member_id
     WHERE r.room_id = ?1 AND m.status != 'revoked'
     ORDER BY m.created_at ASC`,
  )
    .bind(roomId)
    .all<ReadReceiptRow>();

  return (result.results ?? []).map(mapReadReceiptRow);
}

export async function markRead(
  env: Env,
  roomId: string,
  actor: AuthActor,
  lastReadSeq: number,
): Promise<ReadReceipt | null> {
  await assertRoomExists(env, roomId);
  const seq = Math.max(0, Math.trunc(lastReadSeq));
  const now = new Date().toISOString();

  const updateRes = await env.DB.prepare(
    `INSERT INTO read_receipts (room_id, member_id, last_read_seq, updated_at)
     SELECT ?1, m.id, MIN(?3, COALESCE((SELECT MAX(seq) FROM messages WHERE room_id = ?1), 0)), ?4
     FROM members m
     WHERE m.id = ?2 AND m.room_id = ?1 AND m.status != 'revoked'
     ON CONFLICT(room_id, member_id) DO UPDATE SET
       last_read_seq = excluded.last_read_seq,
       updated_at = excluded.updated_at
     WHERE excluded.last_read_seq > read_receipts.last_read_seq`,
  )
    .bind(roomId, actor.id, seq, now)
    .run();

  const row = await env.DB.prepare(
    `SELECT r.room_id, r.member_id, m.name AS member_name, r.last_read_seq, r.updated_at
     FROM read_receipts r
     JOIN members m ON m.id = r.member_id
     WHERE r.room_id = ?1 AND r.member_id = ?2 AND m.status != 'revoked'
     LIMIT 1`,
  )
    .bind(roomId, actor.id)
    .first<ReadReceiptRow>();

  if (!row) return null;
  const receipt = mapReadReceiptRow(row);
  if ((updateRes.meta?.changes ?? 0) > 0) {
    await broadcastEvent(env, roomId, { type: "read.updated", receipt });
  }
  return receipt;
}
