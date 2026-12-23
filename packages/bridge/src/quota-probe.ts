import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ProbedQuota {
  platform: "antigravity" | "codex";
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

export function parseAgyUsageJson(raw: string): ProbedQuota | null {
  let parsed: AgyUsageOutput;
  try {
    parsed = JSON.parse(raw) as AgyUsageOutput;
  } catch {
    return null;
  }
  const groups = parsed.command?.data?.groups;
  if (!Array.isArray(groups)) return null;

  let minRemaining = Infinity;
  let limitingResetAt: string | null = null;

  for (const group of groups) {
    for (const bucket of group.buckets ?? []) {
      if (typeof bucket.remaining_fraction !== "number") continue;
      const pct = Math.max(0, Math.min(100, Math.round(bucket.remaining_fraction * 100)));
      if (pct < minRemaining) {
        minRemaining = pct;
        limitingResetAt = typeof bucket.reset_time === "string" ? bucket.reset_time : null;
      }
    }
  }

  if (!Number.isFinite(minRemaining)) return null;
  return {
    platform: "antigravity",
    remainingPct: minRemaining,
    usedPct: Math.max(0, Math.min(100, 100 - minRemaining)),
    resetAt: limitingResetAt,
  };
}

export async function probeAntigravityQuota(
  commandPath = "agy",
  env?: Record<string, string>,
): Promise<ProbedQuota | null> {
  const bin = commandPath.toLowerCase().includes("agy") ? commandPath : "agy";
  try {
    const { stdout } = await execFileAsync(bin, ["usage", "--json"], {
      timeout: 12000,
      env: env ? { ...process.env, ...env } : process.env,
    });
    return parseAgyUsageJson(stdout);
  } catch {
    return null;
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
): ProbedQuota | null {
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

    const windows = [limits.primary, limits.secondary].filter(
      (w): w is CodexRateLimitWindow => Boolean(w && typeof w.used_percent === "number"),
    );
    if (windows.length === 0) continue;

    let minRemaining = Infinity;
    let limitingResetAt: string | null = null;

    for (const win of windows) {
      const resetMs =
        typeof win.resets_at === "number" ? win.resets_at * 1000 : null;
      const expired = resetMs !== null && resetMs <= nowMs;
      const used = expired ? 0 : Math.max(0, Math.min(100, win.used_percent!));
      const remaining = Math.round(100 - used);
      if (remaining < minRemaining) {
        minRemaining = remaining;
        limitingResetAt =
          !expired && resetMs !== null ? new Date(resetMs).toISOString() : null;
      }
    }

    if (!Number.isFinite(minRemaining)) return null;
    return {
      platform: "codex",
      remainingPct: minRemaining,
      usedPct: Math.max(0, Math.min(100, 100 - minRemaining)),
      resetAt: limitingResetAt,
    };
  }
  return null;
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
    // Sort descending so newest year/month/day dirs are checked first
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
): Promise<ProbedQuota | null> {
  const latestFile = await findLatestCodexSessionFile(sessionsRoot);
  if (!latestFile) return null;
  try {
    const content = await readFile(latestFile, "utf8");
    return parseCodexSessionJsonl(content);
  } catch {
    return null;
  }
}

export async function probeLocalQuota(
  platform: string,
  commandPath: string,
  env?: Record<string, string>,
): Promise<ProbedQuota | null> {
  if (platform === "antigravity") {
    return probeAntigravityQuota(commandPath, env);
  }
  if (platform === "codex") {
    return probeCodexQuota();
  }
  return null;
}
