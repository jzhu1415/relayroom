import type { MiddlewareHandler } from "hono";
import type { MemberRole, Platform } from "@relayroom/shared";
import type { AppVariables, AuthActor, Env } from "./types.js";

export async function hashToken(token: string): Promise<string> {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function timingSafeEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  if (aBytes.length !== bBytes.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i]! ^ bBytes[i]!;
  }
  return diff === 0;
}

export function extractBearerToken(
  authHeader: string | undefined,
  queryToken: string | undefined,
): string | null {
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  if (queryToken && queryToken.trim().length > 0) {
    return queryToken.trim();
  }
  return null;
}

interface MemberTokenRow {
  id: string;
  room_id: string;
  name: string;
  role: MemberRole;
  platform: Platform;
}

export async function resolveActorFromToken(
  token: string,
  env: Env,
): Promise<AuthActor | null> {
  if (
    env.RELAYROOM_ADMIN_TOKEN &&
    env.RELAYROOM_ADMIN_TOKEN.length > 0 &&
    timingSafeEqual(token, env.RELAYROOM_ADMIN_TOKEN)
  ) {
    return {
      id: "owner",
      roomId: "main",
      name: "Owner",
      role: "human",
      platform: "web",
      isAdmin: true,
    };
  }

  const tokenHash = await hashToken(token);
  const row = await env.DB.prepare(
    `SELECT id, room_id, name, role, platform
     FROM members
     WHERE token_hash = ?1 AND revoked_at IS NULL AND status != 'revoked'
     LIMIT 1`,
  )
    .bind(tokenHash)
    .first<MemberTokenRow>();

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    roomId: row.room_id,
    name: row.name,
    role: row.role,
    platform: row.platform,
    isAdmin: false,
  };
}

export const requireAuth: MiddlewareHandler<{
  Bindings: Env;
  Variables: AppVariables;
}> = async (c, next) => {
  const token = extractBearerToken(
    c.req.header("Authorization"),
    // Browser WebSocket upgrades cannot set Authorization. File downloads
    // and other REST calls use bearer headers so URLs can safely be copied.
    c.req.path.endsWith("/ws") && c.req.header("Upgrade")?.toLowerCase() === "websocket"
      ? c.req.query("token") : undefined,
  );
  if (!token) {
    return c.json(
      { error: "unauthorized", message: "Missing bearer token" },
      401,
    );
  }

  const actor = await resolveActorFromToken(token, c.env);
  if (!actor) {
    return c.json(
      { error: "unauthorized", message: "Invalid or revoked token" },
      401,
    );
  }

  c.set("actor", actor);
  await next();
};
