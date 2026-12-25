import { DurableObject } from "cloudflare:workers";
import { WsClientEventSchema, type WsServerEvent } from "@relayroom/shared";
import type { Env } from "./types.js";

interface SocketAttachment {
  roomId: string;
  actorId: string;
  actorName: string;
}

export class RoomDO extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected WebSocket upgrade", { status: 426 });
      }

      const roomId = url.searchParams.get("roomId") ?? "main";
      const actorId = url.searchParams.get("actorId") ?? "owner";
      const actorName = url.searchParams.get("actorName") ?? "Owner";

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair) as [WebSocket, WebSocket];

      this.ctx.acceptWebSocket(server);
      const attachment: SocketAttachment = { roomId, actorId, actorName };
      server.serializeAttachment(attachment);

      const connectedEvent: WsServerEvent = {
        type: "connected",
        roomId,
        serverTime: new Date().toISOString(),
      };
      server.send(JSON.stringify(connectedEvent));

      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/next-seq" && request.method === "POST") {
      const seq = await this.ctx.storage.transaction(async (txn) => {
        const current = (await txn.get<number>("seq")) ?? 0;
        const next = current + 1;
        await txn.put("seq", next);
        return next;
      });
      return Response.json({ seq });
    }

    if (url.pathname === "/broadcast" && request.method === "POST") {
      const event = (await request.json()) as WsServerEvent;
      this.broadcast(event);
      return Response.json({
        ok: true,
        clients: this.ctx.getWebSockets().length,
      });
    }

    return new Response("Not found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") {
      return;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(message);
    } catch {
      const err: WsServerEvent = {
        type: "error",
        code: "invalid_json",
        message: "WebSocket message must be valid JSON",
      };
      ws.send(JSON.stringify(err));
      return;
    }

    const parsed = WsClientEventSchema.safeParse(parsedJson);
    if (!parsed.success) {
      const err: WsServerEvent = {
        type: "error",
        code: "invalid_event",
        message: "Unsupported WebSocket event payload",
      };
      ws.send(JSON.stringify(err));
      return;
    }

    if (parsed.data.type === "ping") {
      const pong: WsServerEvent = {
        type: "pong",
        ts: parsed.data.ts ?? Date.now(),
      };
      ws.send(JSON.stringify(pong));
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // Ignore close errors on already-closed sockets
    }
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // Ignore close errors
    }
  }

  private broadcast(event: WsServerEvent): void {
    const payload = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        if (event.type === "member.revoked" && ws.deserializeAttachment()?.actorId === event.memberId) {
          ws.close(4003, "Member revoked");
          continue;
        }
        if (ws.readyState === WebSocket.OPEN) ws.send(payload);
      } catch {
        // Ignore dead sockets; runtime cleans them up
      }
    }
  }
}
