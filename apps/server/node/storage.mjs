import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

export function atomic(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value = fn();
    db.exec("COMMIT");
    return value;
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw e;
  }
}

export function open(dir) {
  fs.mkdirSync(path.join(dir, "files"), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dir, "room.db"));
  db.exec(
    "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000; PRAGMA max_page_count=65536",
  );
  const scripts = fs
    .readdirSync("migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort();
  atomic(db, () => {
    const v = db.prepare("pragma user_version").get().user_version;
    assert(
      v <= scripts.length &&
        (v ||
          !db.prepare("select 1 from sqlite_master where type='table'").get()),
      "Unknown database version",
    );
    for (const f of scripts.slice(v))
      db.exec(fs.readFileSync("migrations/" + f, "utf8"));
    db.exec(
      "PRAGMA user_version=" +
        scripts.length +
        "; CREATE TABLE IF NOT EXISTS node_seq(room TEXT PRIMARY KEY,n INTEGER NOT NULL)",
    );
  });
  return db;
}

export function adapter(db) {
  return {
    prepare(sql) {
      const s = db.prepare(sql);
      function bind(...values) {
        const args = Object.fromEntries(values.map((v, i) => [i + 1, v]));
        const run = () => ({
          results: s.all(args),
          meta: db.prepare("SELECT changes() AS changes").get(),
        });
        return { run, all: run, first: () => s.get(args) ?? null };
      }
      return { ...bind(), bind };
    },
    batch: (items) => atomic(db, () => items.map((i) => i.run())),
  };
}

export function next(db, room) {
  return atomic(
    db,
    () =>
      db
        .prepare(
          `INSERT INTO node_seq(room,n)
 VALUES(?1,(SELECT coalesce(max(seq),0)+1 FROM messages WHERE room_id=?1))
 ON CONFLICT(room) DO UPDATE SET n=max(n+1,excluded.n) RETURNING n`,
        )
        .get({ 1: room }).n,
  );
}

export function* metadata(db) {
  for (const row of db
    .prepare(
      "SELECT room_id,id,attachments_json FROM messages WHERE attachments_json!='[]'",
    )
    .iterate()) {
    for (const file of JSON.parse(row.attachments_json)) {
      assert(
        /^[a-f0-9-]{36}$/i.test(file.id) &&
          file.size > 0 &&
          file.size <= 10485760,
      );
      yield { ...file, room: row.room_id, message: row.id };
    }
  }
}
export function files(dir, db) {
  const root = path.join(dir, "files");
  let used = 0;
  const active = new Set();
  function clean() {
    const live = new Set(Array.from(metadata(db), (f) => f.id));
    used = 0;
    for (const id of fs.readdirSync(root)) {
      const name = path.join(root, id),
        st = fs.statSync(name);
      if (!/^[a-f0-9-]{36}(\.part)?$/i.test(id)) continue;
      if (
        !live.has(id) &&
        !active.has(id.replace(/\.part$/, "")) &&
        Date.now() - st.mtimeMs > 3600000
      )
        fs.unlinkSync(name);
      else used += st.size;
    }
  }
  clean();
  async function put(id, stream, size) {
    assert(/^[a-f0-9-]{36}$/i.test(id) && !active.has(id));
    const name = path.join(root, id),
      tmp = name + ".part";
    const stat = fs.statfsSync(root);
    if (
      used + size > 384 * 1024 ** 2 ||
      stat.bavail * stat.bsize < 128 * 1024 ** 2 + size
    )
      throw Error("Storage limit");
    used += size;
    active.add(id);
    try {
      assert(!fs.existsSync(name));
      let bytes = 0;
      await pipeline(
        stream,
        async function* (chunks) {
          for await (const chunk of chunks) {
            bytes += chunk.length;
            assert(bytes <= size);
            yield chunk;
          }
        },
        fs.createWriteStream(tmp, { flags: "wx", flush: true }),
      );
      assert.equal(bytes, size);
      fs.renameSync(tmp, name);
      const fd = fs.openSync(root, "r");
      try {
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
    } finally {
      active.delete(id);
    }
  }
  return {
    put,
    clean: () => {
      if (!active.size) clean();
    },
    idFromName: (id) => id,
    get: (id) => ({
      async fetch(url, init) {
        assert(/^[a-f0-9-]{36}$/i.test(id));
        if (init?.method === "PUT") {
          try {
            await put(id, init.body.stream(), init.body.size);
            return new Response(null);
          } catch {
            return new Response(null, { status: 507 });
          }
        }
        const name = path.join(root, id);
        if (!fs.existsSync(name)) return new Response(null, { status: 404 });
        return new Response(Readable.toWeb(fs.createReadStream(name)));
      },
    }),
  };
}

export async function verify(dir, db) {
  assert.equal(
    db.prepare("PRAGMA integrity_check").get().integrity_check,
    "ok",
  );
  assert(!db.prepare("PRAGMA foreign_key_check").get());
  const hashes = {};
  for (const f of metadata(db)) {
    const file = path.join(dir, "files", f.id);
    assert.equal(fs.statSync(file).size, f.size);
    const hash = createHash("sha256");
    for await (const b of fs.createReadStream(file)) hash.update(b);
    hashes[f.id] = hash.digest("hex");
  }
  return hashes;
}
