import {
  buildKbSummary,
  type KbDocument,
  type KbSearchResult,
  type SearchKbInput,
  type WriteKbDocumentInput,
} from "@relayroom/shared";
import type { AuthActor, Env } from "../types.js";
import {
  assertRoomExists,
  escapeSqlLike,
  parseStringArrayJson,
  ServiceError,
  writeAuditLog,
} from "./common.js";

interface KbDocumentRow {
  id: string;
  room_id: string;
  title: string;
  content: string;
  tags_json: string;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
}

const KB_COLUMNS = `id, room_id, title, content, tags_json, created_by, updated_by, created_at, updated_at`;

function mapKbDocumentRow(row: KbDocumentRow): KbDocument {
  return {
    id: row.id,
    roomId: row.room_id,
    title: row.title,
    content: row.content,
    tags: parseStringArrayJson(row.tags_json),
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function writeKbDocument(
  env: Env,
  roomId: string,
  actor: AuthActor,
  input: WriteKbDocumentInput,
): Promise<{ document: KbDocument; created: boolean }> {
  await assertRoomExists(env, roomId);
  const now = new Date().toISOString();
  const tags = Array.from(new Set(input.tags));
  const tagsJson = JSON.stringify(tags);

  if (input.id) {
    const updateRes = await env.DB.prepare(
      `UPDATE kb_documents
       SET title = ?1, content = ?2, tags_json = ?3, updated_by = ?4, updated_at = ?5
       WHERE id = ?6 AND room_id = ?7`,
    )
      .bind(input.title, input.content, tagsJson, actor.name, now, input.id, roomId)
      .run();

    if (!updateRes.meta.changes) {
      throw new ServiceError(404, "not_found", "Knowledge document not found");
    }

    const row = await env.DB.prepare(
      `SELECT ${KB_COLUMNS} FROM kb_documents WHERE id = ?1 AND room_id = ?2 LIMIT 1`,
    )
      .bind(input.id, roomId)
      .first<KbDocumentRow>();

    if (!row) {
      throw new ServiceError(404, "not_found", "Knowledge document not found");
    }

    await writeAuditLog(env, {
      roomId,
      actorId: actor.id,
      action: "kb.document.update",
      targetType: "kb_document",
      targetId: row.id,
      detail: { title: row.title, tags },
    });

    return { document: mapKbDocumentRow(row), created: false };
  }

  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO kb_documents (
       id, room_id, title, content, tags_json, created_by, updated_by, created_at, updated_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
  )
    .bind(id, roomId, input.title, input.content, tagsJson, actor.name, actor.name, now, now)
    .run();

  const document: KbDocument = {
    id,
    roomId,
    title: input.title,
    content: input.content,
    tags,
    createdBy: actor.name,
    updatedBy: actor.name,
    createdAt: now,
    updatedAt: now,
  };

  await writeAuditLog(env, {
    roomId,
    actorId: actor.id,
    action: "kb.document.create",
    targetType: "kb_document",
    targetId: id,
    detail: { title: input.title, tags },
  });

  return { document, created: true };
}

export async function searchKbDocuments(
  env: Env,
  roomId: string,
  input: Partial<SearchKbInput> = {},
): Promise<KbSearchResult[]> {
  await assertRoomExists(env, roomId);
  const safeLimit = Math.min(Math.max(Math.trunc(input.limit ?? 20), 1), 100);
  const trimmedQuery = input.query?.trim() ?? "";

  const result = trimmedQuery
    ? await env.DB.prepare(
        `SELECT ${KB_COLUMNS}
         FROM kb_documents
         WHERE room_id = ?1
           AND (
             title LIKE ?2 ESCAPE '\\'
             OR content LIKE ?2 ESCAPE '\\'
             OR tags_json LIKE ?2 ESCAPE '\\'
           )
         ORDER BY updated_at DESC
         LIMIT ?3`,
      )
        .bind(roomId, `%${escapeSqlLike(trimmedQuery)}%`, safeLimit)
        .all<KbDocumentRow>()
    : await env.DB.prepare(
        `SELECT ${KB_COLUMNS}
         FROM kb_documents
         WHERE room_id = ?1
         ORDER BY updated_at DESC
         LIMIT ?2`,
      )
        .bind(roomId, safeLimit)
        .all<KbDocumentRow>();

  return (result.results ?? []).map((row) => ({
    id: row.id,
    roomId: row.room_id,
    title: row.title,
    summary: buildKbSummary(row.content),
    tags: parseStringArrayJson(row.tags_json),
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
  }));
}

export async function readKbDocument(
  env: Env,
  roomId: string,
  docId: string,
): Promise<KbDocument> {
  await assertRoomExists(env, roomId);
  const row = await env.DB.prepare(
    `SELECT ${KB_COLUMNS}
     FROM kb_documents
     WHERE id = ?1 AND room_id = ?2
     LIMIT 1`,
  )
    .bind(docId, roomId)
    .first<KbDocumentRow>();

  if (!row) {
    throw new ServiceError(404, "not_found", "Knowledge document not found");
  }
  return mapKbDocumentRow(row);
}
