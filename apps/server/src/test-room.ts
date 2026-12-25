import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { createMemberWithToken } from "./services/members.js";
import type { AuthActor, Env } from "./types.js";

export function roomFixture() {
  const db = new DatabaseSync(":memory:");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  let seq = 0;
  const events: unknown[] = [];
  const env = {
    DB: {
      prepare(sql: string) {
        const statement = db.prepare(sql);
        return {
          bind(...values: SQLInputValue[]) {
            const args = Object.fromEntries(values.map((value, i) => [i + 1, value]));
            const run = () => ({
              results: statement.all(args),
              meta: db.prepare("SELECT changes() AS changes").get(),
            });
            return { run, first: () => statement.get(args), all: run };
          },
        };
      },
      batch(items: { run(): unknown }[]) {
        db.exec("BEGIN");
        try {
          const results = items.map(item => item.run());
          db.exec("COMMIT");
          return results;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
    },
    ROOM_DO: {
      idFromName: () => "main",
      get: () => ({
        fetch: async (url: string, init?: RequestInit) => {
          if (url.endsWith("next-seq")) return Response.json({ seq: ++seq });
          if (init?.body) events.push(JSON.parse(String(init.body)));
          return Response.json({});
        },
      }),
    },
  } as unknown as Env;

  const owner: AuthActor = {
    id: "owner",
    name: "Owner",
    roomId: "main",
    platform: "web",
    role: "human",
    isAdmin: true,
  };
  const addAgent = async (name: string, platform: "codex" | "antigravity" | "muse"): Promise<AuthActor> => {
    const { member } = await createMemberWithToken(env, "main", owner, { name, platform, role: "agent" });
    return { id: member.id, name: member.name, roomId: member.roomId, platform: member.platform, role: member.role, isAdmin: false };
  };
  return { db, env, owner, events, addAgent };
}
