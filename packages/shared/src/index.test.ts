import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  canTransitionTask,
  extractMentions,
  PostMessageInputSchema,
} from "./index.js";

describe("extractMentions", () => {
  it("extracts ASCII and CJK mentions without duplicates", () => {
    const mentions = extractMentions(
      "@奶蛋 请看一下这个 PR，顺便让 @codex-1 和 @奶蛋 同步一下",
    );
    assert.deepEqual(mentions, ["奶蛋", "codex-1"]);
  });

  it("ignores email addresses", () => {
    const mentions = extractMentions("联系 67naiwa67@muse.ai 或 @muse_bot");
    assert.deepEqual(mentions, ["muse_bot"]);
  });
});

describe("PostMessageInputSchema", () => {
  it("trims and validates valid message input", () => {
    const parsed = PostMessageInputSchema.parse({
      content: "  hello @奶蛋  ",
      senderName: "owner",
    });
    assert.equal(parsed.content, "hello @奶蛋");
    assert.equal(parsed.senderName, "owner");
  });

  it("rejects empty content", () => {
    assert.throws(() => PostMessageInputSchema.parse({ content: "   " }));
  });
});

describe("canTransitionTask", () => {
  it("allows valid task state transitions", () => {
    assert.equal(canTransitionTask("open", "in_progress"), true);
    assert.equal(canTransitionTask("in_progress", "pending_approval"), true);
    assert.equal(canTransitionTask("pending_approval", "done"), true);
  });

  it("rejects invalid transitions like open -> done", () => {
    assert.equal(canTransitionTask("open", "done"), false);
  });
});
