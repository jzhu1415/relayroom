import { setTimeout as sleep } from "node:timers/promises";
// Offline only. Never run against a live writer.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { open, atomic, files, metadata, verify } from "./storage.mjs";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";

process.umask(0o077);
const [mode, source, target] = process.argv.slice(2);
const dbPath = (dir) => path.join(dir, "room.db");
async function manifest(dir) {
  const db = new DatabaseSync(dbPath(dir), { readOnly: true });
  const hashes = await verify(dir, db);
  db.close();
  const hash = createHash("sha256");
  for await (const b of fs.createReadStream(dbPath(dir))) hash.update(b);
  return { database: hash.digest("hex"), files: hashes };
}
function importTables(db) {
  db.prepare("ATTACH DATABASE ? AS old").run(path.resolve(source));
  const tables = db
    .prepare(
      "SELECT name FROM main.sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name!='node_seq'",
    )
    .all()
    .map((t) => t.name);
  for (const { name } of db
    .prepare("SELECT name FROM old.sqlite_schema WHERE type='table'")
    .all())
    assert(
      tables.includes(name) ||
        ["d1_migrations", "_cf_KV", "sqlite_sequence", "sqlite_stat1"].includes(
          name,
        ),
      "Unexpected table " + name,
    );
  atomic(db, () => {
    db.exec("PRAGMA defer_foreign_keys=ON; DELETE FROM rooms");
    for (const table of tables) {
      const schema = (prefix) =>
        db
          .prepare("PRAGMA " + prefix + ".table_info(" + table + ")")
          .all()
          .map(({ name, type, notnull, pk }) => [name, type, notnull, pk]);
      assert.deepEqual(schema("main"), schema("old"), table);
      db.exec("INSERT INTO main." + table + " SELECT * FROM old." + table);
      const count = (p) =>
        db.prepare("SELECT COUNT(*) n FROM " + p + "." + table).get().n;
      assert.equal(count("main"), count("old"));
      console.log(table, count("main"));
    }
    assert(!db.prepare("PRAGMA main.foreign_key_check").get());
  });
  db.exec("DETACH DATABASE old");
}
async function run() {
  if (mode === "verify") {
    console.log(Object.keys((await manifest(source)).files).length, "files OK");
    return;
  }
  assert(
    ["import", "backup", "restore"].includes(mode) &&
      target &&
      !fs.existsSync(target),
  );
  assert(fs.statSync(mode === "import" ? source : dbPath(source)).isFile());
  const stage = fs.mkdtempSync(target + ".tmp-");
  if (mode === "import") {
    const db = open(stage);
    importTables(db);
    const store = files(stage, db);
    for (const f of metadata(db)) {
      const origin = new URL(process.env.SOURCE_URL);
      const tokens = JSON.parse(process.env.SOURCE_TOKENS || "{}");
      const token = Object.hasOwn(tokens, f.room)
        ? tokens[f.room]
        : process.env.SOURCE_TOKEN;
      assert(origin.protocol === "https:" && token);
      const route =
        "/api/rooms/" +
        encodeURIComponent(f.room) +
        "/messages/" +
        encodeURIComponent(f.message) +
        "/files/" +
        f.id;
      let response;
      for (let attempt = 0; attempt < 4; attempt++) {
        await sleep(550);
        response = await fetch(new URL(route, origin), {
          headers: { Authorization: "Bearer " + token },
          redirect: "error",
          signal: AbortSignal.timeout(120000),
        });
        if (response.status !== 429) break;
        await response.body?.cancel();
        if (attempt < 3)
          await sleep(
            1000 *
              Math.max(
                1,
                Math.min(
                  120,
                  Number(response.headers.get("Retry-After")) || 60,
                ),
              ),
          );
      }
      assert.equal(response.status, 200);
      await store.put(f.id, response.body, f.size);
    }
    db.close();
  } else if (mode === "backup") {
    const db = new DatabaseSync(dbPath(source));
    db.prepare("VACUUM INTO ?").run(dbPath(stage));
    fs.mkdirSync(path.join(stage, "files"));
    for (const f of metadata(db))
      fs.copyFileSync(
        path.join(source, "files", f.id),
        path.join(stage, "files", f.id),
      );
    db.close();
  } else {
    for (const item of ["files", "room.db"])
      fs.cpSync(path.join(source, item), path.join(stage, item), {
        recursive: true,
      });
  }
  const result = await manifest(stage);
  if (mode === "restore")
    assert.deepEqual(
      result,
      JSON.parse(fs.readFileSync(path.join(source, "manifest.json"))),
    );
  if (mode === "backup")
    fs.writeFileSync(path.join(stage, "manifest.json"), JSON.stringify(result));
  fs.renameSync(stage, target);
  console.log(mode, "OK", Object.keys(result.files).length, "files");
}
run().catch((e) => {
  console.error("Transfer failed", e.code ?? e.name);
  process.exitCode = 1;
});
