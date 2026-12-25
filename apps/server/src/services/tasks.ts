import {
  canTransitionTask,
  type ApproveTaskInput,
  type ClaimTaskInput,
  type CompleteTaskInput,
  type CreateTaskInput,
  type Task,
  type TaskStatus,
  type UpdateTaskInput,
} from "@relayroom/shared";
import type { AuthActor, Env } from "../types.js";
import { queueAssignment } from "../wake-email.js";
import {
  assertRoomExists,
  broadcastEvent,
  ServiceError,
  writeAuditLog,
} from "./common.js";
import { postMessage } from "./messages.js";

interface TaskRow {
  id: string;
  room_id: string;
  title: string;
  description: string;
  status: TaskStatus;
  assignee_id: string | null;
  created_by: string;
  lease_owner: string | null;
  lease_expires_at: string | null;
  idempotency_key: string | null;
  result_summary: string | null;
  artifact_url: string | null;
  created_at: string;
  updated_at: string;
}

const TASK_COLUMNS = `id, room_id, title, description, status, assignee_id, created_by,
            lease_owner, lease_expires_at, idempotency_key, result_summary,
            artifact_url, created_at, updated_at`;

function mapTaskRow(row: TaskRow): Task {
  return {
    id: row.id,
    roomId: row.room_id,
    title: row.title,
    description: row.description,
    status: row.status,
    assigneeId: row.assignee_id,
    createdBy: row.created_by,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at,
    idempotencyKey: row.idempotency_key,
    resultSummary: row.result_summary,
    artifactUrl: row.artifact_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function requireTaskRow(env: Env, roomId: string, taskId: string): Promise<TaskRow> {
  const existing = await env.DB.prepare(
    `SELECT ${TASK_COLUMNS} FROM tasks WHERE id = ?1 AND room_id = ?2`,
  ).bind(taskId, roomId).first<TaskRow>();
  if (!existing) {
    throw new ServiceError(404, "not_found", "Task not found");
  }
  return existing;
}

async function validateAssignee(env: Env, roomId: string, id?: string | null) {
  if (!id) return;
  const member = await env.DB.prepare(
    "SELECT 1 FROM members WHERE room_id = ?1 AND id = ?2 AND status != 'revoked'",
  ).bind(roomId, id).first();
  if (!member) throw new ServiceError(400, "invalid_assignee", "Unknown or inactive room member");
}

function updatedTask(row: TaskRow | null | undefined) {
  if (!row) throw new ServiceError(409, "conflict", "Task changed. Refresh and try again.");
  return mapTaskRow(row);
}

function checkTaskAccess(task: TaskRow, actor: AuthActor) {
  if (actor.isAdmin) return;
  if (task.status === "pending_approval") {
    throw new ServiceError(403, "forbidden", "Only the admin can review pending tasks");
  }
  if (task.lease_owner && task.lease_owner !== actor.id && task.lease_expires_at && task.lease_expires_at > new Date().toISOString()) {
    throw new ServiceError(409, "conflict", "Task is leased by another member");
  }
}

export async function listTasks(
  env: Env,
  roomId: string,
  filter: { status?: TaskStatus; assigneeId?: string } = {},
): Promise<Task[]> {
  await assertRoomExists(env, roomId);

  const clauses = ["room_id = ?1"];
  const params: unknown[] = [roomId];
  let idx = 2;

  if (filter.status) {
    clauses.push(`status = ?${idx++}`);
    params.push(filter.status);
  }
  if (filter.assigneeId) {
    clauses.push(`assignee_id = ?${idx++}`);
    params.push(filter.assigneeId);
  }

  const result = await env.DB.prepare(
    `SELECT ${TASK_COLUMNS}
     FROM tasks
     WHERE ${clauses.join(" AND ")}
     ORDER BY created_at DESC
     LIMIT 100`,
  )
    .bind(...params)
    .all<TaskRow>();

  return (result.results ?? []).map(mapTaskRow);
}

export async function createTask(
  env: Env,
  roomId: string,
  actor: AuthActor,
  input: CreateTaskInput,
): Promise<Task> {
  await assertRoomExists(env, roomId);

  await validateAssignee(env, roomId, input.assigneeId);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  const insertTask = env.DB.prepare(
    `INSERT INTO tasks (
       id, room_id, title, description, status, assignee_id,
       created_by, idempotency_key, created_at, updated_at
     ) VALUES (?1, ?2, ?3, ?4, 'open', ?5, ?6, ?7, ?8, ?8)
     ON CONFLICT(idempotency_key) DO NOTHING`,
  )
    .bind(
      id,
      roomId,
      input.title,
      input.description ?? "",
      input.assigneeId ?? null,
      actor.id,
      input.idempotencyKey ?? null,
      now,
    );
  const inserted = input.assigneeId
    ? (await env.DB.batch([
        insertTask,
        queueAssignment(env, roomId, actor, id, input.assigneeId, "open", true),
      ]))[0]
    : await insertTask.run();
  if (!inserted?.meta.changes) {
    // The original schema has a globally unique key. Never return another room's task.
    const existing = await env.DB.prepare(
      `SELECT ${TASK_COLUMNS} FROM tasks WHERE room_id = ?1 AND idempotency_key = ?2`,
    ).bind(roomId, input.idempotencyKey ?? null).first<TaskRow>();
    if (!existing) throw new ServiceError(409, "conflict", "Idempotency key unavailable");
    return mapTaskRow(existing);
  }

  const task: Task = {
    id,
    roomId,
    title: input.title,
    description: input.description ?? "",
    status: "open",
    assigneeId: input.assigneeId ?? null,
    createdBy: actor.id,
    leaseOwner: null,
    leaseExpiresAt: null,
    idempotencyKey: input.idempotencyKey ?? null,
    resultSummary: null,
    artifactUrl: null,
    createdAt: now,
    updatedAt: now,
  };

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "task.create",
    targetType: "task",
    targetId: id,
    detail: { title: task.title, assigneeId: task.assigneeId },
  });

  await broadcastEvent(env, roomId, { type: "task.created", task });
  return task;
}

