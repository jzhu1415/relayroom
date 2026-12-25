import { DurableObject } from "cloudflare:workers";
import { MAX_FILE_BYTES } from "@relayroom/shared";
import type { Env } from "./types.js";

// One private object per file. Keep each SQLite row well below the row size limit.
const CHUNK = 512 * 1024;
type Owner = { roomId: string; messageId: string; fileId: string };

export class AttachmentDO extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const storage = this.ctx.storage;
    if (request.method === "PUT") {
      const owner = new URL(request.url).searchParams;
      const meta: Owner = {
        roomId: owner.get("room")!, messageId: owner.get("message")!, fileId: owner.get("file")!,
      };
      const data = await request.arrayBuffer();
      if (!data.byteLength || data.byteLength > MAX_FILE_BYTES) return new Response(null, { status: 413 });
      // If the worker stops between storing bytes and committing the message,
      // an alarm reclaims the unreferenced object. No public upload URLs exist.
      await storage.setAlarm(Date.now() + 3600_000);
      await storage.put("owner", meta);
      storage.transactionSync(() => {
        storage.sql.exec("CREATE TABLE chunks (pos INTEGER PRIMARY KEY, data BLOB NOT NULL)");
        for (let pos = 0; pos < data.byteLength; pos += CHUNK) {
          storage.sql.exec("INSERT INTO chunks VALUES (?, ?)", pos, data.slice(pos, pos + CHUNK));
        }
      });
      return new Response(null, { status: 201 });
    }
    if (request.method !== "GET") return new Response(null, { status: 405 });
    if (!await storage.get("owner")) return new Response(null, { status: 404 });
    let pos = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const row = storage.sql.exec<{ data: ArrayBuffer }>("SELECT data FROM chunks WHERE pos = ?", pos).toArray()[0];
        if (!row) return controller.close();
        pos += CHUNK;
        controller.enqueue(new Uint8Array(row.data));
      },
    });
    return new Response(stream);
  }

  async alarm() {
    const owner = await this.ctx.storage.get<Owner>("owner");
    if (owner) {
      const linked = await this.env.DB.prepare(
        `SELECT 1 FROM messages m, json_each(m.attachments_json) a
         WHERE m.room_id = ?1 AND m.id = ?2 AND json_extract(a.value, '$.id') = ?3`,
      ).bind(owner.roomId, owner.messageId, owner.fileId).first();
      if (linked) return;
    }
    await this.ctx.storage.deleteAll();
  }
}
