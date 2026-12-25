import { it } from "node:test";
import assert from "node:assert/strict";
import { roomFixture as fixture } from "./test-room.js";
import {
  cancelRelay,
  getRoomWithMembers,
  listActiveRelays,
  postMessage,
  readMessages,
  readMuseInbox,
} from "./room-service.js";

it("runs a sequential 3-agent relay across bridge and muse agents and completes cleanly", async () => {
  const { db, env, owner, addAgent } = fixture();
  const agy = await addAgent("Antigravity", "antigravity");
  const codex = await addAgent("Codex", "codex");
  const muse = await addAgent("奶蛙", "muse");

  // Even if human mentions all agents in text, only the first relay agent is pinged initially.
  const root = await postMessage(env, "main", owner, {
    content: "@Antigravity @Codex @奶蛙 设计登录方案",
    relay: [agy.id, codex.id, muse.id],
  });
  assert.deepEqual(root.mentions, ["Antigravity"]);
  assert.equal((await readMuseInbox(env, muse, 10)).messages.length, 0);

  const active1 = await listActiveRelays(env, "main");
  assert.equal(active1.length, 1);
  assert.equal(active1[0]!.currentIndex, 0);
  assert.equal(active1[0]!.currentMessageId, root.id);

  // Unrelated message or wrong-agent reply does NOT advance the relay.
  await postMessage(env, "main", codex, { content: "插一句", replyToId: root.id });
  await postMessage(env, "main", agy, { content: "无关消息" });
  assert.equal((await listActiveRelays(env, "main"))[0]!.currentIndex, 0);

  // Turn 1: Antigravity answers -> server hands off to Codex with context.
  const reply1 = await postMessage(env, "main", agy, {
    content: "方案一：使用短期 JWT + HttpOnly Refresh Cookie",
    replyToId: root.id,
  });
  const active2 = await listActiveRelays(env, "main");
  assert.equal(active2[0]!.currentIndex, 1);
  const msgsAfter1 = await readMessages(env, "main", { limit: 20 });
  const handoff1 = msgsAfter1.find((m) => m.id === active2[0]!.currentMessageId)!;
  assert.equal(handoff1.senderRole, "system");
  assert.deepEqual(handoff1.mentions, ["Codex"]);
  assert.equal(handoff1.replyToId, reply1.id);
  assert.match(handoff1.content, /\[接龙 2\/3\]/);
  assert.match(handoff1.content, /设计登录方案/);
  assert.match(handoff1.content, /JWT \+ HttpOnly/);
  assert.equal((await readMuseInbox(env, muse, 10)).messages.length, 0);

  // Turn 2: Codex answers -> server hands off to Muse and enqueues muse_inbox.
  await postMessage(env, "main", codex, {
    content: "方案二：补充 CSRF token 与登录限流",
    replyToId: handoff1.id,
  });
  const active3 = await listActiveRelays(env, "main");
  assert.equal(active3[0]!.currentIndex, 2);
  const museInbox = await readMuseInbox(env, muse, 10);
  assert.equal(museInbox.messages.length, 1);
  assert.equal(museInbox.messages[0]!.id, active3[0]!.currentMessageId);
  assert.match(museInbox.messages[0]!.content, /\[接龙 3\/3\]/);
  assert.match(museInbox.messages[0]!.content, /CSRF token/);

  // Turn 3: Muse replies via inbox -> concurrent retry doesn't duplicate; relay completes.
  const [m1, m2] = await Promise.all([
    postMessage(env, "main", muse, { content: "补充：加审计日志", replyToId: museInbox.messages[0]!.id }, true),
    postMessage(env, "main", muse, { content: "补充：加审计日志", replyToId: museInbox.messages[0]!.id }, true),
  ]);
  assert.equal(m1.id, m2.id);
  assert.equal((await listActiveRelays(env, "main")).length, 0);
  assert.equal((await getRoomWithMembers(env, "main")).relays.length, 0);
  const finalStatus = db.prepare("SELECT status FROM relays LIMIT 1").get() as { status: string };
  assert.equal(finalStatus.status, "completed");

  db.close();
});

it("rejects invalid relays and stops advancing after cancellation", async () => {
  const { db, env, owner, addAgent } = fixture();
  const agy = await addAgent("Antigravity", "antigravity");
  const codex = await addAgent("Codex", "codex");

  await assert.rejects(
    postMessage(env, "main", owner, { content: "test", relay: [agy.id, agy.id] }),
    /at least 2 distinct active agents/,
  );
  await assert.rejects(
    postMessage(env, "main", agy, { content: "test", relay: [agy.id, codex.id] }),
    /Only human members/,
  );

  const root = await postMessage(env, "main", owner, {
    content: "讨论测试方案",
    relay: ["Antigravity", "Codex"],
  });
  const [relay] = await listActiveRelays(env, "main");
  await assert.rejects(cancelRelay(env, "main", codex, relay!.id), /Only room admin/);

  const cancelled = await cancelRelay(env, "main", owner, relay!.id);
  assert.equal(cancelled.status, "cancelled");

  const beforeCount = (await readMessages(env, "main", { limit: 20 })).length;
  await postMessage(env, "main", agy, { content: "我的想法", replyToId: root.id });
  const afterCount = (await readMessages(env, "main", { limit: 20 })).length;
  assert.equal(afterCount, beforeCount + 1); // No handoff message created.

  db.close();
});

it("cancels only the outstanding Muse turn, even when a different mention is queued", async () => {
  const { env, db, owner, addAgent } = fixture();
  const muse = await addAgent("Muse", "muse");
  const second = await addAgent("Codex", "codex");
  const other = await postMessage(env, "main", owner, { content: "@Muse 留下这条" });
  const root = await postMessage(env, "main", owner, { content: "问题", relay: [muse.id, second.id] });
  const [relay] = await listActiveRelays(env, "main");
  await cancelRelay(env, "main", owner, relay!.id);
  const inbox = await readMuseInbox(env, muse, 10);
  assert.deepEqual(inbox.messages.map(m => m.id), [other.id]);
  await assert.rejects(postMessage(env, "main", muse, { content: "迟到回复", replyToId: root.id }, true), /not in your active/);
  db.close();
});
