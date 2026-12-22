import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  extractMentions,
  PostMessageInputSchema,
  type Member,
  type Message,
  type WsServerEvent,
} from "@relayroom/shared";
import { requireAuth } from "./auth.js";
import { rateLimitMiddleware } from "./rate-limit.js";
import type { AppVariables, Env } from "./types.js";

export { RoomDO } from "./room-do.js";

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

function mapMemberRow(row: MemberRow): Member {
  return {
    id: row.id,
    roomId: row.room_id,
    name: row.name,
    role: row.role,
    platform: row.platform,
    status: row.status,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  };
}

export function createApp() {
  const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

  app.use("*", async (c, next) => {
    const origin = c.env.CORS_ORIGIN ?? "*";
    const handler = cors({
      origin,
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization"],
    });
    return handler(c, next);
  });

  app.use("/api/*", rateLimitMiddleware);
  app.use("/api/*", requireAuth);

  app.get("/health", (c) => {
    return c.json({
      ok: true,
      service: "relayroom-server",
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/api/rooms/:roomId", async (c) => {
    const roomId = c.req.param("roomId");
    const room = await c.env.DB.prepare(
      `SELECT id, name, created_at FROM rooms WHERE id = ?1 LIMIT 1`,
    )
      .bind(roomId)
      .first<RoomRow>();

    if (!room) {
      return c.json({ error: "not_found", message: "Room not found" }, 404);
    }

    const membersResult = await c.env.DB.prepare(
      `SELECT id, room_id, name, role, platform, status, created_at, revoked_at
       FROM members
       WHERE room_id = ?1 AND status != 'revoked'
       ORDER BY created_at ASC`,
    )
      .bind(roomId)
      .all<MemberRow>();

    return c.json({
      room: {
        id: room.id,
        name: room.name,
        createdAt: room.created_at,
      },
      members: (membersResult.results ?? []).map(mapMemberRow),
      actor: c.get("actor"),
    });
  });

  app.get("/api/rooms/:roomId/messages", async (c) => {
    const roomId = c.req.param("roomId");
    const limitRaw = Number(c.req.query("limit") ?? "50");
    const limit = Number.isFinite(limitRaw)
      ? Math.min(Math.max(Math.trunc(limitRaw), 1), 200)
      : 50;
    const afterSeqRaw = c.req.query("afterSeq");
    const afterSeq = afterSeqRaw !== undefined ? Number(afterSeqRaw) : null;

    let rows: MessageRow[];
    if (afterSeq !== null && Number.isFinite(afterSeq)) {
      const result = await c.env.DB.prepare(
        `SELECT id, room_id, seq, sender_id, sender_name, sender_role, content,
                mentions_json, task_id, reply_to_id, created_at
         FROM messages
         WHERE room_id = ?1 AND seq > ?2
         ORDER BY seq ASC
         LIMIT ?3`,
      )
        .bind(roomId, Math.trunc(afterSeq), limit)
        .all<MessageRow>();
      rows = result.results ?? [];
    } else {
      const result = await c.env.DB.prepare(
        `SELECT id, room_id, seq, sender_id, sender_name, sender_role, content,
                mentions_json, task_id, reply_to_id, created_at
         FROM messages
         WHERE room_id = ?1
         ORDER BY seq DESC
         LIMIT ?2`,
      )
        .bind(roomId, limit)
        .all<MessageRow>();
      rows = (result.results ?? []).reverse();
    }

    return c.json({
      messages: rows.map(mapMessageRow),
    });
  });

  app.post("/api/rooms/:roomId/messages", async (c) => {
    const roomId = c.req.param("roomId");
    const actor = c.get("actor");

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json(
        { error: "invalid_json", message: "Request body must be valid JSON" },
        400,
      );
    }

    const parsed = PostMessageInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "validation_error",
          message: "Invalid message payload",
          issues: parsed.error.issues,
        },
        400,
      );
    }

    const room = await c.env.DB.prepare(
      `SELECT id FROM rooms WHERE id = ?1 LIMIT 1`,
    )
      .bind(roomId)
      .first<{ id: string }>();

    if (!room) {
      return c.json({ error: "not_found", message: "Room not found" }, 404);
    }

    const doId = c.env.ROOM_DO.idFromName(roomId);
    const stub = c.env.ROOM_DO.get(doId);

    const seqRes = await stub.fetch("https://room-do/next-seq", {
      method: "POST",
    });
    if (!seqRes.ok) {
      return c.json(
        { error: "internal_error", message: "Failed to allocate message seq" },
        500,
      );
    }
    const { seq } = (await seqRes.json()) as { seq: number };

    const senderName =
      actor.isAdmin && parsed.data.senderName
        ? parsed.data.senderName
        : actor.name;
    const mentions = extractMentions(parsed.data.content);
    const now = new Date().toISOString();
    const id = crypto.randomUUID();

    await c.env.DB.prepare(
      `INSERT INTO messages (
         id, room_id, seq, sender_id, sender_name, sender_role,
         content, mentions_json, task_id, reply_to_id, created_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
    )
      .bind(
        id,
        roomId,
        seq,
        actor.id,
        senderName,
        actor.role,
        parsed.data.content,
        JSON.stringify(mentions),
        parsed.data.taskId ?? null,
        parsed.data.replyToId ?? null,
        now,
      )
      .run();

    const message: Message = {
      id,
      roomId,
      seq,
      senderId: actor.id,
      senderName,
      senderRole: actor.role,
      content: parsed.data.content,
      mentions,
      taskId: parsed.data.taskId ?? null,
      replyToId: parsed.data.replyToId ?? null,
      createdAt: now,
    };

    const event: WsServerEvent = {
      type: "message.created",
      message,
    };

    await stub.fetch("https://room-do/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    });

    return c.json({ message }, 201);
  });

  app.get("/api/rooms/:roomId/ws", async (c) => {
    const roomId = c.req.param("roomId");
    const actor = c.get("actor");

    if (c.req.header("Upgrade") !== "websocket") {
      return c.json(
        { error: "upgrade_required", message: "Expected WebSocket upgrade" },
        426,
      );
    }

    const doId = c.env.ROOM_DO.idFromName(roomId);
    const stub = c.env.ROOM_DO.get(doId);

    const forwardUrl = new URL("https://room-do/ws");
    forwardUrl.searchParams.set("roomId", roomId);
    forwardUrl.searchParams.set("actorId", actor.id);
    forwardUrl.searchParams.set("actorName", actor.name);

    return stub.fetch(forwardUrl.toString(), {
      headers: c.req.raw.headers,
    });
  });

  return app;
}

const app = createApp();
export default app;
