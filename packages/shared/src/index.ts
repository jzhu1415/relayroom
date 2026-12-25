import { z } from "zod";
import { AttachmentSchema, MAX_FILES } from "./attachments.js";
export * from "./attachments.js";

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

export const WakeStatusStateSchema = z.enum([
  "idle",
  "queued",
  "sending",
  "ok",
  "failed",
]);
export type WakeStatusState = z.infer<typeof WakeStatusStateSchema>;

export const MemberWakeStatusSchema = z.object({
  memberId: z.string(),
  configured: z.boolean(),
  state: WakeStatusStateSchema,
  lastError: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type MemberWakeStatus = z.infer<typeof MemberWakeStatusSchema>;

export const MemberSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  name: z.string().min(1).max(64),
  role: MemberRoleSchema,
  platform: PlatformSchema,
  status: MemberStatusSchema,
  avatarUrl: z.string().nullable().optional(),
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
});
export type Member = z.infer<typeof MemberSchema>;

export const SetMemberAvatarInputSchema = z.object({
  avatarUrl: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(
      (v) => v.startsWith("/") || v.startsWith("https://") || v.startsWith("http://"),
      "avatarUrl must be a relative path (/...) or http(s) URL",
    )
    .nullable(),
});
export type SetMemberAvatarInput = z.infer<typeof SetMemberAvatarInputSchema>;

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
  content: z.string().max(16000),
  attachments: z.array(AttachmentSchema).max(MAX_FILES).optional(),
  mentions: z.array(z.string()),
  taskId: z.string().nullable(),
  replyToId: z.string().nullable(),
  createdAt: z.string(),
}).refine(m => m.content.length > 0 || !!m.attachments?.length, "Message must have text or attachments");
export type Message = z.infer<typeof MessageSchema>;

export const PostMessageInputSchema = z.object({
  content: z.string().trim().min(1).max(16000),
  senderName: z.string().trim().min(1).max(64).optional(),
  taskId: z.string().trim().min(1).nullable().optional(),
  replyToId: z.string().trim().min(1).nullable().optional(),
  relay: z.array(z.string().trim().min(1).max(64)).min(2).max(10).optional(),
});
export type PostMessageInput = z.infer<typeof PostMessageInputSchema>;

export const RelayStatusSchema = z.enum(["active", "completed", "cancelled"]);
export type RelayStatus = z.infer<typeof RelayStatusSchema>;

export const RelayParticipantSchema = z.object({
  memberId: z.string(),
  memberName: z.string(),
});
export type RelayParticipant = z.infer<typeof RelayParticipantSchema>;

