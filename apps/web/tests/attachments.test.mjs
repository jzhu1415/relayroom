import assert from "node:assert/strict";
import { it } from "node:test";
import { apiJson, fetchAttachment, mergeMessages, messageBody } from "../src/lib/api.ts";

it("preserves JSON for text and lets fetch set multipart boundaries for files", async t => {
  const payload = { content: "", replyToId: "origin", relay: ["one", "two"] };
  const image = new File(["abc"], "图.png");
  const text = new File(["文本"], "测试.txt");
  assert.equal(messageBody(payload, []), payload);
  const body = messageBody(payload, [image, text]);
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const request = new Request(url, init);
    assert.match(request.headers.get("content-type"), /^multipart\/form-data; boundary=/);
    const data = await request.formData();
    assert.deepEqual(JSON.parse(data.get("payload")), payload);
    assert.deepEqual(data.getAll("files").map(f => f.name), [image.name, text.name]);
    assert.equal(await data.getAll("files")[1].text(), "文本");
    return Response.json({ ok: true });
  });
  assert.deepEqual(await apiJson("https://example.test/chat", "test", { method: "POST", body }), { ok: true });
});

it("uses a bearer header, refuses redirects and rejects partial downloads", async t => {
  const file = { name: "a.png", mimeType: "image/png", size: 3, id: "f1" };
  const message = { roomId: "main", id: "id/1" };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/rooms/main/messages/id%2F1/files/f1");
    assert.equal(init.headers.Authorization, "Bearer test");
    assert.equal(init.redirect, "error");
    return new Response("abc", { headers: { "Content-Type": "image/png" } });
  });
  assert.equal((await fetchAttachment(message, file, "test")).size, 3);
  await assert.rejects(fetchAttachment(message, { ...file, size: 4 }, "test"));
});

it("merges late history and WebSocket echoes without invalidating existing previews", () => {
  const prev = [{ id: "m2", seq: 2 }];
  assert.equal(mergeMessages(prev, [{ ...prev[0] }]), prev);
  const m1 = { id: "m1", seq: 1 };
  const merged = mergeMessages(prev, [m1, m1, { ...prev[0] }]);
  assert.deepEqual(merged, [m1, prev[0]]);
  assert.equal(merged[1], prev[0]);
});
