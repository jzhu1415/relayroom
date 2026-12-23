import {
  buildKbSummary,
  canTransitionTask,
  extractMentions,
  type ApproveTaskInput,
  type AuditLog,
  type ClaimTaskInput,
  type CompleteTaskInput,
  type CreateMemberInput,
  type CreateTaskInput,
  type KbDocument,
  type KbSearchResult,
  type Member,
  type MemberWakeStatus,
  type Message,
  type PostMessageInput,
  type QuotaSnapshot,
  type ReadReceipt,
  type ReportQuotaInput,
  type SearchKbInput,
  type Task,
  type TaskStatus,
  type UpdateTaskInput,
  type WriteKbDocumentInput,
  type WsServerEvent,
} from "@relayroom/shared";
import { enqueueMuse, museStatuses } from "./muse.js";
import { hashToken } from "./auth.js";
import type { AuthActor, Env } from "./types.js";
import { queueAssignment, queueMention } from "./wake-email.js";

export class ServiceError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409 | 500,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface RoomRow {
  id: string;
  name: string;
  created_at: string;
}

interface MemberRow {
  id: string;
  room_id: string;
  name: string;
  role: Member["role"];
  platform: Member["platform"];
  status: Member["status"];
  avatar_url: string | null;
  created_at: string;
  revoked_at: string | null;
}

interface MessageRow {
  id: string;
  room_id: string;
  seq: number;
  sender_id: string;
  sender_name: string;
  sender_role: Message["senderRole"];
  content: string;
  mentions_json: string;
  task_id: string | null;
  reply_to_id: string | null;
  created_at: string;
}

interface TaskRow {
  id: string;
  room_id: string;
  title: string;
  description: string;
  status: TaskStatus;
  assignee_id: string | null;
  created_by: string;
  lease_owner: string | null;
  lease_expires_at: string | null;
  idempotency_key: string | null;
  result_summary: string | null;
  artifact_url: string | null;
  created_at: string;
  updated_at: string;
}

interface AuditLogRow {
  id: string;
  room_id: string;
  actor_id: string;
  action: string;
  target_type: string;
  target_id: string;
  detail_json: string;
  created_at: string;
}

interface QuotaRow {
  id: string;
  member_id: string;
  platform: QuotaSnapshot["platform"];
  window: QuotaSnapshot["window"];
  used_pct: number;
  remaining_pct: number;
  reset_at: string | null;
  source: QuotaSnapshot["source"];
  updated_at: string;
}

function mapQuotaRow(row: QuotaRow): QuotaSnapshot {
  return {
    id: row.id,
    memberId: row.member_id,
    platform: row.platform,
    window: row.window ?? "default",
    usedPct: row.used_pct,
    remainingPct: row.remaining_pct,
    resetAt: row.reset_at,
    source: row.source,
    updatedAt: row.updated_at,
  };
}

function mapMemberRow(row: MemberRow): Member {
  return {
    id: row.id,
    roomId: row.room_id,
    name: row.name,
    role: row.role,
    platform: row.platform,
    status: row.status,
    avatarUrl: row.avatar_url ?? null,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  };
}

function mapMessageRow(row: MessageRow): Message {
  let mentions: string[] = [];
  try {
    const parsed = JSON.parse(row.mentions_json);
    if (Array.isArray(parsed)) {
      mentions = parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    mentions = [];
  }
  return {
    id: row.id,
    roomId: row.room_id,
    seq: row.seq,
    senderId: row.sender_id,
    senderName: row.sender_name,
    senderRole: row.sender_role,
    content: row.content,
    mentions,
    taskId: row.task_id,
    replyToId: row.reply_to_id,
    createdAt: row.created_at,
  };
}

function mapTaskRow(row: TaskRow): Task {
  return {
    id: row.id,
    roomId: row.room_id,
    title: row.title,
    description: row.description,
    status: row.status,
    assigneeId: row.assignee_id,
    createdBy: row.created_by,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at,
    idempotencyKey: row.idempotency_key,
    resultSummary: row.result_summary,
    artifactUrl: row.artifact_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAuditRow(row: AuditLogRow): AuditLog {
  let detail: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.detail_json);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      detail = parsed as Record<string, unknown>;
    }
  } catch {
    detail = {};
  }
  return {
    id: row.id,
    roomId: row.room_id,
    actorId: row.actor_id,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    detail,
    createdAt: row.created_at,
  };
}

async function broadcastEvent(env: Env, roomId: string, event: WsServerEvent): Promise<void> {
  const doId = env.ROOM_DO.idFromName(roomId);
  const stub = env.ROOM_DO.get(doId);
  await stub.fetch("https://room-do/broadcast", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(event),
  });
}

