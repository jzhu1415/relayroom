import { it } from "node:test";
import assert from "node:assert/strict";
import { roomFixture } from "./test-room.js";
import { approveTask, claimTask, completeTask, createTask, updateTask } from "./services/tasks.js";

const task = { title: "排查异常", description: "", idempotencyKey: "retry-1" };

it("deduplicates concurrent submissions and isolates idempotency keys across rooms", async t => {
  const { db, owner, env } = roomFixture();
  t.after(() => db.close());
  const [a, b] = await Promise.all([createTask(env, "main", owner, task), createTask(env, "main", owner, task)]);
  assert.equal(a.id, b.id);
  assert.equal(db.prepare("SELECT count(*) n FROM audit_logs WHERE action='task.create'").get()?.n, 1);
  db.exec("INSERT INTO rooms (id, name) VALUES ('other', 'Other')");
  const other = { ...owner, roomId: "other" };
  await assert.rejects(createTask(env, "other", other, task), { status: 409 });
  await assert.rejects(createTask(env, "other", other, { ...task, assigneeId: "owner" }), { status: 400 });
});

it("checks leases, prevents self-approval and commits exactly one concurrent review", async t => {
  const { db, owner, env, addAgent } = roomFixture();
  t.after(() => db.close());
  const agent = await addAgent("Agent", "codex");
  const peer = await addAgent("Peer", "muse");
  const { id } = await createTask(env, "main", owner, { ...task, assigneeId: agent.id });
  await claimTask(env, "main", agent, id, { leaseSeconds: 120 });
  const completion = { resultSummary: "ready", requiresApproval: true };
  await assert.rejects(completeTask(env, "main", peer, id, completion), { status: 409 });
  await assert.rejects(updateTask(env, "main", peer, id, { status: "open" }), { status: 409 });
  const pending = await completeTask(env, "main", agent, id, completion);
  assert.equal(pending.status, "pending_approval");
  await assert.rejects(completeTask(env, "main", agent, id, { ...completion, requiresApproval: false }), { status: 403 });
  await assert.rejects(updateTask(env, "main", agent, id, { status: "in_progress" }), { status: 403 });
  const verdicts = await Promise.allSettled([true, false].map(approved => approveTask(env, "main", owner, id, { approved })));
  assert.equal(verdicts.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM audit_logs WHERE action IN ('task.approve','task.reject')").get()?.n, 1);
});

it("queues one notification when a task is reassigned, clearing the old lease", async t => {
  const { db, owner, env, addAgent } = roomFixture();
  t.after(() => db.close());
  const agent = await addAgent("Agent", "codex");
  const next = await addAgent("Next", "muse");
  db.prepare("UPDATE members SET wake_email = 'test@example.com' WHERE id = ?").run(next.id);
  const { id } = await createTask(env, "main", owner, task);
  await claimTask(env, "main", agent, id, { leaseSeconds: 120 });
  const updated = await updateTask(env, "main", owner, id, { assigneeId: next.id, status: "open" });
  assert.equal(updated.leaseOwner, null);
  assert.equal(updated.assigneeId, next.id);
  await updateTask(env, "main", owner, id, { assigneeId: next.id });
  assert.equal(db.prepare("SELECT json_array_length(events_json) n FROM wake_email_batches").get()?.n, 1);
});
