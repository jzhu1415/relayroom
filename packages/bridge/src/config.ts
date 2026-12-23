import { z } from "zod";

export const BridgeModeSchema = z.enum(["acp", "command", "echo"]);
export type BridgeMode = z.infer<typeof BridgeModeSchema>;

export const BridgeConfigSchema = z.object({
  serverUrl: z.string().url(),
  roomId: z.string().min(1).default("main"),
  token: z.string().min(1),
  mode: BridgeModeSchema.default("acp"),
  command: z.string().min(1).default("codex-acp"),
  args: z.array(z.string()).default([]),
  cwd: z.string().min(1).optional(),
  env: z.record(z.string()).optional(),
  heartbeatIntervalMs: z.number().int().min(5000).max(120000).default(30000),
  reconnectBaseMs: z.number().int().min(500).max(30000).default(2000),
  promptTimeoutMs: z.number().int().min(5000).max(1800000).default(300000),
  autoClaimAssignedTasks: z.boolean().default(true),
  requireApprovalOnComplete: z.boolean().default(false),
});

export type BridgeConfig = z.infer<typeof BridgeConfigSchema>;

export function toWebSocketUrl(serverUrl: string, roomId: string, token: string): string {
  const url = new URL(serverUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `/api/rooms/${encodeURIComponent(roomId)}/ws`;
  url.searchParams.set("token", token);
  return url.toString();
}
