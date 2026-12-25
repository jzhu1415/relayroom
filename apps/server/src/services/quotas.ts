import type { Member, QuotaSnapshot, ReportQuotaInput } from "@relayroom/shared";
import type { AuthActor, Env } from "../types.js";
import { broadcastEvent, ServiceError, writeAuditLog } from "./common.js";

export interface QuotaRow {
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

export function mapQuotaRow(row: QuotaRow): QuotaSnapshot {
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
