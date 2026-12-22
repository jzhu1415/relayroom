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

export const CreateMemberInputSchema = z.object({
  name: z.string().trim().min(1).max(64),
  role: MemberRoleSchema.default("agent"),
  platform: PlatformSchema.default("muse"),
});
export type CreateMemberInput = z.infer<typeof CreateMemberInputSchema>;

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
  idempotencyKey: z.string().nullable(),
  resultSummary: z.string().nullable(),
  artifactUrl: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Task = z.infer<typeof TaskSchema>;

export const CreateTaskInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(16000).default(""),
  assigneeId: z.string().trim().min(1).nullable().optional(),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});
export type CreateTaskInput = z.infer<typeof CreateTaskInputSchema>;

export const ClaimTaskInputSchema = z.object({
  leaseSeconds: z.number().int().min(30).max(3600).default(600),
});
export type ClaimTaskInput = z.infer<typeof ClaimTaskInputSchema>;

export const UpdateTaskInputSchema = z.object({
  status: z.enum(["in_progress", "blocked", "pending_approval", "open"]).optional(),
  note: z.string().trim().min(1).max(4000).optional(),
  assigneeId: z.string().trim().min(1).nullable().optional(),
});
export type UpdateTaskInput = z.infer<typeof UpdateTaskInputSchema>;

export const CompleteTaskInputSchema = z.object({
  resultSummary: z.string().trim().min(1).max(8000),
  artifactUrl: z.string().trim().url().nullable().optional(),
  requiresApproval: z.boolean().default(false),
});
export type CompleteTaskInput = z.infer<typeof CompleteTaskInputSchema>;

export const ApproveTaskInputSchema = z.object({
  approved: z.boolean(),
  note: z.string().trim().max(2000).optional(),
});
export type ApproveTaskInput = z.infer<typeof ApproveTaskInputSchema>;

export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  open: ["in_progress", "blocked"],
  in_progress: ["pending_approval", "blocked", "done", "open"],
  pending_approval: ["done", "in_progress", "blocked"],
  blocked: ["open", "in_progress"],
  done: ["open"],
};

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  if (from === to) return true;
  return TASK_TRANSITIONS[from].includes(to);
}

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

export const ReportQuotaInputSchema = z.object({
  usedPct: z.number().min(0).max(100),
  remainingPct: z.number().min(0).max(100).optional(),
  resetAt: z.string().trim().nullable().optional(),
  platform: PlatformSchema.optional(),
});
export type ReportQuotaInput = z.infer<typeof ReportQuotaInputSchema>;

export const AuditLogSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  actorId: z.string(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  detail: z.record(z.unknown()),
  createdAt: z.string(),
});
export type AuditLog = z.infer<typeof AuditLogSchema>;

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
    type: z.literal("task.created"),
    task: TaskSchema,
  }),
  z.object({
    type: z.literal("task.updated"),
    task: TaskSchema,
  }),
  z.object({
    type: z.literal("member.joined"),
    member: MemberSchema,
  }),
  z.object({
    type: z.literal("member.revoked"),
    memberId: z.string(),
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
