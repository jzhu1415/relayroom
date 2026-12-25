import type { Message, Relay, RelayParticipant } from "@relayroom/shared";
import { parseAttachments } from "./attachments.js";
import { enqueueMuse } from "../muse.js";
import type { AuthActor, Env } from "../types.js";
import { queueMention } from "../wake-email.js";
import {
  assertRoomExists,
  broadcastEvent,
  ServiceError,
  writeAuditLog,
} from "./common.js";

interface RelayRow {
  id: string;
  room_id: string;
  root_message_id: string;
  topic: string;
  participants_json: string;
  current_index: number;
  current_message_id: string;
  status: Relay["status"];
  created_by: string;
  created_at: string;
  updated_at: string;
}

const RELAY_COLUMNS = `id, room_id, root_message_id, topic, participants_json,
  current_index, current_message_id, status, created_by, created_at, updated_at`;

const MAX_EXCERPT = 5000;

function excerpt(text: string, max = MAX_EXCERPT): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max)}…`;
}

function parseParticipants(raw: string): RelayParticipant[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RelayParticipant =>
        !!item &&
        typeof item === "object" &&
        typeof (item as RelayParticipant).memberId === "string" &&
        typeof (item as RelayParticipant).memberName === "string",
    );
  } catch {
    return [];
  }
}

function mapRelayRow(row: RelayRow): Relay {
  return {
    id: row.id,
    roomId: row.room_id,
    rootMessageId: row.root_message_id,
    topic: row.topic,
    participants: parseParticipants(row.participants_json),
    currentIndex: row.current_index,
    currentMessageId: row.current_message_id,
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function resolveRelayParticipants(
  env: Env,
  roomId: string,
  specs: string[],
): Promise<RelayParticipant[]> {
  const agentsRes = await env.DB.prepare(
    `SELECT id, name FROM members
     WHERE room_id = ?1 AND role = 'agent' AND status != 'revoked'`,
  )
    .bind(roomId)
    .all<{ id: string; name: string }>();

  const agents = agentsRes.results ?? [];
  const byId = new Map(agents.map((a) => [a.id, a]));
  const byName = new Map(agents.map((a) => [a.name.toLowerCase(), a]));

  const seen = new Set<string>();
  const resolved: RelayParticipant[] = [];
  for (const rawSpec of specs) {
    const spec = rawSpec.trim().replace(/^@/, "");
    const match = byId.get(spec) ?? byName.get(spec.toLowerCase());
    if (!match) {
      throw new ServiceError(400, "invalid_relay", `Relay agent '${rawSpec}' not found or inactive`);
    }
    if (seen.has(match.id)) continue;
    seen.add(match.id);
    resolved.push({ memberId: match.id, memberName: match.name });
  }

  if (resolved.length < 2) {
    throw new ServiceError(400, "invalid_relay", "Relay requires at least 2 distinct active agents");
  }
  return resolved;
}

export function buildRelayHandoffContent(params: {
  step: number;
  total: number;
  nextName: string;
  prevName: string;
  prevContent: string;
  topic: string;
}): string {
  return [
    `[接龙 ${params.step}/${params.total}] @${params.nextName} 请接着 @${params.prevName} 的回答继续。`,
    ``,
    `原问题：`,
    excerpt(params.topic, 3000),
    ``,
    `@${params.prevName} 的回答：`,
    excerpt(params.prevContent, MAX_EXCERPT),
  ].join("\n");
}

export function buildRelayInsertStatement(
  env: Env,
  relay: Relay,
): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO relays (
       id, room_id, root_message_id, topic, participants_json,
       current_index, current_message_id, status, created_by, created_at, updated_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'active', ?8, ?9, ?9)`,
  ).bind(
    relay.id,
    relay.roomId,
    relay.rootMessageId,
    relay.topic,
    JSON.stringify(relay.participants),
    relay.currentIndex,
    relay.currentMessageId,
    relay.createdBy,
    relay.createdAt,
  );
}

export async function listActiveRelays(
  env: Env,
  roomId: string,
): Promise<Relay[]> {
  await assertRoomExists(env, roomId);
  const result = await env.DB.prepare(
    `SELECT ${RELAY_COLUMNS}
     FROM relays
     WHERE room_id = ?1 AND status = 'active'
     ORDER BY created_at DESC
     LIMIT 20`,
  )
    .bind(roomId)
    .all<RelayRow>();
  return (result.results ?? []).map(mapRelayRow);
}

