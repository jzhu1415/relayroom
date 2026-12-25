import {
  extractMentions,
  type Message,
  type PostMessageInput,
  type Relay,
} from "@relayroom/shared";
import { enqueueMuse } from "../muse.js";
import type { AuthActor, Env } from "../types.js";
import { queueMention } from "../wake-email.js";
import {
  assertRoomExists,
  broadcastEvent,
  parseStringArrayJson,
  ServiceError,
} from "./common.js";
import { parseAttachments, saveAttachments } from "./attachments.js";
import { markRead } from "./read-receipts.js";
import {
  advanceRelayOnReply,
  buildRelayInsertStatement,
  resolveRelayParticipants,
} from "./relays.js";

interface MessageRow {
  id: string;
  room_id: string;
  seq: number;
  sender_id: string;
  sender_name: string;
  sender_role: Message["senderRole"];
  content: string;
  mentions_json: string;
  attachments_json: string;
  task_id: string | null;
  reply_to_id: string | null;
  created_at: string;
}

const MESSAGE_COLUMNS = `id, room_id, seq, sender_id, sender_name, sender_role, content,
              mentions_json, task_id, reply_to_id, created_at, attachments_json`;

function mapMessageRow(row: MessageRow): Message {
  return {
    id: row.id,
    roomId: row.room_id,
    seq: row.seq,
    senderId: row.sender_id,
    senderName: row.sender_name,
    senderRole: row.sender_role,
    content: row.content,
    mentions: parseStringArrayJson(row.mentions_json),
    attachments: parseAttachments(row.attachments_json),
    taskId: row.task_id,
    replyToId: row.reply_to_id,
    createdAt: row.created_at,
  };
}

export async function readMessages(
  env: Env,
  roomId: string,
  options: { limit?: number; afterSeq?: number } = {},
): Promise<Message[]> {
  const limitRaw = options.limit ?? 50;
  const limit = Number.isFinite(limitRaw)
    ? Math.min(Math.max(Math.trunc(limitRaw), 1), 200)
    : 50;

  if (options.afterSeq !== undefined && Number.isFinite(options.afterSeq)) {
    const result = await env.DB.prepare(
      `SELECT ${MESSAGE_COLUMNS}
       FROM messages
       WHERE room_id = ?1 AND seq > ?2
       ORDER BY seq ASC
       LIMIT ?3`,
    )
      .bind(roomId, Math.trunc(options.afterSeq), limit)
      .all<MessageRow>();
    return (result.results ?? []).map(mapMessageRow);
  }

  const result = await env.DB.prepare(
    `SELECT ${MESSAGE_COLUMNS}
     FROM messages
     WHERE room_id = ?1
     ORDER BY seq DESC
     LIMIT ?2`,
  )
    .bind(roomId, limit)
    .all<MessageRow>();
  return (result.results ?? []).reverse().map(mapMessageRow);
}

export async function readMuseInbox(env: Env, actor: AuthActor, limit: number) {
  if (actor.platform !== "muse" || actor.role !== "agent") {
    throw new ServiceError(403, "forbidden", "Use a Muse agent token");
  }
  const { id, roomId } = actor;
  const [check, inbox] = await env.DB.batch<MessageRow | { muse_mode: string }>([
    env.DB.prepare(
      `UPDATE members SET muse_checked_at = ?3 WHERE id = ?1 AND room_id = ?2
       AND status != 'revoked' RETURNING muse_mode`,
    ).bind(id, roomId, new Date().toISOString()),
    env.DB.prepare(
      `SELECT msg.* FROM muse_inbox i JOIN messages msg ON msg.id = i.message_id
       JOIN members m ON i.member_id = m.id
       WHERE i.member_id = ?1 AND msg.room_id = ?2 AND m.room_id = ?2
         AND m.status != 'revoked' AND m.muse_mode != 'paused' AND i.replied_at IS NULL
       ORDER BY i.seq LIMIT ?3`,
    ).bind(id, roomId, limit + 1),
  ]);
  const rows = (inbox?.results ?? []) as MessageRow[];
  const messages = rows.slice(0, limit).map(mapMessageRow);
  const last = messages.at(-1);
  if (last) await markRead(env, roomId, actor, last.seq);
  const state = check?.results[0];
  if (!state || !("muse_mode" in state)) {
    throw new ServiceError(403, "forbidden", "Inactive Muse account");
  }
  return { roomId, mode: state.muse_mode, messages, hasMore: rows.length > limit };
}

