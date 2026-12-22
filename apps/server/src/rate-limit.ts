import type { MiddlewareHandler } from "hono";
import type { AppVariables, Env } from "./types.js";

interface WindowBucket {
  count: number;
  resetAt: number;
}

export class SlidingWindowLimiter {
  private readonly buckets = new Map<string, WindowBucket>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
  ) {}

  check(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const existing = this.buckets.get(key);
    if (!existing || now >= existing.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      if (this.buckets.size > 1000) {
        for (const [k, v] of this.buckets) {
          if (now >= v.resetAt) {
            this.buckets.delete(k);
          }
        }
      }
      return { allowed: true, retryAfterSec: 0 };
    }

    if (existing.count >= this.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      return { allowed: false, retryAfterSec };
    }

    existing.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }
}

const defaultLimiter = new SlidingWindowLimiter(120, 60_000);

export const rateLimitMiddleware: MiddlewareHandler<{
  Bindings: Env;
  Variables: AppVariables;
}> = async (c, next) => {
  const ip =
    c.req.header("CF-Connecting-IP") ??
    c.req.header("X-Forwarded-For")?.split(",")[0]?.trim() ??
    "local";
  const result = defaultLimiter.check(ip);
  if (!result.allowed) {
    c.header("Retry-After", String(result.retryAfterSec));
    return c.json(
      {
        error: "rate_limited",
        message: "Too many requests, please retry later",
      },
      429,
    );
  }
  await next();
};
