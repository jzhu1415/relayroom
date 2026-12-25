// Run against a disposable local Wrangler database only (see README).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { once } from "node:events";

const base = "http://127.0.0.1:18946";
const room = "/api/rooms/main";
const admin = "local-test-only";
async function request(path, { body, token = admin, status = 200 } = {}) {
  const headers = token ? { Authorization: "Bearer " + token } : {};
  if (body && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  const response = await fetch(base + path, { headers, method: body ? "POST" : "GET", body, redirect: "error" });
  if (response.status !== status) assert.fail(`${path} expected ${status}, got ${response.status}: ${(await response.text()).slice(0, 180)}`);
  return response;
}
function form(files, content = "") {
  const body = new FormData();
  body.set("payload", JSON.stringify({ content }));
  for (const file of files) body.append("files", file);
  return body;
}

test("private multipart messages, WebSocket, MCP, downloads and revocation", { timeout: 30000 }, async t => {
  const agentName = "Muse" + Date.now();
  const { member, token } = await (await request(room + "/members", {
    body: { name: agentName, role: "agent", platform: "muse" }, status: 201,
  })).json();
  const rpc = async (name, args = {}) => (await (await request("/mcp", {
    token, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  })).json()).result;
  const ws = new WebSocket(base.replace("http:", "ws:") + room + "/ws?token=" + encodeURIComponent(token));
  t.after(() => ws.close());
  const events = [];
  ws.addEventListener("message", e => events.push(JSON.parse(e.data)));
  await once(ws, "open");
  const bytes = await readFile(new URL("../../web/public/avatars/codex.png", import.meta.url));
  const image = new File([bytes], "样图.PNG", { type: "application/octet-stream" });
  const text = new File(["好消息"], "说明.txt");
  const { message } = await (await request(room + "/messages", {
    body: form([image, text], "@" + agentName), status: 201,
  })).json();
  const [png, txt] = message.attachments;
  assert.equal(png.name, image.name);
  assert.equal(png.mimeType, "image/png");
  assert.equal(png.size, bytes.length);
  const path = (m, id) => room + "/messages/" + m.id + "/files/" + id;
  const url = path(message, png.id);
  const response = await request(url, { token });
  assert.match(response.headers.get("content-disposition"), /attachment; filename\*=UTF-8''%/);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  assert.equal(await (await request(path(message, txt.id), { token })).text(), "好消息");
  await request(url, { token: "", status: 401 });
  await request(url + "?token=" + encodeURIComponent(token), { token: "", status: 401 });
  await request(url.replace("/main/", "/other/"), { token, status: 403 });
  await request(path(message, crypto.randomUUID()), { token, status: 404 });
  const history = await (await request(room + "/messages", { token })).json();
  assert.deepEqual(history.messages.at(-1), message);
  assert.deepEqual(events.find(e => e.type === "message.created")?.message, message);
  const inbox = JSON.parse((await rpc("room_inbox")).content[0].text);
  assert.deepEqual(inbox.messages.at(-1), message);
  const block = (await rpc("room_file", { messageId: message.id, fileId: png.id })).content[0];
  assert.equal(block.type, "image");
  assert.deepEqual(Buffer.from(block.data, "base64"), bytes);
  assert.equal((await rpc("room_file", { messageId: message.id, fileId: txt.id })).content[0].text, "好消息");

  const reply = { replyToId: message.id, content: "", files: [{ name: "回复.png", data: block.data }] };
  const saved = JSON.parse((await rpc("room_reply", reply)).content[0].text).message;
  const again = JSON.parse((await rpc("room_reply", reply)).content[0].text).message;
  assert.deepEqual(again, saved);
  const attachment = await request(path(saved, saved.attachments[0].id));
  assert.deepEqual(Buffer.from(await attachment.arrayBuffer()), bytes);
  const malformed = await rpc("room_post", { content: "", files: [{ name: "test.png", data: "%%%" }] });
  assert.equal(malformed.isError, true);

  const limit = 10 * 1024 * 1024;
  const data = Buffer.alloc(limit);
  for (let i = 0; i < limit; i += 4096) data.writeUInt32LE(i, i);
  const large = new File([data], "分块.zip");
  const { message: only } = await (await request(room + "/messages", { body: form([large]), status: 201 })).json();
  assert.equal(only.content, "");
  const result = await request(path(only, only.attachments[0].id), { token });
  assert.equal(Buffer.from(await result.arrayBuffer()).equals(data), true, "all chunks match");
  await request(path(only, png.id), { token, status: 404 });
  await request(room + "/messages", { body: form([large, text]), status: 413 });
  await request(room + "/messages", { body: form([new File(["fake"], "bad.png")]), status: 415 });
  await request(room + "/messages", { body: form([new File(["x"], "bad.html")]), status: 400 });
  await request(room + "/messages", { body: form(Array(6).fill(text)), status: 400 });
  await request(room + "/messages", { body: { content: "", attachments: [png] }, status: 400 });
  assert.equal((await (await request(room + "/messages?limit=1")).json()).messages[0].id, only.id);
  const closed = once(ws, "close");
  await request(room + "/members/" + member.id + "/revoke", { body: {} });
  assert.equal((await closed)[0].code, 4003);
  await request(url, { token, status: 401 });
});
