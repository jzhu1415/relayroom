import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { WebSocket } from "ws";
import { mail } from "./email.mjs";
import { adapter, open, files, atomic } from "./storage.mjs";
import { processWakeEmails } from "../src/wake-email.ts";
const tmp = fs.mkdtempSync("/tmp/relayroom-");
let dir = tmp + "/live",
  child,
  base;
const admin = "synthetic";
async function start() {
  child = spawn(process.execPath, ["--max-old-space-size=256", "server.cjs"], {
    env: {
      SERVER_PORT: "0",
      ALLOW_EMPTY: "1",
      DATA_DIR: dir,
      RELAYROOM_ADMIN_TOKEN: admin,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [chunk] = await Promise.race([
    once(child.stdout, "data"),
    once(child, "exit").then(() => {
      throw Error("startup");
    }),
  ]);
  base = "http://127.0.0.1:" + String(chunk).trim().split(" ").pop();
}
async function stop() {
  console.log(
    fs
      .readFileSync("/proc/" + child.pid + "/status", "utf8")
      .match(/VmHWM:.*/)[0],
  );
  child.kill();
  await once(child, "exit");
}
const path = "/api/rooms/main";
const request = (route, token = admin, data) =>
  fetch(base + route, {
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    method: data ? "POST" : "GET",
    body: JSON.stringify(data),
  });
async function json(...args) {
  const r = await request(...args),
    data = await r.json();
  assert(r.ok && !data.error, JSON.stringify(data));
  return data;
}
const rpc = (token, method, params) =>
  json("/mcp", token, { id: 1, jsonrpc: "2.0", method, params }).then(
    (r) => r.result,
  );
async function call(token, name, args = {}) {
  const r = await rpc(token, "tools/call", { name, arguments: args });
  const text = r.content[0].text;
  assert(!r.isError, text);
  return name === "room_file" ? text : JSON.parse(text);
}
const transfer = (...args) =>
  execFileSync(process.execPath, ["transfer.mjs", ...args], {
    stdio: "inherit",
    env: {},
  });
const event = (ws) => once(ws, "message").then(([data]) => JSON.parse(data));
const timeout = setTimeout(() => {
  child?.kill();
  process.exit(1);
}, 30000);
try {
  const fixture = open(tmp + "/fixture");
  assert.throws(() =>
    atomic(fixture, () => {
      fixture.exec("DELETE FROM rooms");
      throw Error("rollback");
    }),
  );
  assert(fixture.prepare("SELECT 1 FROM rooms").get());
  const orphan = tmp + "/fixture/files/" + crypto.randomUUID();
  fs.writeFileSync(orphan, "orphan");
  fs.utimesSync(orphan, 0, 0);
  files(tmp + "/fixture", fixture);
  assert(!fs.existsSync(orphan));
  fixture.close();
  await start();
  const html = await (await request("/")).text();
  assert.match(html, /id="root"/);
  for (const [, asset] of html.matchAll(/(?:src|href)="([^"]+)"/g))
    assert((await request(asset)).ok);
  assert.equal((await request("/room.db")).status, 404);
  assert((await json("/health")).ok);
  assert.equal(
    (
      await request("/mcp", "bad", {
        id: 1,
        method: "tools/list",
        jsonrpc: "2.0",
      })
    ).status,
    401,
  );
  const { member, token } = await json(path + "/members", admin, {
    name: "MuseA",
    role: "agent",
    platform: "muse",
  });
  assert((await rpc(token, "initialize", {})).protocolVersion);
  assert.equal((await rpc(token, "tools/list")).tools.length, 15);
  await call(token, "whoami");
  assert.equal((await request("/api/rooms/other/messages", token)).status, 403);
  const foreign = new WebSocket(
    base.replace("http", "ws") + "/api/rooms/other/ws?token=" + token,
  );
  const [, denied] = await once(foreign, "unexpected-response");
  assert.equal(denied.statusCode, 403);
  denied.destroy();
  const ws = new WebSocket(
    base.replace("http", "ws") + path + "/ws?token=" + token,
  );
  assert.equal((await event(ws)).type, "connected");
  ws.send(JSON.stringify({ type: "ping", ts: 123 }));
  assert.equal((await event(ws)).ts, 123);
  const pushed = event(ws);
  const { message } = await call(admin, "room_post", {
    content: "@MuseA hello",
    files: [{ name: "demo.txt", data: btoa("offline") }],
  });
  assert.equal((await pushed).message.id, message.id);
  const fileId = message.attachments[0].id;
  const url = path + "/messages/" + message.id + "/files/" + fileId;
  assert.equal((await request(url, "bad")).status, 401);
  assert.match(
    await call(token, "room_file", { messageId: message.id, fileId }),
    /offline/,
  );
  await call(token, "room_read");
  await call(token, "room_mark_read", { lastReadSeq: message.seq });
  const { task } = await json(path + "/tasks", admin, { title: "demo" });
  const taskId = task.id;
  await call(token, "task_list");
  await call(token, "task_claim", { taskId });
  await call(token, "task_update", {
    taskId,
    status: "in_progress",
    note: "test",
  });
  await call(token, "task_complete", { taskId, resultSummary: "ok" });
  await call(token, "report_quota", { usedPct: 15 });
  const { document } = await call(token, "kb_write", {
    title: "demo",
    content: "example",
  });
  await call(token, "kb_search", { query: "demo" });
  await call(token, "kb_read", { id: document.id });
  const other = await json(path + "/members", admin, {
    name: "Other",
    role: "agent",
    platform: "antigravity",
  });
  await json(path + "/messages", admin, {
    content: "relay",
    relay: [other.member.id, member.id],
  });
  await stop();
  transfer("backup", dir, tmp + "/backup");
  dir = tmp + "/restored";
  transfer("restore", tmp + "/backup", dir);
  // Model the exported D1 schema without the local counter or any file bytes.
  const source = new DatabaseSync(dir + "/room.db");
  source.exec("DROP TABLE node_seq; PRAGMA user_version=0");
  source.close();
  const mock = tmp + "/mock.mjs";
  fs.writeFileSync(
    mock,
    `let attempts=0;globalThis.fetch=async(url,opts)=>{
 if(url.href!==${JSON.stringify("https://mock.invalid" + url)}||opts.headers.Authorization!=='Bearer synthetic')throw Error('Unexpected export request')
 if(!attempts++)return new Response(null,{status:429,headers:{'Retry-After':'1'}})
 return new Response('offline')
 }`,
  );
  execFileSync(
    process.execPath,
    [
      "--import",
      mock,
      "transfer.mjs",
      "import",
      dir + "/room.db",
      tmp + "/imported",
    ],
    {
      stdio: "inherit",
      env: { SOURCE_TOKEN: admin, SOURCE_URL: "https://mock.invalid" },
    },
  );
  dir = tmp + "/imported";
  const db = new DatabaseSync(dir + "/room.db");
  for (const table of [
    "tasks",
    "kb_documents",
    "relays",
    "muse_inbox",
    "quotas",
    "read_receipts",
  ])
    assert(db.prepare("SELECT 1 FROM " + table).get(), table);
  db.exec("DELETE FROM node_seq");
  db.prepare("UPDATE members SET wake_email=? WHERE id=?").run(
    "test@example.invalid",
    member.id,
  );
  db.prepare(
    "INSERT INTO wake_email_batches(id,member_id,recipient,events_json,due_at) VALUES('batch',?,'test@example.invalid','[]',0)",
  ).run(member.id);
  let sent = 0;
  const env = {
    DB: adapter(db),
    EMAIL: mail(
      {
        WAKE_MODE: "verified-free",
        CF_ACCOUNT_ID: "mock",
        CF_EMAIL_TOKEN: "mock",
        WAKE_VERIFIED: "test@example.invalid",
      },
      async (url, opts) => {
        sent++;
        if (sent === 1)
          return Response.json(
            { success: false, errors: [{ code: 10208 }] },
            { status: 403 },
          );
        const { to } = JSON.parse(opts.body);
        return Response.json({ success: true, result: { queued: to } });
      },
    ),
  };
  await Promise.all([processWakeEmails(env), processWakeEmails(env)]);
  assert.equal(sent, 1);
  assert(
    db
      .prepare("SELECT 1 FROM audit_logs WHERE action='wake_email.send_failed'")
      .get(),
  );
  db.exec("UPDATE wake_email_batches SET due_at=0 WHERE id='batch'");
  await processWakeEmails(env);
  assert.equal(sent, 2);
  assert(
    db.prepare("SELECT 1 FROM audit_logs WHERE action='wake_email.sent'").get(),
  );
  db.close();
  await start();
  assert.equal(await (await request(url, token)).text(), "offline");
  assert.equal((await call(token, "room_inbox")).messages[0].id, message.id);
  const reply = () =>
    call(token, "room_reply", { replyToId: message.id, content: "done" });
  const [a, b] = await Promise.all([reply(), reply()]);
  assert.equal(a.message.id, b.message.id);
  assert(a.message.seq > message.seq);
  assert.equal((await call(token, "room_inbox")).messages.length, 0);
  const client = new WebSocket(
    base.replace("http", "ws") + path + "/ws?token=" + token,
  );
  await event(client);
  const closed = once(client, "close");
  await json(path + "/members/" + member.id + "/revoke", admin, {});
  assert.equal((await closed)[0], 4003);
  assert.equal((await request(url, token)).status, 401);
  await stop();
  const d1 = new DatabaseSync(tmp + "/d1.db");
  for (const f of fs.readdirSync("migrations").sort())
    d1.exec(fs.readFileSync("migrations/" + f, "utf8"));
  d1.close();
  transfer("import", tmp + "/d1.db", tmp + "/fresh");
  transfer("verify", tmp + "/fresh");
  console.log("integration OK", process.version);
} finally {
  clearTimeout(timeout);
  child?.kill();
}
