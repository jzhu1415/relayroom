import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CompleteTaskInputSchema,
  validateFiles,
  MessageSchema,
  MAX_FILE_BYTES,
  buildKbSummary,
  canTransitionTask,
  extractMentions,
  MarkReadInputSchema,
  PostMessageInputSchema,
  SearchKbInputSchema,
  SetMemberAvatarInputSchema,
  splitMessageMentions,
  WriteKbDocumentInputSchema,
  WsServerEventSchema,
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

  it("ignores code blocks, inline code, URLs, scoped packages, domains, and @@", () => {
    const text = [
      "@Owner 看一下这段：",
      "```ts",
      "@Component()",
      "class Demo {}",
      "```",
      "行内 `@Antigravity` 和 ``@奶蛙`` 不算",
      "包名 @relayroom/shared 和 @types/react 不算",
      "链接 https://example.com/@Owner/status/1 不算",
      "域名 @example.com 和 @@Owner 不算",
      "带‘@’也不算，只有（@Antigravity）、@奶蛋：和 **@codex**。还有 @Owner.",
    ].join("\n");

    assert.deepEqual(extractMentions(text), [
      "Owner",
      "Antigravity",
      "奶蛋",
      "codex",
    ]);
  });

  it("handles unclosed inline backticks without swallowing following mentions", () => {
    assert.deepEqual(extractMentions("漏了个反引号 `foo，请 @Owner 看下"), [
      "Owner",
    ]);
  });
});

describe("splitMessageMentions", () => {
  it("only highlights known room members case-insensitively", () => {
    const known = new Set(["Owner", "Antigravity", "奶蛋"]);
    const segments = splitMessageMentions(
      "Java 的 @Override 不标，@antigravity 和 @奶蛋 标出，user@owner.com 与 `@Owner` 不标",
      known,
    );
    assert.deepEqual(
      segments.filter((s) => s.isMention).map((s) => s.text),
      ["@antigravity", "@奶蛋"],
    );
    assert.equal(
      segments.map((s) => s.text).join(""),
      "Java 的 @Override 不标，@antigravity 和 @奶蛋 标出，user@owner.com 与 `@Owner` 不标",
    );
  });

  it("does not treat text right after inline code as start of string", () => {
    const segments = splitMessageMentions("`foo`@Owner", new Set(["Owner"]));
    assert.deepEqual(
      segments.filter((s) => s.isMention),
      [],
    );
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

describe("read receipts schema", () => {
  it("validates MarkReadInputSchema and read.updated WS event", () => {
    assert.deepEqual(MarkReadInputSchema.parse({ lastReadSeq: 26 }), {
      lastReadSeq: 26,
    });
    assert.throws(() => MarkReadInputSchema.parse({ lastReadSeq: -1 }));

    const event = WsServerEventSchema.parse({
      type: "read.updated",
      receipt: {
        roomId: "main",
        memberId: "agent-1",
        memberName: "Antigravity",
        lastReadSeq: 26,
        updatedAt: "2026-12-22T18:52:00.000Z",
      },
    });
    assert.equal(event.type, "read.updated");
  });

  it("validates knowledge base input and builds summaries", () => {
    const docInput = WriteKbDocumentInputSchema.parse({
      title: "  RelayRoom 架构说明  ",
      content: "  使用 Cloudflare Workers + D1 + Durable Objects  ",
      tags: ["架构", "D1"],
    });
    assert.equal(docInput.title, "RelayRoom 架构说明");
    assert.deepEqual(docInput.tags, ["架构", "D1"]);
    assert.throws(() => WriteKbDocumentInputSchema.parse({ title: "", content: "x" }));

    const search = SearchKbInputSchema.parse({ query: "知识库" });
    assert.equal(search.limit, 20);

    assert.equal(buildKbSummary("  第一行\n\n第二行  ", 20), "第一行 第二行");
    assert.equal(buildKbSummary("abcdefghij", 5), "abcd…");
  });

  it("supports @所有人 broadcast mentions and avatar validation", () => {
    const known = new Set(["owner", "奶蛙"]);
    const parts = splitMessageMentions("@所有人 @奶蛙 @unknown 请查看", known);
    const highlighted = parts.filter((p) => p.isMention).map((p) => p.name);
    assert.deepEqual(highlighted, ["所有人", "奶蛙"]);

    assert.equal(
      SetMemberAvatarInputSchema.parse({ avatarUrl: "/avatars/antigravity.png" }).avatarUrl,
      "/avatars/antigravity.png",
    );
    assert.equal(SetMemberAvatarInputSchema.parse({ avatarUrl: null }).avatarUrl, null);
    assert.throws(() => SetMemberAvatarInputSchema.parse({ avatarUrl: "javascript:alert(1)" }));
  });
});

describe("message attachments", () => {
  it("accepts common extensions case-insensitively and enforces aggregate limits", () => {
    for (const ext of ["PNG", "jPeG", "gif", "webp", "pdf", "docx", "pptx", "xlsx", "txt", "zip", "mp3", "mp4"]) {
      assert.equal(validateFiles([{ name: "文件." + ext, size: 1 }]), null);
    }
    const item = { name: "笔记.md", size: MAX_FILE_BYTES };
    assert.equal(validateFiles([item]), null);
    assert.ok(validateFiles([item, { ...item, size: 1 }]));
    assert.ok(validateFiles(Array(6).fill({ ...item, size: 1 })));
    assert.ok(validateFiles([{ ...item, size: 0 }]));
    for (const name of ["x.html", "x.svg", "a.png.exe", "../x.jpg", "bad\u202ecode.pdf", "no-ext"]) {
      assert.ok(validateFiles([{ name, size: 10 }]));
    }
  });

  it("allows file-only messages on the wire while preventing forged JSON attachments", () => {
    const file = { id: crypto.randomUUID(), name: "照片.png", size: 10, mimeType: "image/png" };
    const message = {
      id: "m1", roomId: "main", senderId: "owner", senderName: "owner", senderRole: "human",
      seq: 1, content: "", mentions: [], taskId: null, replyToId: null, createdAt: new Date().toISOString(),
    };
    assert.equal(MessageSchema.safeParse(message).success, false);
    assert.ok(MessageSchema.safeParse({ ...message, attachments: [file] }).success);
    assert.equal(PostMessageInputSchema.safeParse({ content: "", attachments: [file] }).success, false);
    assert.deepEqual(PostMessageInputSchema.parse({ content: "Hello", attachments: [file] }), { content: "Hello" });
  });
});

it("allows only web URLs for task artifacts", () => {
  for (const artifactUrl of ["data:text/html,foo", "javascript:alert(1)", "file:///etc/hosts", "invalid"]) {
    assert.equal(CompleteTaskInputSchema.safeParse({ artifactUrl, resultSummary: "ok" }).success, false);
  }
  assert.ok(CompleteTaskInputSchema.safeParse({ artifactUrl: "https://example.com/", resultSummary: "ok" }).success);
});