export const RelaySchema = z.object({
  id: z.string(),
  roomId: z.string(),
  rootMessageId: z.string(),
  topic: z.string(),
  participants: z.array(RelayParticipantSchema),
  currentIndex: z.number().int().nonnegative(),
  currentMessageId: z.string(),
  status: RelayStatusSchema,
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Relay = z.infer<typeof RelaySchema>;

export const ReadReceiptSchema = z.object({
  roomId: z.string(),
  memberId: z.string(),
  memberName: z.string(),
  lastReadSeq: z.number().int().nonnegative(),
  updatedAt: z.string(),
});
export type ReadReceipt = z.infer<typeof ReadReceiptSchema>;

export const MarkReadInputSchema = z.object({
  lastReadSeq: z.number().int().nonnegative(),
});
export type MarkReadInput = z.infer<typeof MarkReadInputSchema>;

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

export function isArtifactUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export const CompleteTaskInputSchema = z.object({
  resultSummary: z.string().trim().min(1).max(8000),
  artifactUrl: z.string().trim().max(2048).refine(isArtifactUrl, "Expected HTTP(S) URL").nullable().optional(),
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

export const MuseModeSchema = z.enum(["mentions", "public", "paused"]);
export interface MuseStatus {
  memberId: string;
  mode: z.infer<typeof MuseModeSchema>;
  checkedAt: string | null;
  pending: number;
  replies24h: number;
}

export const QuotaSourceSchema = z.enum(["auto", "self_reported", "manual"]);
export type QuotaSource = z.infer<typeof QuotaSourceSchema>;

export const QuotaWindowSchema = z.enum(["5h", "weekly", "default"]);
export type QuotaWindow = z.infer<typeof QuotaWindowSchema>;

export const QuotaSnapshotSchema = z.object({
  id: z.string(),
  memberId: z.string(),
  platform: PlatformSchema,
  window: QuotaWindowSchema.default("default"),
  usedPct: z.number().min(0).max(100),
  remainingPct: z.number().min(0).max(100),
  resetAt: z.string().nullable(),
  source: QuotaSourceSchema,
  updatedAt: z.string(),
});
export type QuotaSnapshot = z.infer<typeof QuotaSnapshotSchema>;

export const ReportQuotaInputSchema = z.object({
  memberId: z.string().min(1).optional(),
  usedPct: z.number().min(0).max(100),
  remainingPct: z.number().min(0).max(100).optional(),
  resetAt: z.string().trim().nullable().optional(),
  platform: PlatformSchema.optional(),
  window: QuotaWindowSchema.optional(),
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
    type: z.literal("read.updated"),
    receipt: ReadReceiptSchema,
  }),
  z.object({
    type: z.literal("quota.updated"),
    quota: QuotaSnapshotSchema,
  }),
  z.object({
    type: z.literal("relay.updated"),
    relay: RelaySchema,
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

export interface MentionSegment {
  text: string;
  isMention: boolean;
  name?: string;
}

const MENTION_LEADING_BOUNDARY = /[\s([{"'*（【「『《“‘，。、；：！？]/u;
const MENTION_TRAILING_REJECT = /^[/.][\p{L}\p{N}_-]/u;
const MENTION_TOKEN_REGEX = /@([\p{L}\p{N}_-]{1,64})/gu;

function splitCodeSegments(
  content: string,
): Array<{ text: string; start: number; isCode: boolean }> {
  const segments: Array<{ text: string; start: number; isCode: boolean }> = [];
  let plainStart = 0;
  let i = 0;

  const pushPlain = (end: number) => {
    if (end > plainStart) {
      segments.push({
        text: content.slice(plainStart, end),
        start: plainStart,
        isCode: false,
      });
    }
  };

  while (i < content.length) {
    // Fenced code blocks starting at the beginning of a line (``` or ~~~)
    if (i === 0 || content[i - 1] === "\n") {
      const rest = content.slice(i);
      const fenceMatch = /^( {0,3})(`{3,}|~{3,})/.exec(rest);
      const fence = fenceMatch?.[2];
      if (fenceMatch && fence) {
        const fenceChar = fence[0];
        const fenceLen = fence.length;
        const firstNewline = content.indexOf("\n", i + fenceMatch[0].length);
        let closeEnd = content.length;

        if (firstNewline !== -1) {
          let lineStart = firstNewline + 1;
          while (lineStart < content.length) {
            const nextNewline = content.indexOf("\n", lineStart);
            const lineEnd = nextNewline === -1 ? content.length : nextNewline;
            const line = content.slice(lineStart, lineEnd);
            const closeRegex = new RegExp(
              `^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`,
            );
            if (closeRegex.test(line)) {
              closeEnd = nextNewline === -1 ? content.length : nextNewline + 1;
              break;
            }
            if (nextNewline === -1) break;
            lineStart = nextNewline + 1;
          }
        }

        pushPlain(i);
        segments.push({
          text: content.slice(i, closeEnd),
          start: i,
          isCode: true,
        });
        i = closeEnd;
        plainStart = i;
        continue;
      }
    }

    // Inline code spans (supports single or multi-backtick delimiters)
    if (content[i] === "`") {
      let tickLen = 1;
      while (i + tickLen < content.length && content[i + tickLen] === "`") {
        tickLen++;
      }

      let search = i + tickLen;
      let closeIdx = -1;
      while (search < content.length) {
        const idx = content.indexOf("`", search);
        if (idx === -1) break;
        let runLen = 1;
        while (idx + runLen < content.length && content[idx + runLen] === "`") {
          runLen++;
        }
        if (runLen === tickLen) {
          closeIdx = idx;
          break;
        }
        search = idx + runLen;
      }

      if (closeIdx !== -1) {
        pushPlain(i);
        const end = closeIdx + tickLen;
        segments.push({
          text: content.slice(i, end),
          start: i,
          isCode: true,
        });
        i = end;
        plainStart = i;
        continue;
      }

      i += tickLen;
      continue;
    }

    i++;
  }

  pushPlain(content.length);
  return segments;
}

/**
 * Split message content into plain-text and valid @mention segments.
 * Skips fenced code blocks, inline code spans, emails, URLs/paths,
 * scoped packages (e.g. @scope/pkg), domains (e.g. @example.com), and @@foo.
 * When knownNames is provided, only matches names in that set (case-insensitive).
 */
export function splitMessageMentions(
  content: string,
  knownNames?: ReadonlySet<string>,
): MentionSegment[] {
  const result: MentionSegment[] = [];
  const normalizedKnown =
    knownNames !== undefined
      ? new Set(Array.from(knownNames, (name) => name.toLowerCase()))
      : undefined;

  const pushPlain = (text: string) => {
    if (!text) return;
    const last = result[result.length - 1];
    if (last && !last.isMention) {
      last.text += text;
    } else {
      result.push({ text, isMention: false });
    }
  };

  for (const segment of splitCodeSegments(content)) {
    if (segment.isCode) {
      pushPlain(segment.text);
      continue;
    }

    const regex = new RegExp(MENTION_TOKEN_REGEX.source, "gu");
    let cursor = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(segment.text)) !== null) {
      const full = match[0];
      const name = match[1];
      if (!name) continue;
      const globalStart = segment.start + match.index;
      const globalEnd = globalStart + full.length;
      const prevChar = globalStart > 0 ? content[globalStart - 1] : undefined;

      const hasValidLead =
        prevChar === undefined || MENTION_LEADING_BOUNDARY.test(prevChar);
      const hasValidTrail = !MENTION_TRAILING_REJECT.test(
        content.slice(globalEnd),
      );
      const isBroadcastMention = name === "所有人" || name.toLowerCase() === "all";
      const matchesKnown =
        normalizedKnown === undefined ||
        isBroadcastMention ||
        normalizedKnown.has(name.toLowerCase());

      if (hasValidLead && hasValidTrail && matchesKnown) {
        pushPlain(segment.text.slice(cursor, match.index));
        result.push({ text: full, isMention: true, name });
        cursor = match.index + full.length;
      }
    }

    pushPlain(segment.text.slice(cursor));
  }

  return result;
}

/**
 * Extract unique @mentions from message content.
 * Supports @name with letters, digits, underscores, hyphens, and CJK characters.
 */
export function extractMentions(content: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const segment of splitMessageMentions(content)) {
    if (segment.isMention && segment.name && !seen.has(segment.name)) {
      seen.add(segment.name);
      result.push(segment.name);
    }
  }
  return result;
}

export const KbDocumentSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  title: z.string().min(1).max(200),
  content: z.string().min(1).max(64000),
  tags: z.array(z.string()),
  createdBy: z.string(),
  updatedBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type KbDocument = z.infer<typeof KbDocumentSchema>;

export const KbSearchResultSchema = z.object({
  id: z.string(),
  roomId: z.string(),
  title: z.string(),
  summary: z.string(),
  tags: z.array(z.string()),
  updatedBy: z.string(),
  updatedAt: z.string(),
});
export type KbSearchResult = z.infer<typeof KbSearchResultSchema>;

export const WriteKbDocumentInputSchema = z.object({
  id: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(64000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
});
export type WriteKbDocumentInput = z.infer<typeof WriteKbDocumentInputSchema>;

export const SearchKbInputSchema = z.object({
  query: z.string().trim().max(200).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});
export type SearchKbInput = z.infer<typeof SearchKbInputSchema>;

export const ReadKbInputSchema = z.object({
  id: z.string().trim().min(1),
});
export type ReadKbInput = z.infer<typeof ReadKbInputSchema>;

export function buildKbSummary(content: string, maxLength = 240): string {
  const normalized = content.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1)}…`;
}