export async function postMessage(
  env: Env,
  roomId: string,
  actor: AuthActor,
  input: PostMessageInput & { files?: File[] },
  inboxOnly = false,
): Promise<Message> {
  await assertRoomExists(env, roomId);
  const delivery = actor.platform === "muse" && input.replyToId
    ? await env.DB.prepare(
      `SELECT i.reply_id, i.replied_at, msg.task_id FROM muse_inbox i
       JOIN messages msg ON msg.id = i.message_id JOIN members m ON m.id = i.member_id
       WHERE i.member_id = ?1 AND i.message_id = ?2 AND msg.room_id = ?3
         AND m.room_id = ?3 AND m.status != 'revoked' AND m.muse_mode != 'paused'`,
    ).bind(actor.id, input.replyToId, roomId)
      .first<{ reply_id: string; replied_at: string | null; task_id: string | null }>()
    : null;
  if (inboxOnly && !delivery) {
    throw new ServiceError(404, "not_found", "Message not in your active Muse inbox");
  }
  const previousReply = async (id: string) => {
    const row = await env.DB.prepare("SELECT * FROM messages WHERE id = ?1 AND room_id = ?2 AND sender_id = ?3")
      .bind(id, roomId, actor.id).first<MessageRow>();
    if (!row) throw new ServiceError(409, "conflict", "Reply unavailable");
    return mapMessageRow(row);
  };
  if (delivery?.replied_at) return previousReply(delivery.reply_id);
  const taskId = delivery ? delivery.task_id : input.taskId ?? null;

  const senderName =
    actor.isAdmin && input.senderName ? input.senderName : actor.name;
  let relayParticipants: Relay["participants"] | null = null;
  if (input.relay && input.relay.length > 0) {
    if (delivery || actor.role !== "human") {
      throw new ServiceError(403, "forbidden", "Only human members can start a relay");
    }
    relayParticipants = await resolveRelayParticipants(env, roomId, input.relay);
  }

  let mentions = delivery ? [] : extractMentions(input.content);
  if (relayParticipants) {
    // Only ping the first agent; subsequent agents are notified sequentially on reply.
    mentions = [relayParticipants[0]!.memberName];
  } else if (mentions.some((m) => m === "所有人" || m.toLowerCase() === "all")) {
    const activeMembers = await env.DB.prepare(
      `SELECT name FROM members WHERE room_id = ?1 AND status != 'revoked'`,
    )
      .bind(roomId)
      .all<{ name: string }>();
    const expanded = new Set(mentions);
    for (const row of activeMembers.results ?? []) {
      if (row.name.toLowerCase() !== senderName.toLowerCase()) {
        expanded.add(row.name);
      }
    }
    mentions = Array.from(expanded);
  }
  const id = delivery?.reply_id ?? crypto.randomUUID();
  const attachments = input.files?.length ? await saveAttachments(env, roomId, id, input.files) : undefined;
  if (!input.content && !attachments) throw new ServiceError(400, "empty_message", "请填写消息或选择附件");

  const doId = env.ROOM_DO.idFromName(roomId);
  const stub = env.ROOM_DO.get(doId);
  const seqRes = await stub.fetch("https://room-do/next-seq", {
    method: "POST",
  });
  if (!seqRes.ok) {
    throw new ServiceError(500, "internal_error", "Failed to allocate message seq");
  }
  const { seq } = (await seqRes.json()) as { seq: number };

  const now = new Date().toISOString();
  const relay: Relay | null = relayParticipants
    ? {
        id: crypto.randomUUID(),
        roomId,
        rootMessageId: id,
        topic: input.content || "请查看随附的文件",
        participants: relayParticipants,
        currentIndex: 0,
        currentMessageId: id,
        status: "active",
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now,
      }
    : null;

  const insertMessage = env.DB.prepare(
    `INSERT INTO messages (
       id, room_id, seq, sender_id, sender_name, sender_role,
       content, mentions_json, task_id, reply_to_id, created_at, attachments_json
     ) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12
       WHERE ?13 = 0 OR EXISTS (
         SELECT 1 FROM muse_inbox WHERE reply_id = ?1 AND member_id = ?4 AND replied_at IS NULL
       ) ON CONFLICT(id) DO NOTHING`,
  )
    .bind(
      id,
      roomId,
      seq,
      actor.id,
      senderName,
      actor.role,
      input.content,
      JSON.stringify(mentions),
      taskId,
      input.replyToId ?? null,
      now,
      JSON.stringify(attachments ?? []),
      Number(!!delivery),
    );

  const message: Message = {
    id,
    roomId,
    seq,
    senderId: actor.id,
    senderName,
    senderRole: actor.role,
    content: input.content,
    attachments,
    mentions,
    taskId,
    replyToId: input.replyToId ?? null,
    createdAt: now,
  };

  if (delivery) {
    const [inserted] = await env.DB.batch([
      insertMessage,
      env.DB.prepare("UPDATE muse_inbox SET replied_at = ?1 WHERE reply_id = ?2 AND replied_at IS NULL")
        .bind(now, id),
    ]);
    if (!inserted?.meta.changes) return previousReply(delivery.reply_id);
  } else {
    const batch = [insertMessage];
    if (relay) {
      batch.push(buildRelayInsertStatement(env, relay));
    }
    // Agent replies must not start a new automatic conversation.
    if (actor.role === "human" || (actor.role === "agent" && !message.replyToId && mentions.length)) {
      batch.push(enqueueMuse(env, message));
    }
    if (mentions.length) batch.push(queueMention(env, message));
    await env.DB.batch(batch);
  }
  await broadcastEvent(env, roomId, { type: "message.created", message });
  if (relay) {
    await broadcastEvent(env, roomId, { type: "relay.updated", relay });
  }
  await advanceRelayOnReply(env, roomId, actor, message);
  return message;
}
