import assert from "node:assert/strict";
import test from "node:test";
import { parseAgyUsageJson, parseCodexSessionJsonl } from "./quota-probe.js";

test("parseAgyUsageJson picks the bottleneck bucket and reset time", () => {
  const sample = JSON.stringify({
    status: "SUCCESS",
    command: {
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              {
                id: "gemini-weekly",
                window: "weekly",
                remaining_fraction: 0.7295,
                reset_time: "2026-12-29T21:59:27Z",
              },
              {
                id: "gemini-5h",
                window: "5h",
                remaining_fraction: 0.9728,
                reset_time: "2026-12-23T21:02:02Z",
              },
            ],
          },
        ],
      },
    },
  });

  const parsed = parseAgyUsageJson(sample);
  assert.deepEqual(parsed, {
    platform: "antigravity",
    remainingPct: 73,
    usedPct: 27,
    resetAt: "2026-12-29T21:59:27Z",
  });
});

test("parseCodexSessionJsonl reads latest token_count rate_limits and handles expired reset", () => {
  const line1 = JSON.stringify({
    type: "event_msg",
    payload: {
      type: "token_count",
      rate_limits: {
        primary: { used_percent: 10, resets_at: 2000 },
        secondary: { used_percent: 52, resets_at: 3000 },
      },
    },
  });
  const line2 = JSON.stringify({
    type: "event_msg",
    payload: {
      type: "token_count",
      rate_limits: {
        primary: { used_percent: 39, resets_at: 2000 },
        secondary: { used_percent: 52, resets_at: 3000 },
      },
    },
  });

  // Before both resets
  const active = parseCodexSessionJsonl(`${line1}\n${line2}`, 1000 * 1000);
  assert.equal(active?.platform, "codex");
  assert.equal(active?.remainingPct, 48);
  assert.equal(active?.usedPct, 52);
  assert.equal(active?.resetAt, new Date(3000 * 1000).toISOString());

  // After primary reset (2000s), secondary still active (3000s)
  const partialReset = parseCodexSessionJsonl(`${line1}\n${line2}`, 2500 * 1000);
  assert.equal(partialReset?.remainingPct, 48);

  // After both resets
  const allReset = parseCodexSessionJsonl(`${line1}\n${line2}`, 3500 * 1000);
  assert.equal(allReset?.remainingPct, 100);
  assert.equal(allReset?.usedPct, 0);
  assert.equal(allReset?.resetAt, null);
});
