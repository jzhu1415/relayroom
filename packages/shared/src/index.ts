import { z } from "zod";

export const MemberRoleSchema = z.enum(["human", "agent", "system"]);
export type MemberRole = z.infer<typeof MemberRoleSchema>;

export const PlatformSchema = z.enum([
  "web",
  "muse",
  "codex",
  "antigravity",
  "hermes",
  "mcp",
  "other",
]);
export type Platform = z.infer<typeof PlatformSchema>;

export const MemberStatusSchema = z.enum(["active", "offline", "revoked"]);
export type MemberStatus = z.infer<typeof MemberStatusSchema>;

export const MemberSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  name: z.string().min(1).max(64),
  role: MemberRoleSchema,
  platform: PlatformSchema,
  status: MemberStatusSchema,
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
});
export type Member = z.infer<typeof MemberSchema>;

export const MessageSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  seq: z.number().int().nonnegative(),
  senderId: z.string(),
  senderName: z.string(),
  senderRole: MemberRoleSchema,
  content: z.string().min(1).max(16000),
  mentions: z.array(z.string()),
  taskId: z.string().nullable(),
  replyToId: z.string().nullable(),
  createdAt: z.string(),
});
export type Message = z.infer<typeof MessageSchema>;

export const PostMessageInputSchema = z.object({
  content: z.string().trim().min(1).max(16000),
  senderName: z.string().trim().min(1).max(64).optional(),
  taskId: z.string().trim().min(1).nullable().optional(),
  replyToId: z.string().trim().min(1).nullable().optional(),
});
export type PostMessageInput = z.infer<typeof PostMessageInputSchema>;

export const TaskStatusSchema = z.enum([
  "open",
  "in_progress",
  "pending_approval",
  "blocked",
  "done",
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  title: z.string().min(1).max(200),
  description: z.string().max(16000),
  status: TaskStatusSchema,
  assigneeId: z.string().nullable(),
  createdBy: z.string(),
  leaseOwner: z.string().nullable(),
  leaseExpiresAt: z.string().nullable(),
  resultSummary: z.string().nullable(),
  artifactUrl: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Task = z.infer<typeof TaskSchema>;

export const QuotaSourceSchema = z.enum(["auto", "self_reported", "manual"]);
export type QuotaSource = z.infer<typeof QuotaSourceSchema>;

export const QuotaSnapshotSchema = z.object({
  id: z.string(),
  memberId: z.string(),
  platform: PlatformSchema,
  usedPct: z.number().min(0).max(100),
  remainingPct: z.number().min(0).max(100),
  resetAt: z.string().nullable(),
  source: QuotaSourceSchema,
  updatedAt: z.string(),
});
export type QuotaSnapshot = z.infer<typeof QuotaSnapshotSchema>;

export const WsServerEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("connected"),
    roomId: z.string(),
    serverTime: z.string(),
  }),
  z.object({
    type: z.literal("message.created"),
    message: MessageSchema,
  }),
  z.object({
    type: z.literal("pong"),
    ts: z.number(),
  }),
  z.object({
    type: z.literal("error"),
    code: z.string(),
    message: z.string(),
  }),
]);
export type WsServerEvent = z.infer<typeof WsServerEventSchema>;

export const WsClientEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ping"),
    ts: z.number().optional(),
  }),
  z.object({
    type: z.literal("message.send"),
    payload: PostMessageInputSchema,
  }),
]);
export type WsClientEvent = z.infer<typeof WsClientEventSchema>;

/**
 * Extract unique @mentions from message content.
 * Supports @name with letters, digits, underscores, hyphens, and CJK characters.
 */
export function extractMentions(content: string): string[] {
  const regex = /(?:^|[\s(])@([\p{L}\p{N}_-]{1,64})/gu;
  const seen = new Set<string>();
  const result: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const name = match[1];
    if (name && !seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  return result;
}
