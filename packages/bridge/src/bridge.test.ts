import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toWebSocketUrl } from "./config.js";
import { buildMessagePrompt, shouldHandleMessage, type BridgeActor } from "./bridge.js";
import { AcpClient } from "./acp-client.js";
import type { Message } from "@relayroom/shared";

describe("toWebSocketUrl", () => {
  it("converts https to wss and attaches token", () => {
    const wsUrl = toWebSocketUrl(
      "https://relayroom-server.jzhu1415.workers.dev",
      "main",
      "rr_abc",
    );
    assert.equal(
      wsUrl,
      "wss://relayroom-server.jzhu1415.workers.dev/api/rooms/main/ws?token=rr_abc",
    );
  });
});

describe("shouldHandleMessage", () => {
  const self: BridgeActor = {
    id: "agent-1",
    roomId: "main",
    name: "Antigravity",
    role: "agent",
    platform: "antigravity",
  };

  const baseMsg: Message = {
    id: "m1",
    roomId: "main",
    seq: 1,
    senderId: "owner",
    senderName: "Owner",
    senderRole: "human",
    content: "@antigravity 请检查构建",
    mentions: ["antigravity"],
    taskId: null,
    replyToId: null,
    createdAt: new Date().toISOString(),
  };

  it("matches @mention case-insensitively and ignores self messages", () => {
    assert.equal(shouldHandleMessage(baseMsg, self), true);
    assert.equal(
      shouldHandleMessage({ ...baseMsg, senderId: "agent-1" }, self),
      false,
    );
    assert.equal(
      shouldHandleMessage({ ...baseMsg, mentions: ["奶蛙"] }, self),
      false,
    );
  });

  it("wraps prompt with security boundary", () => {
    const prompt = buildMessagePrompt(baseMsg, self);
    assert.match(prompt, /安全边界/);
    assert.match(prompt, /@antigravity 请检查构建/);
  });
});

describe("AcpClient", () => {
  it("completes initialize -> session/new -> session/prompt against a mock ACP stdio process", async () => {
    const mockScript = `
      const rl = require("node:readline").createInterface({ input: process.stdin });
      rl.on("line", (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } }));
        } else if (msg.method === "session/new") {
          console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess-1" } }));
        } else if (msg.method === "session/prompt") {
          console.log(JSON.stringify({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId: "sess-1",
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "ACP mock reply OK" }
              }
            }
          }));
          console.log(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } }));
        }
      });
    `;

    const client = new AcpClient({
      command: process.execPath,
      args: ["-e", mockScript],
      cwd: process.cwd(),
      timeoutMs: 5000,
    });

    try {
      const reply = await client.prompt("hello acp");
      assert.equal(reply, "ACP mock reply OK");
    } finally {
      client.close();
    }
  });
});

describe("ACP attachment capability", () => {
  for (const image of [true, false]) {
    it(`only downloads image data when the agent advertises image support (${image})`, async () => {
      const script = `
        require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
          const { method, id, params } = JSON.parse(line);
          const result = method === "initialize"
            ? { agentCapabilities: { promptCapabilities: { image: ${image} } } }
            : method === "session/new" ? { sessionId: "s" }
            : { stopReason: params.prompt[1]?.data ?? "text-only" };
          console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
        });
      `;
      const client = new AcpClient({ command: process.execPath, args: ["-e", script], cwd: process.cwd(), timeoutMs: 3000 });
      let downloaded = false;
      try {
        const reply = await client.prompt("check", async () => {
          downloaded = true;
          return [{ type: "image", mimeType: "image/png", data: "YWJj" }];
        });
        assert.equal(downloaded, image);
        assert.ok(reply.includes(image ? "YWJj" : "text-only"));
      } finally {
        client.close();
      }
    });
  }
  it("rejects missing executables without leaving a stale session", async () => {
    const client = new AcpClient({ command: "./missing-acp-test", args: [], cwd: process.cwd(), timeoutMs: 3000 });
    await assert.rejects(client.prompt("one"), /ENOENT/);
    await assert.rejects(client.prompt("two"), /ENOENT/);
    client.close();
  });
});
