import assert from "node:assert/strict";
import test from "node:test";
import { parseAgyUsageJson, parseCodexSessionJsonl } from "./quota-probe.js";

test("parseAgyUsageJson extracts both 5h and weekly buckets", () => {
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
  assert.deepEqual(parsed, [
    {
      platform: "antigravity",
      window: "weekly",
      remainingPct: 73,
      usedPct: 27,
      resetAt: "2026-12-29T21:59:27Z",
    },
    {
      platform: "antigravity",
      window: "5h",
      remainingPct: 97,
      usedPct: 3,
      resetAt: "2026-12-23T21:02:02Z",
    },
  ]);
});

test("parseCodexSessionJsonl extracts both 5h and weekly limits and handles resets", () => {
  const line = JSON.stringify({
    type: "event_msg",
    payload: {
      type: "token_count",
      rate_limits: {
        primary: { used_percent: 39, resets_at: 2000 },
        secondary: { used_percent: 52, resets_at: 3000 },
      },
    },
  });

  const active = parseCodexSessionJsonl(line, 1000 * 1000);
  assert.deepEqual(active, [
    {
      platform: "codex",
      window: "5h",
      remainingPct: 61,
      usedPct: 39,
      resetAt: new Date(2000 * 1000).toISOString(),
    },
    {
      platform: "codex",
      window: "weekly",
      remainingPct: 48,
      usedPct: 52,
      resetAt: new Date(3000 * 1000).toISOString(),
    },
  ]);

  const partialReset = parseCodexSessionJsonl(line, 2500 * 1000);
  assert.equal(partialReset[0]?.window, "5h");
  assert.equal(partialReset[0]?.remainingPct, 100);
  assert.equal(partialReset[0]?.resetAt, null);
  assert.equal(partialReset[1]?.window, "weekly");
  assert.equal(partialReset[1]?.remainingPct, 48);
});