export async function claimTask(
  env: Env,
  roomId: string,
  actor: AuthActor,
  taskId: string,
  input: ClaimTaskInput,
): Promise<Task> {
  const existing = await requireTaskRow(env, roomId, taskId);

  const now = new Date();
  const nowIso = now.toISOString();
  const leaseExpired =
    existing.lease_expires_at !== null && existing.lease_expires_at <= nowIso;
  const sameOwner = existing.lease_owner === actor.id;

  const claimable =
    existing.status === "open" ||
    (existing.status === "in_progress" && (leaseExpired || sameOwner));

  if (!claimable) {
    throw new ServiceError(
      409,
      "conflict",
      `Task cannot be claimed in status '${existing.status}' (lease held by ${existing.lease_owner ?? "none"})`,
    );
  }

  const expiresAt = new Date(
    now.getTime() + input.leaseSeconds * 1000,
  ).toISOString();

  // Atomic conditional update to prevent two agents claiming simultaneously
  const result = await env.DB.prepare(
    `UPDATE tasks
     SET status = 'in_progress',
         assignee_id = ?1,
         lease_owner = ?1,
         lease_expires_at = ?2,
         updated_at = ?3
     WHERE id = ?4 AND room_id = ?5
       AND (status = 'open' OR (status = 'in_progress' AND (lease_owner = ?1 OR lease_expires_at <= ?3)))
     RETURNING ${TASK_COLUMNS}`,
  )
    .bind(actor.id, expiresAt, nowIso, taskId, roomId)
    .first<TaskRow>();
  const task = updatedTask(result);

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "task.claim",
    targetType: "task",
    targetId: taskId,
    detail: { leaseSeconds: input.leaseSeconds, leaseExpiresAt: expiresAt },
  });

  await broadcastEvent(env, roomId, { type: "task.updated", task });
  return task;
}

export async function updateTask(
  env: Env,
  roomId: string,
  actor: AuthActor,
  taskId: string,
  input: UpdateTaskInput,
): Promise<Task> {
  const existing = await requireTaskRow(env, roomId, taskId);

  checkTaskAccess(existing, actor);
  await validateAssignee(env, roomId, input.assigneeId);
  const nextStatus = input.status ?? existing.status;
  if (!canTransitionTask(existing.status, nextStatus)) {
    throw new ServiceError(
      409,
      "invalid_transition",
      `Cannot transition task from '${existing.status}' to '${nextStatus}'`,
    );
  }

  const now = new Date().toISOString();

  const reassigned = input.assigneeId !== undefined && input.assigneeId !== existing.assignee_id;
  const releaseLease = nextStatus !== "in_progress" || reassigned;
  const update = env.DB.prepare(
    `UPDATE tasks
     SET status = ?1, assignee_id = CASE WHEN ?6 THEN ?2 ELSE assignee_id END, updated_at = ?3,
         lease_owner = CASE WHEN ?7 THEN NULL ELSE lease_owner END,
         lease_expires_at = CASE WHEN ?7 THEN NULL ELSE lease_expires_at END
     WHERE id = ?4 AND room_id = ?5 AND status = ?8 AND updated_at = ?9 AND lease_owner IS ?10
     RETURNING ${TASK_COLUMNS}`,
  ).bind(nextStatus, input.assigneeId ?? null, now, taskId, roomId, Number(reassigned),
    Number(releaseLease), existing.status, existing.updated_at, existing.lease_owner);
  const updated = reassigned && input.assigneeId
    ? (await env.DB.batch<TaskRow>([
        update,
        queueAssignment(env, roomId, actor, taskId, input.assigneeId, nextStatus, false),
      ]))[0]?.results[0]
    : await update.first<TaskRow>();
  const task = updatedTask(updated);

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "task.update",
    targetType: "task",
    targetId: taskId,
    detail: { from: existing.status, to: nextStatus, note: input.note ?? null },
  });

  if (input.note) {
    await postMessage(env, roomId, actor, {
      content: `[任务 ${task.title}] 状态更新为 ${task.status}：${input.note}`,
      taskId: task.id,
    });
  }

  await broadcastEvent(env, roomId, { type: "task.updated", task });
  return task;
}

