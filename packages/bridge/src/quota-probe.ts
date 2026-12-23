import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ProbedQuota {
  platform: "antigravity" | "codex";
  window: "5h" | "weekly";
  usedPct: number;
  remainingPct: number;
  resetAt: string | null;
}

interface AgyUsageBucket {
  id?: string;
  name?: string;
  window?: string;
  remaining_fraction?: number;
  reset_time?: string;
}

interface AgyUsageOutput {
  status?: string;
  command?: {
    data?: {
      groups?: Array<{
        name?: string;
        buckets?: AgyUsageBucket[];
      }>;
    };
  };
}

export function parseAgyUsageJson(raw: string): ProbedQuota[] {
  let parsed: AgyUsageOutput;
  try {
    parsed = JSON.parse(raw) as AgyUsageOutput;
  } catch {
    return [];
  }
  const groups = parsed.command?.data?.groups;
  if (!Array.isArray(groups)) return [];

  const byWindow = new Map<"5h" | "weekly", ProbedQuota>();

  for (const group of groups) {
    for (const bucket of group.buckets ?? []) {
      if (typeof bucket.remaining_fraction !== "number") continue;
      const win: "5h" | "weekly" | null =
        bucket.window === "5h"
          ? "5h"
          : bucket.window === "weekly"
            ? "weekly"
            : null;
      if (!win) continue;

      const remainingPct = Math.max(
        0,
        Math.min(100, Math.round(bucket.remaining_fraction * 100)),
      );
      const resetAt = typeof bucket.reset_time === "string" ? bucket.reset_time : null;

      const existing = byWindow.get(win);
      if (!existing || remainingPct < existing.remainingPct) {
        byWindow.set(win, {
          platform: "antigravity",
          window: win,
          remainingPct,
          usedPct: Math.max(0, Math.min(100, 100 - remainingPct)),
          resetAt,
        });
      }
    }
  }

  return Array.from(byWindow.values());
}

export async function probeAntigravityQuota(
  commandPath = "agy",
  env?: Record<string, string>,
): Promise<ProbedQuota[]> {
  const bin = commandPath.toLowerCase().includes("agy") ? commandPath : "agy";
  try {
    const { stdout } = await execFileAsync(bin, ["usage", "--json"], {
      timeout: 12000,
      env: env ? { ...process.env, ...env } : process.env,
    });
    return parseAgyUsageJson(stdout);
  } catch {
    return [];
  }
}

interface CodexRateLimitWindow {
  used_percent?: number;
  window_minutes?: number;
  resets_at?: number;
}

interface CodexTokenCountEvent {
  type?: string;
  payload?: {
    type?: string;
    rate_limits?: {
      primary?: CodexRateLimitWindow | null;
      secondary?: CodexRateLimitWindow | null;
    } | null;
  };
}

export function parseCodexSessionJsonl(
  raw: string,
  nowMs = Date.now(),
): ProbedQuota[] {
  const lines = raw.trim().split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]?.trim();
    if (!line || !line.includes("rate_limits")) continue;
    let parsed: CodexTokenCountEvent;
    try {
      parsed = JSON.parse(line) as CodexTokenCountEvent;
    } catch {
      continue;
    }
    const limits = parsed.payload?.rate_limits;
    if (!limits) continue;

    const results: ProbedQuota[] = [];
    const entries: Array<["5h" | "weekly", CodexRateLimitWindow | null | undefined]> = [
      ["5h", limits.primary],
      ["weekly", limits.secondary],
    ];

    for (const [win, data] of entries) {
      if (!data || typeof data.used_percent !== "number") continue;
      const resetMs =
        typeof data.resets_at === "number" ? data.resets_at * 1000 : null;
      const expired = resetMs !== null && resetMs <= nowMs;
      const used = expired ? 0 : Math.max(0, Math.min(100, data.used_percent));
      const remainingPct = Math.round(100 - used);
      results.push({
        platform: "codex",
        window: win,
        remainingPct,
        usedPct: Math.max(0, Math.min(100, 100 - remainingPct)),
        resetAt: !expired && resetMs !== null ? new Date(resetMs).toISOString() : null,
      });
    }

    if (results.length > 0) return results;
  }
  return [];
}

async function findLatestCodexSessionFile(
  sessionsRoot = join(homedir(), ".codex", "sessions"),
): Promise<string | null> {
  const candidates: Array<{ path: string; mtimeMs: number }> = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > 4) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    if (depth < 3) {
      for (const entry of entries) {
        if (entry.isDirectory()) {
          await walk(join(dir, entry.name), depth + 1);
          if (candidates.length > 0) return;
        }
      }
      return;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        const fullPath = join(dir, entry.name);
        try {
          const st = await stat(fullPath);
          candidates.push({ path: fullPath, mtimeMs: st.mtimeMs });
        } catch {
          // Ignore unreadable file
        }
      }
    }
  }

  await walk(sessionsRoot, 0);
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0]!.path;
}

export async function probeCodexQuota(
  sessionsRoot = join(homedir(), ".codex", "sessions"),
): Promise<ProbedQuota[]> {
  const latestFile = await findLatestCodexSessionFile(sessionsRoot);
  if (!latestFile) return [];
  try {
    const content = await readFile(latestFile, "utf8");
    return parseCodexSessionJsonl(content);
  } catch {
    return [];
  }
}

export async function probeLocalQuota(
  platform: string,
  commandPath: string,
  env?: Record<string, string>,
): Promise<ProbedQuota[]> {
  if (platform === "antigravity") {
    return probeAntigravityQuota(commandPath, env);
  }
  if (platform === "codex") {
    return probeCodexQuota();
  }
  return [];
}