async function assertRoomExists(env: Env, roomId: string): Promise<RoomRow> {
  const room = await env.DB.prepare(
    `SELECT id, name, created_at FROM rooms WHERE id = ?1 LIMIT 1`,
  )
    .bind(roomId)
    .first<RoomRow>();
  if (!room) {
    throw new ServiceError(404, "not_found", "Room not found");
  }
  return room;
}

export async function writeAuditLog(
  env: Env,
  params: {
    roomId: string;
    actorId: string;
    action: string;
    targetType: string;
    targetId: string;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO audit_logs (id, room_id, actor_id, action, target_type, target_id, detail_json, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  )
    .bind(
      crypto.randomUUID(),
      params.roomId,
      params.actorId,
      params.action,
      params.targetType,
      params.targetId,
      JSON.stringify(params.detail ?? {}),
      new Date().toISOString(),
    )
    .run();
}

interface ReadReceiptRow {
  room_id: string;
  member_id: string;
  member_name: string;
  last_read_seq: number;
  updated_at: string;
}

function mapReadReceiptRow(row: ReadReceiptRow): ReadReceipt {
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

interface WakeStatusRow {
  member_id: string;
  configured: number;
  active_state: "queued" | "sending" | null;
  last_sent_at: string | null;
  last_error_json: string | null;
  last_error_at: string | null;
}

function mapWakeStatusRow(row: WakeStatusRow): MemberWakeStatus {
  const configured = row.configured === 1;
  if (!configured) {
    return {
      memberId: row.member_id,
      configured: false,
      state: "idle",
      lastError: null,
      updatedAt: null,
    };
  }
  if (row.active_state === "sending" || row.active_state === "queued") {
    return {
      memberId: row.member_id,
      configured: true,
      state: row.active_state,
      lastError: null,
      updatedAt: row.last_error_at ?? row.last_sent_at ?? null,
    };
  }

  let lastError: string | null = null;
  if (row.last_error_json) {
    try {
      const parsed = JSON.parse(row.last_error_json) as {
        reason?: unknown;
        error?: unknown;
        failure?: unknown;
      };
      if (typeof parsed.reason === "string" && parsed.reason) {
        lastError = parsed.reason;
      } else if (typeof parsed.error === "string" && parsed.error) {
        lastError = parsed.error;
      } else if (parsed.failure !== undefined) {
        lastError = String(parsed.failure);
      }
    } catch {
      lastError = "发送失败";
    }
  }

  const errorIsLatest =
    row.last_error_at !== null &&
    (row.last_sent_at === null || row.last_error_at >= row.last_sent_at);

  if (errorIsLatest) {
    return {
      memberId: row.member_id,
      configured: true,
      state: "failed",
      lastError,
      updatedAt: row.last_error_at,
    };
  }
  if (row.last_sent_at !== null) {
    return {
      memberId: row.member_id,
      configured: true,
      state: "ok",
      lastError: null,
      updatedAt: row.last_sent_at,
    };
  }
  return {
    memberId: row.member_id,
    configured: true,
    state: "idle",
    lastError: null,
    updatedAt: null,
  };
}

export async function getRoomWithMembers(env: Env, roomId: string) {
  const room = await assertRoomExists(env, roomId);
  const [membersResult, receiptsResult, wakeStatusResult, quotasResult, muse] = await Promise.all([
    env.DB.prepare(
      `SELECT id, room_id, name, role, platform, status, avatar_url, created_at, revoked_at
       FROM members
       WHERE room_id = ?1 AND status != 'revoked'
       ORDER BY created_at ASC`,
    )
      .bind(roomId)
      .all<MemberRow>(),
    env.DB.prepare(
      `SELECT r.room_id, r.member_id, m.name AS member_name, r.last_read_seq, r.updated_at
       FROM read_receipts r
       JOIN members m ON m.id = r.member_id
       WHERE r.room_id = ?1 AND m.status != 'revoked'
       ORDER BY m.created_at ASC`,
    )
      .bind(roomId)
      .all<ReadReceiptRow>(),
    env.DB.prepare(
      `SELECT
         m.id AS member_id,
         CASE WHEN m.wake_email IS NOT NULL THEN 1 ELSE 0 END AS configured,
         (SELECT b.state FROM wake_email_batches b
          WHERE b.member_id = m.id AND b.state IN ('queued', 'sending')
          ORDER BY b.due_at ASC LIMIT 1) AS active_state,
         (SELECT a.created_at FROM audit_logs a
          WHERE a.room_id = m.room_id AND a.target_type = 'member' AND a.target_id = m.id
            AND a.action = 'wake_email.sent'
          ORDER BY a.created_at DESC LIMIT 1) AS last_sent_at,
         (SELECT a.detail_json FROM audit_logs a
          WHERE a.room_id = m.room_id AND a.target_type = 'member' AND a.target_id = m.id
            AND a.action = 'wake_email.send_failed'
          ORDER BY a.created_at DESC LIMIT 1) AS last_error_json,
         (SELECT a.created_at FROM audit_logs a
          WHERE a.room_id = m.room_id AND a.target_type = 'member' AND a.target_id = m.id
            AND a.action = 'wake_email.send_failed'
          ORDER BY a.created_at DESC LIMIT 1) AS last_error_at
       FROM members m
       WHERE m.room_id = ?1 AND m.status != 'revoked'
       ORDER BY m.created_at ASC`,
    )
      .bind(roomId)
      .all<WakeStatusRow>(),
    env.DB.prepare(
      `SELECT q.id, q.member_id, q.platform, q.window, q.used_pct, q.remaining_pct, q.reset_at, q.source, q.updated_at
       FROM quotas q
       JOIN members m ON m.id = q.member_id
       WHERE m.room_id = ?1 AND m.status != 'revoked'
         AND q.id = (
           SELECT q2.id FROM quotas q2
           WHERE q2.member_id = q.member_id AND q2.platform = q.platform AND q2.window = q.window
           ORDER BY q2.updated_at DESC, q2.rowid DESC
           LIMIT 1
         )
       ORDER BY q.updated_at DESC`,
    )
      .bind(roomId)
      .all<QuotaRow>(),
    museStatuses(env, roomId),
  ]);

  return {
    room: {
      id: room.id,
      name: room.name,
      createdAt: room.created_at,
    },
    members: (membersResult.results ?? []).map(mapMemberRow),
    readReceipts: (receiptsResult.results ?? []).map(mapReadReceiptRow),
    wakeStatuses: (wakeStatusResult.results ?? []).map(mapWakeStatusRow),
    muse,
    quotas: (quotasResult.results ?? []).map(mapQuotaRow),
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
      `SELECT id, room_id, seq, sender_id, sender_name, sender_role, content,
              mentions_json, task_id, reply_to_id, created_at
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
    `SELECT id, room_id, seq, sender_id, sender_name, sender_role, content,
            mentions_json, task_id, reply_to_id, created_at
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
  input: PostMessageInput,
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

  const doId = env.ROOM_DO.idFromName(roomId);
  const stub = env.ROOM_DO.get(doId);
  const seqRes = await stub.fetch("https://room-do/next-seq", {
    method: "POST",
  });
  if (!seqRes.ok) {
    throw new ServiceError(500, "internal_error", "Failed to allocate message seq");
  }
  const { seq } = (await seqRes.json()) as { seq: number };

  const senderName =
    actor.isAdmin && input.senderName ? input.senderName : actor.name;
  let mentions = delivery ? [] : extractMentions(input.content);
  if (mentions.some((m) => m === "所有人" || m.toLowerCase() === "all")) {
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
  const now = new Date().toISOString();
  const id = delivery?.reply_id ?? crypto.randomUUID();

  const insertMessage = env.DB.prepare(
    `INSERT INTO messages (
       id, room_id, seq, sender_id, sender_name, sender_role,
       content, mentions_json, task_id, reply_to_id, created_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) ON CONFLICT(id) DO NOTHING`,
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
    );

  const message: Message = {
    id,
    roomId,
    seq,
    senderId: actor.id,
    senderName,
    senderRole: actor.role,
    content: input.content,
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
    // Agent replies must not start a new automatic conversation.
    if (actor.role === "human" || (actor.role === "agent" && !message.replyToId && mentions.length)) {
      batch.push(enqueueMuse(env, message));
    }
    if (mentions.length) batch.push(queueMention(env, message));
    await env.DB.batch(batch);
  }
  await broadcastEvent(env, roomId, { type: "message.created", message });
  return message;
}

export async function createMemberWithToken(
  env: Env,
  roomId: string,
  actor: AuthActor,
  input: CreateMemberInput,
): Promise<{ member: Member; token: string }> {
  if (!actor.isAdmin) {
    throw new ServiceError(403, "forbidden", "Only room admin can create members");
  }
  await assertRoomExists(env, roomId);

  const existing = await env.DB.prepare(
    `SELECT id FROM members WHERE room_id = ?1 AND name = ?2 LIMIT 1`,
  )
    .bind(roomId, input.name)
    .first<{ id: string }>();

  if (existing) {
    throw new ServiceError(409, "conflict", `Member '${input.name}' already exists in room`);
  }

  const rawBytes = new Uint8Array(24);
  crypto.getRandomValues(rawBytes);
  const token =
    "rr_" +
    Array.from(rawBytes)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  const tokenHash = await hashToken(token);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  await env.DB.prepare(
    `INSERT INTO members (id, room_id, name, role, platform, token_hash, status, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'active', ?7)`,
  )
    .bind(id, roomId, input.name, input.role, input.platform, tokenHash, now)
    .run();

  const member: Member = {
    id,
    roomId,
    name: input.name,
    role: input.role,
    platform: input.platform,
    status: "active",
    avatarUrl: null,
    createdAt: now,
    revokedAt: null,
  };

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "member.create",
    targetType: "member",
    targetId: id,
    detail: { name: input.name, role: input.role, platform: input.platform },
  });

  await broadcastEvent(env, roomId, { type: "member.joined", member });
  return { member, token };
}

export async function setMemberWakeEmail(
  env: Env,
  roomId: string,
  actor: AuthActor,
  memberId: string,
  wakeEmail: string | null,
): Promise<void> {
  const [update] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE members SET wake_email = ?1
       WHERE id = ?2 AND room_id = ?3 AND status != 'revoked'`,
    ).bind(wakeEmail, memberId, roomId),
    env.DB.prepare(
      `DELETE FROM wake_email_batches WHERE member_id = ?1 AND state != 'finished'
        AND EXISTS (SELECT 1 FROM members WHERE id = ?1 AND room_id = ?2 AND wake_email IS NOT recipient)`,
    ).bind(memberId, roomId),
  ]);
  if (!update?.meta.changes) {
    throw new ServiceError(404, "not_found", "Member not found");
  }
  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "member.wake_email.update",
    targetType: "member",
    targetId: memberId,
    detail: { enabled: wakeEmail !== null },
  });
}

export async function setMemberAvatar(
  env: Env,
  roomId: string,
  actor: AuthActor,
  memberId: string,
  avatarUrl: string | null,
): Promise<void> {
  if (!actor.isAdmin) {
    throw new ServiceError(403, "forbidden", "Only room admin can set member avatar");
  }
  const update = await env.DB.prepare(
    `UPDATE members SET avatar_url = ?1
     WHERE id = ?2 AND room_id = ?3 AND status != 'revoked'`,
  )
    .bind(avatarUrl, memberId, roomId)
    .run();
  if (!update.meta.changes) {
    throw new ServiceError(404, "not_found", "Member not found");
  }
  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "member.avatar.update",
    targetType: "member",
    targetId: memberId,
    detail: { avatarUrl },
  });
}

export async function revokeMember(
  env: Env,
  roomId: string,
  actor: AuthActor,
  memberId: string,
): Promise<void> {
  if (!actor.isAdmin) {
    throw new ServiceError(403, "forbidden", "Only room admin can revoke members");
  }
  if (memberId === "owner") {
    throw new ServiceError(400, "invalid_operation", "Cannot revoke owner");
  }

  const now = new Date().toISOString();
  const result = await env.DB.prepare(
    `UPDATE members
     SET status = 'revoked', revoked_at = ?1, token_hash = NULL
     WHERE id = ?2 AND room_id = ?3 AND status != 'revoked'`,
  )
    .bind(now, memberId, roomId)
    .run();

  if (!result.meta.changes) {
    throw new ServiceError(404, "not_found", "Active member not found");
  }

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "member.revoke",
    targetType: "member",
    targetId: memberId,
  });

  await broadcastEvent(env, roomId, { type: "member.revoked", memberId });
}

export async function listTasks(
  env: Env,
  roomId: string,
  filter: { status?: TaskStatus; assigneeId?: string } = {},
): Promise<Task[]> {
  await assertRoomExists(env, roomId);

  const clauses = ["room_id = ?1"];
  const params: unknown[] = [roomId];
  let idx = 2;

  if (filter.status) {
    clauses.push(`status = ?${idx++}`);
    params.push(filter.status);
  }
  if (filter.assigneeId) {
    clauses.push(`assignee_id = ?${idx++}`);
    params.push(filter.assigneeId);
  }

  const result = await env.DB.prepare(
    `SELECT id, room_id, title, description, status, assignee_id, created_by,
            lease_owner, lease_expires_at, idempotency_key, result_summary,
            artifact_url, created_at, updated_at
     FROM tasks
     WHERE ${clauses.join(" AND ")}
     ORDER BY created_at DESC
     LIMIT 100`,
  )
    .bind(...params)
    .all<TaskRow>();

  return (result.results ?? []).map(mapTaskRow);
}

export async function createTask(
  env: Env,
  roomId: string,
  actor: AuthActor,
  input: CreateTaskInput,
): Promise<Task> {
  await assertRoomExists(env, roomId);

  if (input.idempotencyKey) {
    const existing = await env.DB.prepare(
      `SELECT id, room_id, title, description, status, assignee_id, created_by,
              lease_owner, lease_expires_at, idempotency_key, result_summary,
              artifact_url, created_at, updated_at
       FROM tasks
       WHERE idempotency_key = ?1 LIMIT 1`,
    )
      .bind(input.idempotencyKey)
      .first<TaskRow>();
    if (existing) {
      return mapTaskRow(existing);
    }
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  const insertTask = env.DB.prepare(
    `INSERT INTO tasks (
       id, room_id, title, description, status, assignee_id,
       created_by, idempotency_key, created_at, updated_at
     ) VALUES (?1, ?2, ?3, ?4, 'open', ?5, ?6, ?7, ?8, ?8)`,
  )
    .bind(
      id,
      roomId,
      input.title,
      input.description ?? "",
      input.assigneeId ?? null,
      actor.id,
      input.idempotencyKey ?? null,
      now,
    );
  if (input.assigneeId) {
    await env.DB.batch([insertTask, queueAssignment(env, roomId, actor, id, input.assigneeId, "open", true)]);
  } else {
    await insertTask.run();
  }

  const task: Task = {
    id,
    roomId,
    title: input.title,
    description: input.description ?? "",
    status: "open",
    assigneeId: input.assigneeId ?? null,
    createdBy: actor.id,
    leaseOwner: null,
    leaseExpiresAt: null,
    idempotencyKey: input.idempotencyKey ?? null,
    resultSummary: null,
    artifactUrl: null,
    createdAt: now,
    updatedAt: now,
  };

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "task.create",
    targetType: "task",
    targetId: id,
    detail: { title: task.title, assigneeId: task.assigneeId },
  });

  await broadcastEvent(env, roomId, { type: "task.created", task });
  return task;
}

export async function claimTask(
  env: Env,
  roomId: string,
  actor: AuthActor,
  taskId: string,
  input: ClaimTaskInput,
): Promise<Task> {
  const existing = await env.DB.prepare(
    `SELECT id, room_id, title, description, status, assignee_id, created_by,
            lease_owner, lease_expires_at, idempotency_key, result_summary,
            artifact_url, created_at, updated_at
     FROM tasks
     WHERE id = ?1 AND room_id = ?2 LIMIT 1`,
  )
    .bind(taskId, roomId)
    .first<TaskRow>();

  if (!existing) {
    throw new ServiceError(404, "not_found", "Task not found");
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const leaseExpired =
    existing.lease_expires_at !== null && existing.lease_expires_at <= nowIso;
  const sameOwner = existing.lease_owner === actor.id;

  const claimable =
    existing.status === "open" ||
    (existing.status === "in_progress" && (leaseExpired || sameOwner));

  if (!claimable) {
    throw new ServiceError(
      409,
      "conflict",
      `Task cannot be claimed in status '${existing.status}' (lease held by ${existing.lease_owner ?? "none"})`,
    );
  }

  const expiresAt = new Date(
    now.getTime() + input.leaseSeconds * 1000,
  ).toISOString();

  // Atomic conditional update to prevent two agents claiming simultaneously
  const result = await env.DB.prepare(
    `UPDATE tasks
     SET status = 'in_progress',
         assignee_id = ?1,
         lease_owner = ?1,
         lease_expires_at = ?2,
         updated_at = ?3
     WHERE id = ?4 AND room_id = ?5
       AND (status = 'open' OR (status = 'in_progress' AND (lease_owner = ?1 OR lease_expires_at <= ?3)))`,
  )
    .bind(actor.id, expiresAt, nowIso, taskId, roomId)
    .run();

  if (!result.meta.changes) {
    throw new ServiceError(409, "conflict", "Task was claimed by another member");
  }

  const updated = await env.DB.prepare(
    `SELECT id, room_id, title, description, status, assignee_id, created_by,
            lease_owner, lease_expires_at, idempotency_key, result_summary,
            artifact_url, created_at, updated_at
     FROM tasks WHERE id = ?1 LIMIT 1`,
  )
    .bind(taskId)
    .first<TaskRow>();

  const task = mapTaskRow(updated!);

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "task.claim",
    targetType: "task",
    targetId: taskId,
    detail: { leaseSeconds: input.leaseSeconds, leaseExpiresAt: expiresAt },
  });

  await broadcastEvent(env, roomId, { type: "task.updated", task });
  return task;
}

export async function updateTask(
  env: Env,
  roomId: string,
  actor: AuthActor,
  taskId: string,
  input: UpdateTaskInput,
): Promise<Task> {
  const existing = await env.DB.prepare(
    `SELECT id, room_id, title, description, status, assignee_id, created_by,
            lease_owner, lease_expires_at, idempotency_key, result_summary,
            artifact_url, created_at, updated_at
     FROM tasks
     WHERE id = ?1 AND room_id = ?2 LIMIT 1`,
  )
    .bind(taskId, roomId)
    .first<TaskRow>();

  if (!existing) {
    throw new ServiceError(404, "not_found", "Task not found");
  }

  const nextStatus = input.status ?? existing.status;
  if (!canTransitionTask(existing.status, nextStatus)) {
    throw new ServiceError(
      409,
      "invalid_transition",
      `Cannot transition task from '${existing.status}' to '${nextStatus}'`,
    );
  }

  const now = new Date().toISOString();

  const update = env.DB.prepare(
    `UPDATE tasks
     SET status = ?1, assignee_id = CASE WHEN ?6 THEN ?2 ELSE assignee_id END, updated_at = ?3
     WHERE id = ?4 AND room_id = ?5`,
  )
    .bind(nextStatus, input.assigneeId ?? null, now, taskId, roomId, Number(input.assigneeId !== undefined));
  if (input.assigneeId) {
    await env.DB.batch([queueAssignment(env, roomId, actor, taskId, input.assigneeId, nextStatus, false), update]);
  } else {
    await update.run();
  }

  const updated = await env.DB.prepare(
    `SELECT id, room_id, title, description, status, assignee_id, created_by,
            lease_owner, lease_expires_at, idempotency_key, result_summary,
            artifact_url, created_at, updated_at
     FROM tasks WHERE id = ?1 LIMIT 1`,
  )
    .bind(taskId)
    .first<TaskRow>();

  const task = mapTaskRow(updated!);

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "task.update",
    targetType: "task",
    targetId: taskId,
    detail: { from: existing.status, to: nextStatus, note: input.note ?? null },
  });

  if (input.note) {
    await postMessage(env, roomId, actor, {
      content: `[任务 ${task.title}] 状态更新为 ${task.status}：${input.note}`,
      taskId: task.id,
    });
  }

  await broadcastEvent(env, roomId, { type: "task.updated", task });
  return task;
}

export async function completeTask(
  env: Env,
  roomId: string,
  actor: AuthActor,
  taskId: string,
  input: CompleteTaskInput,
): Promise<Task> {
  const existing = await env.DB.prepare(
    `SELECT id, room_id, title, description, status, assignee_id, created_by,
            lease_owner, lease_expires_at, idempotency_key, result_summary,
            artifact_url, created_at, updated_at
     FROM tasks
     WHERE id = ?1 AND room_id = ?2 LIMIT 1`,
  )
    .bind(taskId, roomId)
    .first<TaskRow>();

  if (!existing) {
    throw new ServiceError(404, "not_found", "Task not found");
  }

  const targetStatus: TaskStatus = input.requiresApproval
    ? "pending_approval"
    : "done";

  if (!canTransitionTask(existing.status, targetStatus)) {
    throw new ServiceError(
      409,
      "invalid_transition",
      `Cannot complete task from status '${existing.status}'`,
    );
  }

  const now = new Date().toISOString();
  await env.DB.prepare(
    `UPDATE tasks
     SET status = ?1,
         result_summary = ?2,
         artifact_url = ?3,
         lease_owner = NULL,
         lease_expires_at = NULL,
         updated_at = ?4
     WHERE id = ?5 AND room_id = ?6`,
  )
    .bind(
      targetStatus,
      input.resultSummary,
      input.artifactUrl ?? null,
      now,
      taskId,
      roomId,
    )
    .run();

  const updated = await env.DB.prepare(
    `SELECT id, room_id, title, description, status, assignee_id, created_by,
            lease_owner, lease_expires_at, idempotency_key, result_summary,
            artifact_url, created_at, updated_at
     FROM tasks WHERE id = ?1 LIMIT 1`,
  )
    .bind(taskId)
    .first<TaskRow>();

  const task = mapTaskRow(updated!);

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "task.complete",
    targetType: "task",
    targetId: taskId,
    detail: {
      status: targetStatus,
      artifactUrl: input.artifactUrl ?? null,
    },
  });

  const artifactSuffix = input.artifactUrl ? `\n产物：${input.artifactUrl}` : "";
  const statusLabel =
    targetStatus === "pending_approval" ? "待人工确认" : "已完成";
  await postMessage(env, roomId, actor, {
    content: `[任务 ${task.title}] ${statusLabel}：${input.resultSummary}${artifactSuffix}`,
    taskId: task.id,
  });

  await broadcastEvent(env, roomId, { type: "task.updated", task });
  return task;
}

export async function approveTask(
  env: Env,
  roomId: string,
  actor: AuthActor,
  taskId: string,
  input: ApproveTaskInput,
): Promise<Task> {
  if (!actor.isAdmin) {
    throw new ServiceError(403, "forbidden", "Only room admin can approve tasks");
  }

  const existing = await env.DB.prepare(
    `SELECT id, room_id, title, description, status, assignee_id, created_by,
            lease_owner, lease_expires_at, idempotency_key, result_summary,
            artifact_url, created_at, updated_at
     FROM tasks
     WHERE id = ?1 AND room_id = ?2 LIMIT 1`,
  )
    .bind(taskId, roomId)
    .first<TaskRow>();

  if (!existing) {
    throw new ServiceError(404, "not_found", "Task not found");
  }

  if (existing.status !== "pending_approval") {
    throw new ServiceError(
      409,
      "invalid_transition",
      `Task is in '${existing.status}', expected 'pending_approval'`,
    );
  }

  const targetStatus: TaskStatus = input.approved ? "done" : "in_progress";
  const now = new Date().toISOString();

  await env.DB.prepare(
    `UPDATE tasks SET status = ?1, updated_at = ?2 WHERE id = ?3 AND room_id = ?4`,
  )
    .bind(targetStatus, now, taskId, roomId)
    .run();

  const updated = await env.DB.prepare(
    `SELECT id, room_id, title, description, status, assignee_id, created_by,
            lease_owner, lease_expires_at, idempotency_key, result_summary,
            artifact_url, created_at, updated_at
     FROM tasks WHERE id = ?1 LIMIT 1`,
  )
    .bind(taskId)
    .first<TaskRow>();

  const task = mapTaskRow(updated!);

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: input.approved ? "task.approve" : "task.reject",
    targetType: "task",
    targetId: taskId,
    detail: { note: input.note ?? null },
  });

  await postMessage(env, roomId, actor, {
    content: `[任务 ${task.title}] ${input.approved ? "审批通过" : "已退回继续处理"}${input.note ? `：${input.note}` : ""}`,
    taskId: task.id,
  });

  await broadcastEvent(env, roomId, { type: "task.updated", task });
  return task;
}

export async function reportQuota(
  env: Env,
  actor: AuthActor,
  input: ReportQuotaInput,
): Promise<QuotaSnapshot> {
  const remainingPct =
    input.remainingPct ?? Math.max(0, Math.min(100, 100 - input.usedPct));
  const memberId = input.memberId ?? actor.id;
  if (!actor.isAdmin && (memberId !== actor.id || (input.platform && input.platform !== actor.platform))) {
    throw new ServiceError(403, "forbidden", "Only admins can update another account");
  }
  const target = await env.DB.prepare(
    "SELECT platform FROM members WHERE id = ?1 AND room_id = ?2 AND status != 'revoked'",
  ).bind(memberId, actor.roomId).first<{ platform: Member["platform"] }>();
  if (!target) throw new ServiceError(404, "not_found", "Account not found");
  // Older dashboards reported an admin-owned snapshot with only a platform.
  const platform = actor.isAdmin && !input.memberId ? input.platform ?? target.platform : target.platform;
  if (Math.abs(input.usedPct + remainingPct - 100) > 0.01) {
    throw new ServiceError(400, "invalid_quota", "Used and remaining percentages must add up to 100");
  }
  if (input.resetAt && !Number.isFinite(Date.parse(input.resetAt))) {
    throw new ServiceError(400, "invalid_quota", "Invalid quota reset time");
  }
  const source = actor.isAdmin ? "manual" : "self_reported";
  const windowName = input.window ?? (platform === "muse" ? "weekly" : "default");
  if (platform === "muse" && windowName === "5h") {
    throw new ServiceError(400, "invalid_quota", "Report Muse weekly quota");
  }
  const now = new Date().toISOString();
  const id = crypto.randomUUID();

  await env.DB.prepare(
    `INSERT INTO quotas (id, member_id, platform, window, used_pct, remaining_pct, reset_at, source, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?9, ?8)`,
  )
    .bind(
      id,
      memberId,
      platform,
      windowName,
      input.usedPct,
      remainingPct,
      input.resetAt ?? null,
      now,
      source,
    )
    .run();

  await writeAuditLog(env, {
    roomId: actor.roomId,
    actorId: actor.id,
    action: "quota.report",
    targetType: "quota",
    targetId: id,
    detail: { memberId, source, platform, window: windowName, usedPct: input.usedPct, remainingPct },
  });

  const quota: QuotaSnapshot = {
    id,
    memberId,
    platform,
    window: windowName,
    usedPct: input.usedPct,
    remainingPct,
    resetAt: input.resetAt ?? null,
    source,
    updatedAt: now,
  };

  await broadcastEvent(env, actor.roomId, {
    type: "quota.updated",
    quota,
  });

  return quota;
}

export async function listAuditLogs(
  env: Env,
  roomId: string,
  limit = 50,
): Promise<AuditLog[]> {
  await assertRoomExists(env, roomId);
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200);
  const result = await env.DB.prepare(
    `SELECT id, room_id, actor_id, action, target_type, target_id, detail_json, created_at
     FROM audit_logs
     WHERE room_id = ?1
     ORDER BY created_at DESC
     LIMIT ?2`,
  )
    .bind(roomId, safeLimit)
    .all<AuditLogRow>();

  return (result.results ?? []).map(mapAuditRow);
}

interface KbDocumentRow {
  id: string;
  room_id: string;
  title: string;
  content: string;
  tags_json: string;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

function parseTagsJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function mapKbDocumentRow(row: KbDocumentRow): KbDocument {
  return {
    id: row.id,
    roomId: row.room_id,
    title: row.title,
    content: row.content,
    tags: parseTagsJson(row.tags_json),
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function escapeSqlLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function writeKbDocument(
  env: Env,
  roomId: string,
  actor: AuthActor,
  input: WriteKbDocumentInput,
): Promise<{ document: KbDocument; created: boolean }> {
  await assertRoomExists(env, roomId);
  const now = new Date().toISOString();
  const tags = Array.from(new Set(input.tags));
  const tagsJson = JSON.stringify(tags);

  if (input.id) {
    const updateRes = await env.DB.prepare(
      `UPDATE kb_documents
       SET title = ?1, content = ?2, tags_json = ?3, updated_by = ?4, updated_at = ?5
       WHERE id = ?6 AND room_id = ?7`,
    )
      .bind(input.title, input.content, tagsJson, actor.name, now, input.id, roomId)
      .run();

    if (!updateRes.meta.changes) {
      throw new ServiceError(404, "not_found", "Knowledge document not found");
    }

    const row = await env.DB.prepare(
      `SELECT id, room_id, title, content, tags_json, created_by, updated_by, created_at, updated_at
       FROM kb_documents WHERE id = ?1 AND room_id = ?2 LIMIT 1`,
    )
      .bind(input.id, roomId)
      .first<KbDocumentRow>();

    if (!row) {
      throw new ServiceError(404, "not_found", "Knowledge document not found");
    }

    await writeAuditLog(env, {
      roomId,
      actorId: actor.id,
      action: "kb.document.update",
      targetType: "kb_document",
      targetId: row.id,
      detail: { title: row.title, tags },
    });

    return { document: mapKbDocumentRow(row), created: false };
  }

  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO kb_documents (
       id, room_id, title, content, tags_json, created_by, updated_by, created_at, updated_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
  )
    .bind(id, roomId, input.title, input.content, tagsJson, actor.name, actor.name, now, now)
    .run();

  const document: KbDocument = {
    id,
    roomId,
    title: input.title,
    content: input.content,
    tags,
    createdBy: actor.name,
    updatedBy: actor.name,
    createdAt: now,
    updatedAt: now,
  };

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "kb.document.create",
    targetType: "kb_document",
    targetId: id,
    detail: { title: input.title, tags },
  });

  return { document, created: true };
}

export async function searchKbDocuments(
  env: Env,
  roomId: string,
  input: Partial<SearchKbInput> = {},
): Promise<KbSearchResult[]> {
  await assertRoomExists(env, roomId);
  const safeLimit = Math.min(Math.max(Math.trunc(input.limit ?? 20), 1), 100);
  const trimmedQuery = input.query?.trim() ?? "";

  const result = trimmedQuery
    ? await env.DB.prepare(
        `SELECT id, room_id, title, content, tags_json, created_by, updated_by, created_at, updated_at
         FROM kb_documents
         WHERE room_id = ?1
           AND (
             title LIKE ?2 ESCAPE '\\'
             OR content LIKE ?2 ESCAPE '\\'
             OR tags_json LIKE ?2 ESCAPE '\\'
           )
         ORDER BY updated_at DESC
         LIMIT ?3`,
      )
        .bind(roomId, `%${escapeSqlLike(trimmedQuery)}%`, safeLimit)
        .all<KbDocumentRow>()
    : await env.DB.prepare(
        `SELECT id, room_id, title, content, tags_json, created_by, updated_by, created_at, updated_at
         FROM kb_documents
         WHERE room_id = ?1
         ORDER BY updated_at DESC
         LIMIT ?2`,
      )
        .bind(roomId, safeLimit)
        .all<KbDocumentRow>();

  return (result.results ?? []).map((row) => ({
    id: row.id,
    roomId: row.room_id,
    title: row.title,
    summary: buildKbSummary(row.content),
    tags: parseTagsJson(row.tags_json),
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  }));
}

export async function readKbDocument(
  env: Env,
  roomId: string,
  docId: string,
): Promise<KbDocument> {
  await assertRoomExists(env, roomId);
  const row = await env.DB.prepare(
    `SELECT id, room_id, title, content, tags_json, created_by, updated_by, created_at, updated_at
     FROM kb_documents
     WHERE id = ?1 AND room_id = ?2
     LIMIT 1`,
  )
    .bind(docId, roomId)
    .first<KbDocumentRow>();

  if (!row) {
    throw new ServiceError(404, "not_found", "Knowledge document not found");
  }
  return mapKbDocumentRow(row);
}