export async function cancelRelay(
  env: Env,
  roomId: string,
  actor: AuthActor,
  relayId: string,
): Promise<Relay> {
  const row = await env.DB.prepare(
    `SELECT ${RELAY_COLUMNS} FROM relays WHERE id = ?1 AND room_id = ?2 LIMIT 1`,
  )
    .bind(relayId, roomId)
    .first<RelayRow>();
  if (!row) {
    throw new ServiceError(404, "not_found", "Relay not found");
  }
  if (!actor.isAdmin && row.created_by !== actor.id) {
    throw new ServiceError(403, "forbidden", "Only room admin or relay creator can cancel");
  }
  if (row.status !== "active") {
    return mapRelayRow(row);
  }

  const now = new Date().toISOString();
  const [changed, , current] = await env.DB.batch<RelayRow>([
    env.DB.prepare(
      `UPDATE relays SET status = 'cancelled', updated_at = ?1
       WHERE id = ?2 AND room_id = ?3 AND status = 'active'`,
    ).bind(now, relayId, roomId),
    // Drop only this turn, preserving other queued requests and completed replies.
    env.DB.prepare(
      `DELETE FROM muse_inbox WHERE replied_at IS NULL AND (member_id, message_id) IN (
         SELECT json_extract(participants_json, '$[' || current_index || '].memberId'), current_message_id
         FROM relays WHERE id = ?1 AND room_id = ?2 AND status = 'cancelled'
       )`,
    ).bind(relayId, roomId),
    env.DB.prepare(`SELECT ${RELAY_COLUMNS} FROM relays WHERE id = ?1 AND room_id = ?2`).bind(relayId, roomId),
  ]);
  if (!current?.results[0]) throw new ServiceError(404, "not_found", "Relay not found");
  const updated = mapRelayRow(current.results[0]);
  if (!changed?.meta.changes) return updated;
  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "relay.cancel",
    targetType: "relay",
    targetId: relayId,
  });
  await broadcastEvent(env, roomId, { type: "relay.updated", relay: updated });
  return updated;
}

export async function advanceRelayOnReply(
  env: Env,
  roomId: string,
  actor: AuthActor,
  message: Message,
): Promise<void> {
  if (!message.replyToId || actor.role !== "agent") return;

  const row = await env.DB.prepare(
    `SELECT ${RELAY_COLUMNS}
     FROM relays
     WHERE room_id = ?1 AND status = 'active' AND current_message_id = ?2
     LIMIT 1`,
  )
    .bind(roomId, message.replyToId)
    .first<RelayRow>();

  if (!row) return;
  const participants = parseParticipants(row.participants_json);
  const current = participants[row.current_index];
  if (!current || current.memberId !== actor.id) return;

  const nextIndex = row.current_index + 1;
  const now = new Date().toISOString();

  // Final turn completed: mark done without posting an extra message.
  if (nextIndex >= participants.length) {
    const res = await env.DB.prepare(
      `UPDATE relays
       SET status = 'completed', updated_at = ?1
       WHERE id = ?2 AND status = 'active' AND current_index = ?3 AND current_message_id = ?4`,
    )
      .bind(now, row.id, row.current_index, row.current_message_id)
      .run();
    if (!res.meta.changes) return;

    const completed = mapRelayRow({ ...row, status: "completed", updated_at: now });
    await broadcastEvent(env, roomId, { type: "relay.updated", relay: completed });
    return;
  }

  const nextParticipant = participants[nextIndex]!;
  const doId = env.ROOM_DO.idFromName(roomId);
  const stub = env.ROOM_DO.get(doId);
  const seqRes = await stub.fetch("https://room-do/next-seq", { method: "POST" });
  if (!seqRes.ok) {
    throw new ServiceError(500, "internal_error", "Failed to allocate relay handoff seq");
  }
  const { seq } = (await seqRes.json()) as { seq: number };

  const handoffId = crypto.randomUUID();
  const handoffContent = buildRelayHandoffContent({
    step: nextIndex + 1,
    total: participants.length,
    nextName: nextParticipant.memberName,
    prevName: message.senderName,
    prevContent: message.content,
    topic: row.topic,
  });
  const mentions = [nextParticipant.memberName];

  const root = await env.DB.prepare(
    "SELECT attachments_json FROM messages WHERE room_id = ?1 AND id = ?2",
  ).bind(roomId, row.root_message_id).first<{ attachments_json: string }>();
  const handoffMessage: Message = {
    id: handoffId,
    roomId,
    seq,
    senderId: "system",
    senderName: "RelayRoom",
    senderRole: "system",
    content: handoffContent,
    attachments: root ? parseAttachments(root.attachments_json) : undefined,
    mentions,
    taskId: message.taskId,
    replyToId: message.id,
    createdAt: now,
  };

  // Commit the handoff, transition and notifications together. A cancellation
  // or another reply can win the race while the sequence is being allocated.
  const [inserted] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO messages (
         id, room_id, seq, sender_id, sender_name, sender_role,
         content, mentions_json, task_id, reply_to_id, created_at, attachments_json
       ) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12
         FROM relays WHERE id = ?13 AND room_id = ?2 AND status = 'active'
           AND current_index = ?14 AND current_message_id = ?15`,
    ).bind(
      handoffMessage.id,
      handoffMessage.roomId,
      handoffMessage.seq,
      handoffMessage.senderId,
      handoffMessage.senderName,
      handoffMessage.senderRole,
      handoffMessage.content,
      JSON.stringify(handoffMessage.mentions),
      handoffMessage.taskId,
      handoffMessage.replyToId,
      handoffMessage.createdAt,
      root?.attachments_json ?? "[]",
      row.id,
      row.current_index,
      row.current_message_id,
    ),
    env.DB.prepare(
      `UPDATE relays SET current_message_id = ?1, updated_at = ?2, current_index = current_index + 1
       WHERE id = ?3 AND EXISTS (SELECT 1 FROM messages WHERE id = ?1)`,
    ).bind(handoffId, now, row.id),
    enqueueMuse(env, handoffMessage),
    queueMention(env, handoffMessage),
  ]);
  if (!inserted?.meta.changes) return;

  const updated = mapRelayRow({
    ...row,
    current_index: nextIndex,
    current_message_id: handoffId,
    updated_at: now,
  });

  await broadcastEvent(env, roomId, { type: "message.created", message: handoffMessage });
  await broadcastEvent(env, roomId, { type: "relay.updated", relay: updated });
}
