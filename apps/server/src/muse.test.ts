import { it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { createMcpRouter } from "./mcp.js";
import { createMemberWithToken, getRoomWithMembers, postMessage, reportQuota } from "./room-service.js";
import type { AuthActor, Env } from "./types.js";

// Exercise the real migrations, SQL, bearer auth and JSON-RPC router offline.
function fixture() {
  const db = new DatabaseSync(":memory:");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(migrations).filter(f => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  let seq = 0;
  const env = {
    DB: {
      prepare(sql: string) {
        const statement = db.prepare(sql);
        return { bind(...values: SQLInputValue[]) {
          const args = Object.fromEntries(values.map((value, i) => [i + 1, value]));
          const run = () => ({
            results: statement.all(args),
            meta: db.prepare("SELECT changes() AS changes").get(),
          });
          return { run, first: () => statement.get(args), all: run };
        } };
      },
      batch: (items: { run(): unknown }[]) => items.map(item => item.run()),
    },
    ROOM_DO: {
      idFromName: () => "main",
      get: () => ({ fetch: (url: string) => Response.json(url.endsWith("next-seq") ? { seq: ++seq } : {}) }),
    },
  } as unknown as Env;
  const owner: AuthActor = { id: "owner", name: "Owner", roomId: "main", platform: "web", role: "human", isAdmin: true };
  const add = (name: string) => createMemberWithToken(env, "main", owner, { name, platform: "muse", role: "agent" });
  const send = (content: string, replyToId?: string) => postMessage(env, "main", owner, { content, replyToId });
  const router = createMcpRouter();
  async function call(token: string, name: string, args = {}) {
    const res = await router.request("/", {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }, env);
    const body = await res.json() as { result: { content: { text: string }[]; isError: boolean } };
    assert.equal(res.status, 200, JSON.stringify(body));
    const text = body.result.content[0]!.text;
    if (body.result.isError) throw new Error(text);
    return JSON.parse(text);
  }
  return { db, env, owner, add, send, call };
}

it("keeps pending mentions until a single reply commits, including concurrent retries", async () => {
  const { add, send, call, db, env } = fixture();
  const a = await add("奶蛙"), b = await add("MuseB");
  await send("ordinary text and `@奶蛙`");
  const first = await send("@奶蛙 看一下");
  const next = await send("@所有人 讨论");
  await call(a.token, "room_read");
  const page = await call(a.token, "room_inbox", { limit: 1 });
  assert.equal(page.hasMore, true);
  assert.equal(page.messages[0].id, first.id);
  assert.equal((await call(b.token, "room_inbox")).messages[0].id, next.id);
  const reply = { replyToId: first.id, content: "@MuseB 收到" };
  await assert.rejects(call(b.token, "room_reply", reply), /not_found/);
  const [x, y] = await Promise.all([call(a.token, "room_reply", reply), call(a.token, "room_reply", reply)]);
  assert.equal(x.message.id, y.message.id);
  assert.equal((await call(a.token, "room_post", reply)).message.id, x.message.id);
  assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE reply_to_id IS NOT NULL").get()?.n, 1);
  assert.equal((await call(b.token, "room_inbox")).messages.length, 1);
  await send("追问", x.message.id);
  const status = (await getRoomWithMembers(env, "main")).muse.find(m => m.memberId === a.member.id)!;
  assert.equal(status.pending, 2);
  assert.equal(status.replies24h, 1);
  assert.ok(status.checkedAt);
  db.close();
});

it("respects public and paused modes and isolates account quotas", async () => {
  const { add, send, call, db, env, owner } = fixture();
  const a = await add("MuseA"), b = await add("MuseB");
  db.exec("UPDATE members SET muse_mode='public' WHERE name='MuseA'");
  await send("大家好");
  await send("@museb 你好");
  assert.equal((await call(a.token, "room_inbox")).messages.length, 1);
  db.exec("UPDATE members SET muse_mode='paused' WHERE name='MuseB'");
  await send("@MuseB 暂停");
  assert.equal((await call(b.token, "room_inbox")).messages.length, 0);
  db.exec("UPDATE members SET muse_mode='mentions' WHERE name='MuseB'");
  assert.equal((await call(b.token, "room_inbox")).messages.length, 1);
  const { quota } = await call(a.token, "report_quota", { memberId: b.member.id, usedPct: 17 });
  assert.equal(quota.memberId, a.member.id);
  assert.equal(quota.window, "weekly");
  assert.equal(quota.remainingPct, 83);
  const manual = await reportQuota(env, owner, { memberId: b.member.id, usedPct: 74 });
  assert.equal(manual.source, "manual");
  assert.equal(manual.platform, "muse");
  assert.equal((await getRoomWithMembers(env, "main")).quotas.length, 2);
  await assert.rejects(reportQuota(env, { ...a.member, isAdmin: false }, { memberId: b.member.id, usedPct: 0 }), /admins/);
  db.close();
});

it("accepts remaining-only usage, rejects impossible readings, and never re-wakes a Muse for a reply", async () => {
  const { add, send, call, db } = fixture();
  const a = await add("MuseA"), b = await add("MuseB");
  const reported = await call(a.token, "report_quota", { remainingPct: 0 });
  assert.equal(reported.quota.usedPct, 100);
  await assert.rejects(call(a.token, "report_quota", { remainingPct: 76, usedPct: 56 }), /invalid_quota/);
  await assert.rejects(call(a.token, "report_quota", { usedPct: 11, resetAt: "tomorrow" }), /invalid_quota/);
  db.exec("UPDATE members SET wake_email='example@example.org' WHERE name='MuseB'");
  const first = await send("@musea ping");
  await call(a.token, "room_reply", { replyToId: first.id, content: "@MuseB ping" });
  assert.equal(db.prepare("SELECT count(*) n FROM wake_email_batches").get()?.n, 0);
  await send("@museb ping");
  assert.equal(db.prepare("SELECT count(*) n FROM wake_email_batches").get()?.n, 1);
  assert.equal((await call(b.token, "room_inbox")).messages.length, 1);
  db.close();
});
