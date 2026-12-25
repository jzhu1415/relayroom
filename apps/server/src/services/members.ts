import type {
  CreateMemberInput,
  Member,
  MemberWakeStatus,
} from "@relayroom/shared";
import { hashToken } from "../auth.js";
import { museStatuses } from "../muse.js";
import type { AuthActor, Env } from "../types.js";
import {
  assertRoomExists,
  broadcastEvent,
  ServiceError,
  writeAuditLog,
} from "./common.js";
import { mapQuotaRow, type QuotaRow } from "./quotas.js";
import { mapReadReceiptRow, type ReadReceiptRow } from "./read-receipts.js";
import { listActiveRelays } from "./relays.js";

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

interface WakeStatusRow {
  member_id: string;
  configured: number;
  active_state: "queued" | "sending" | null;
  last_sent_at: string | null;
  last_error_json: string | null;
  last_error_at: string | null;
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

export async function getRoomDirectory(env: Env, roomId: string) {
  const [room, membersResult] = await Promise.all([
    assertRoomExists(env, roomId),
    env.DB.prepare(
      `SELECT id, room_id, name, role, platform, status, avatar_url, created_at, revoked_at
       FROM members
       WHERE room_id = ?1 AND status != 'revoked'
       ORDER BY created_at ASC`,
    )
      .bind(roomId)
      .all<MemberRow>(),
  ]);
  return {
    room: {
      id: room.id,
      name: room.name,
      createdAt: room.created_at,
    },
    members: (membersResult.results ?? []).map(mapMemberRow),
  };
}

export async function getRoomWithMembers(env: Env, roomId: string) {
  const [directory, receiptsResult, wakeStatusResult, quotasResult, muse, relays] = await Promise.all([
    getRoomDirectory(env, roomId),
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
    listActiveRelays(env, roomId),
  ]);

  return {
    ...directory,
    readReceipts: (receiptsResult.results ?? []).map(mapReadReceiptRow),
    wakeStatuses: (wakeStatusResult.results ?? []).map(mapWakeStatusRow),
    muse,
    quotas: (quotasResult.results ?? []).map(mapQuotaRow),
    relays,
  };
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
