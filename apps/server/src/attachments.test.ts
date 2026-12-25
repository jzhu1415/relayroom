import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseMcpMessage, readMcpFile } from "./mcp-files.js";
import { roomFixture } from "./test-room.js";
import { postMessage, readMessages, readMuseInbox } from "./services/messages.js";
import { downloadAttachment, multipartMessage } from "./services/attachments.js";
import type { Env } from "./types.js";

function memoryFiles(env: Env) {
  const objects = new Map<string, Blob>();
  env.ATTACHMENTS = {
    idFromName: (id: string) => id,
    get: (id: string) => ({
      async fetch(url: string, init?: RequestInit) {
        if (init?.method === "PUT") {
          objects.set(id, await new Request(url, init).blob());
          return new Response(null, { status: 201 });
        }
        return new Response(objects.get(id));
      },
    }),
  } as unknown as Env["ATTACHMENTS"];
  return objects;
}

it("sends a PNG through multipart, history and a relay without duplicating file bytes", async t => {
  const { env, db, owner, addAgent } = roomFixture();
  t.after(() => db.close());
  const blobs = memoryFiles(env);
  const first = await addAgent("Codex", "codex");
  const second = await addAgent("Muse", "muse");
  const png = readFileSync(new URL("../../web/public/avatars/codex.png", import.meta.url));
  const body = new FormData();
  body.set("payload", JSON.stringify({ relay: [first.id, second.id] }));
  body.append("files", new File([new Uint8Array(png)], "例图.png"));
  const input = await multipartMessage(new Request("https://local/messages", { method: "POST", body }));
  const root = await postMessage(env, "main", owner, input);
  assert.equal(root.content, "");
  assert.equal(root.attachments![0]!.mimeType, "image/png");
  assert.deepEqual((await readMessages(env, "main"))[0]?.attachments, root.attachments);
  const reply = await postMessage(env, "main", first, { content: "收到", replyToId: root.id });
  const [handoff] = (await readMuseInbox(env, second, 5)).messages;
  assert.deepEqual(handoff!.attachments, root.attachments);
  assert.equal(blobs.size, 1);
  const id = root.attachments![0]!.id;
  const download = await downloadAttachment(env, "main", handoff!.id, id);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), png);
  await assert.rejects(downloadAttachment(env, "other", root.id, id), { status: 404 });
  await assert.rejects(downloadAttachment(env, "main", reply.id, id), { status: 404 });
});

it("validates the batch before storing any part and rejects missing files and broken JSON", async t => {
  const { env, db, owner } = roomFixture();
  t.after(() => db.close());
  const blobs = memoryFiles(env);
  const a = new File(["ok"], "test.txt");
  const b = new File(["<html>"], "sample.png", { type: "image/png" });
  await assert.rejects(postMessage(env, "main", owner, { content: "Hello", files: [a, b] }), { status: 415 });
  assert.equal(blobs.size, 0);
  assert.equal((await readMessages(env, "main")).length, 0);
  const body = new FormData();
  const read = () => multipartMessage(new Request("https://local/messages", { method: "POST", body }));
  await assert.rejects(read(), { status: 400 });
  body.set("files", a);
  body.set("payload", "{");
  await assert.rejects(read(), { status: 400 });
});

it("keeps one MCP attachment on reply retries and only returns the original file", async t => {
  const { env, db, owner, addAgent } = roomFixture();
  t.after(() => db.close());
  const blobs = memoryFiles(env);
  const agent = await addAgent("Muse", "muse");
  const q = await postMessage(env, "main", owner, { content: "@Muse 请返回笔记" });
  const args = { replyToId: q.id, content: "", files: [{ name: "笔记.md", data: Buffer.from("原件").toString("base64") }] };
  const saved = await postMessage(env, "main", agent, parseMcpMessage(args, true), true);
  const retry = await postMessage(env, "main", agent, parseMcpMessage(args, true), true);
  assert.equal(saved.id, retry.id);
  assert.equal(blobs.size, 1);
  const result = await readMcpFile(env, "main", { messageId: saved.id, fileId: saved.attachments![0]!.id });
  assert.deepEqual(result, { type: "text", text: "原件" });
  assert.throws(() => parseMcpMessage({ ...args, files: [{ name: "a.md", data: "%%%" }] }, true));
  assert.throws(() => parseMcpMessage({ content: "" }, false));
});
