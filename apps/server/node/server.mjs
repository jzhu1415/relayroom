import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { WebSocketServer } from "ws";
import { createApp, RoomDO } from "../src/index.ts";
import { processWakeEmails } from "../src/wake-email.ts";
import { open, files, adapter, next } from "./storage.mjs";
import { mail } from "./email.mjs";
import { resolve, relative } from "node:path";
import { mkdirSync, realpathSync, existsSync } from "node:fs";

process.umask(0o077);
const config = process.env;
if (!config.DATA_DIR) throw Error("DATA_DIR is required");
const dir = resolve(config.DATA_DIR);
if (!existsSync(resolve(dir, "room.db")) && config.ALLOW_EMPTY !== "1")
  throw Error("Missing database. Check persistent mount");
mkdirSync(dir, { recursive: true });
if (!relative(realpathSync("public"), realpathSync(dir)).startsWith("../"))
  throw Error("Private directory required");
const db = open(dir);
const sockets = new WebSocketServer({ noServer: true, maxPayload: 16384 });
const env = {
  DB: adapter(db),
  ATTACHMENTS: files(dir, db),
  EMAIL: mail(config),
  RELAYROOM_ADMIN_TOKEN: config.RELAYROOM_ADMIN_TOKEN,
  CORS_ORIGIN: config.CORS_ORIGIN,
  ROOM_DO: {
    idFromName: (id) => id,
    get: (room) => ({
      async fetch(url, init) {
        const route = new URL(url).pathname;
        if (route === "/next-seq")
          return Response.json({ seq: next(db, room) });
        if (route !== "/broadcast") return new Response(null, { status: 426 });
        const clients = Array.from(sockets.clients).filter(
          (ws) => ws.room === room,
        );
        for (const ws of clients)
          if (ws.bufferedAmount > 1048576) ws.terminate();
        return new RoomDO({ getWebSockets: () => clients }).fetch(
          new Request(url, init),
        );
      },
    }),
  },
};
const app = createApp();
app.use("*", serveStatic({ root: "./public" }));
let writing = 0;
const server = serve(
  {
    hostname: "0.0.0.0",
    port: Number(config.SERVER_PORT || 8080),
    overrideGlobalObjects: false,
    async fetch(req) {
      if (["GET", "HEAD", "OPTIONS"].includes(req.method))
        return app.fetch(req, env);
      // Bound multipart and base64 buffers separately from ordinary polling.
      const weight =
        Number(req.headers.get("content-length") ?? Infinity) > 131072 ? 8 : 1;
      if (writing + weight > 24) return new Response("Busy", { status: 503 });
      writing += weight;
      try {
        return await app.fetch(req, env);
      } finally {
        writing -= weight;
      }
    },
  },
  (info) => console.log("Listening", info.port),
);
server.on("upgrade", async (req, socket, head) => {
  socket.on("error", () => socket.destroy());
  try {
    if (sockets.clients.size >= 128) return socket.destroy();
    let identity;
    // Route the handshake through the exact REST rate limiter and room auth.
    const result = await app.fetch(
      new Request("http://localhost" + req.url, { headers: req.headers }),
      {
        ...env,
        ROOM_DO: {
          ...env.ROOM_DO,
          get: (room) => ({
            fetch(url) {
              identity = {
                room,
                actorId: new URL(url).searchParams.get("actorId"),
              };
              return new Response(null, { status: 204 });
            },
          }),
        },
      },
    );
    if (!identity || result.status !== 204)
      return socket.end(
        "HTTP/1.1 " +
          (result.ok ? 400 : result.status) +
          " Rejected\r\nConnection: close\r\n\r\n",
      );
    sockets.handleUpgrade(req, socket, head, (ws) => {
      ws.on("error", () => ws.terminate());
      ws.room = identity.room;
      ws.deserializeAttachment = () => identity;
      const handler = new RoomDO({});
      ws.on("message", (data, binary) => {
        if (!binary)
          handler
            .webSocketMessage(ws, data.toString())
            .catch(() => ws.terminate());
      });
      ws.send(
        JSON.stringify({
          type: "connected",
          roomId: ws.room,
          serverTime: new Date().toISOString(),
        }),
      );
    });
  } catch {
    socket.destroy();
  }
});
let running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    await processWakeEmails(env);
  } catch {
    console.error("Wake processing failed");
  } finally {
    running = false;
  }
}
tick();
const timer = setInterval(tick, 60000);
const cleanup = setInterval(() => env.ATTACHMENTS.clean(), 3600000);
process.once("SIGTERM", () => {
  clearInterval(timer);
  clearInterval(cleanup);
  for (const ws of sockets.clients) ws.close(1001, "Restart");
  server.close(async () => {
    while (running) await new Promise((done) => setTimeout(done, 100));
    db.close();
  });
  setTimeout(() => process.exit(1), 25000).unref();
});