export async function completeTask(
  env: Env,
  roomId: string,
  actor: AuthActor,
  taskId: string,
  input: CompleteTaskInput,
): Promise<Task> {
  const existing = await requireTaskRow(env, roomId, taskId);

  checkTaskAccess(existing, actor);
  const targetStatus: TaskStatus = input.requiresApproval
    ? "pending_approval"
    : "done";

  if (existing.status !== "in_progress" || !canTransitionTask(existing.status, targetStatus)) {
    throw new ServiceError(
      409,
      "invalid_transition",
      `Cannot complete task from status '${existing.status}'`,
    );
  }

  const now = new Date().toISOString();
  const updated = await env.DB.prepare(
    `UPDATE tasks
     SET status = ?1,
         result_summary = ?2,
         artifact_url = ?3,
         lease_owner = NULL,
         lease_expires_at = NULL,
         updated_at = ?4
     WHERE id = ?5 AND room_id = ?6 AND status = 'in_progress' AND updated_at = ?7 AND lease_owner IS ?8
     RETURNING ${TASK_COLUMNS}`,
  )
    .bind(
      targetStatus,
      input.resultSummary,
      input.artifactUrl ?? null,
      now,
      taskId,
      roomId,
      existing.updated_at,
      existing.lease_owner,
    )
    .first<TaskRow>();
  const task = updatedTask(updated);

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "task.complete",
    targetType: "task",
    targetId: taskId,
    detail: {
      status: targetStatus,
      artifactUrl: input.artifactUrl ?? null,
    },
  });

  const artifactSuffix = input.artifactUrl ? `\n产物：${input.artifactUrl}` : "";
  const statusLabel =
    targetStatus === "pending_approval" ? "待人工确认" : "已完成";
  await postMessage(env, roomId, actor, {
    content: `[任务 ${task.title}] ${statusLabel}：${input.resultSummary}${artifactSuffix}`,
    taskId: task.id,
  });

  await broadcastEvent(env, roomId, { type: "task.updated", task });
  return task;
}

export async function approveTask(
  env: Env,
  roomId: string,
  actor: AuthActor,
  taskId: string,
  input: ApproveTaskInput,
): Promise<Task> {
  if (!actor.isAdmin) {
    throw new ServiceError(403, "forbidden", "Only room admin can approve tasks");
  }

  const existing = await requireTaskRow(env, roomId, taskId);

  if (existing.status !== "pending_approval") {
    throw new ServiceError(
      409,
      "invalid_transition",
      `Task is in '${existing.status}', expected 'pending_approval'`,
    );
  }

  const targetStatus: TaskStatus = input.approved ? "done" : "in_progress";
  const now = new Date().toISOString();

  const updated = await env.DB.prepare(
    `UPDATE tasks SET status = ?1, updated_at = ?2
     WHERE id = ?3 AND room_id = ?4 AND status = 'pending_approval' AND updated_at = ?5
     RETURNING ${TASK_COLUMNS}`,
  ).bind(targetStatus, now, taskId, roomId, existing.updated_at).first<TaskRow>();
  const task = updatedTask(updated);

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: input.approved ? "task.approve" : "task.reject",
    targetType: "task",
    targetId: taskId,
    detail: { note: input.note ?? null },
  });

  await postMessage(env, roomId, actor, {
    content: `[任务 ${task.title}] ${input.approved ? "审批通过" : "已退回继续处理"}${input.note ? `：${input.note}` : ""}`,
    taskId: task.id,
  });

  await broadcastEvent(env, roomId, { type: "task.updated", task });
  return task;
}
