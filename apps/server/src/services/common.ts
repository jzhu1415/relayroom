import type { AuditLog, WsServerEvent } from "@relayroom/shared";
import type { Env } from "../types.js";

export class ServiceError extends Error {
  constructor(
    public readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 500 | 503,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface RoomRow {
  id: string;
  name: string;
  created_at: string;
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

export function parseStringArrayJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export function escapeSqlLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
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

export async function broadcastEvent(
  env: Env,
  roomId: string,
  event: WsServerEvent,
): Promise<void> {
  const doId = env.ROOM_DO.idFromName(roomId);
  const stub = env.ROOM_DO.get(doId);
  await stub.fetch("https://room-do/broadcast", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(event),
  });
}

export async function assertRoomExists(env: Env, roomId: string): Promise<RoomRow> {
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

export async function listAuditLogs(
  env: Env,
  roomId: string,
  limit = 50,
): Promise<AuditLog[]> {
  await assertRoomExists(env, roomId);
  const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 200) : 50;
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
