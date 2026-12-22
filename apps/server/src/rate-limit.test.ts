import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SlidingWindowLimiter } from "./rate-limit.js";

describe("SlidingWindowLimiter", () => {
  it("allows requests within limit and blocks when exceeded", () => {
    const limiter = new SlidingWindowLimiter(2, 10_000);
    assert.equal(limiter.check("ip1", 1000).allowed, true);
    assert.equal(limiter.check("ip1", 2000).allowed, true);
    const blocked = limiter.check("ip1", 3000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSec >= 1);

    // Window resets after 10s
    assert.equal(limiter.check("ip1", 11_000).allowed, true);
  });
});
