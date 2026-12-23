#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { BridgeConfigSchema } from "./config.js";
import { RelayRoomBridge } from "./bridge.js";

function parseArgs(argv: string[]): { configPath: string } {
  let configPath = process.env.RELAYROOM_BRIDGE_CONFIG ?? "bridge.config.json";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === "-c" || arg === "--config") && argv[i + 1]) {
      configPath = argv[i + 1]!;
      i += 1;
    }
  }
  return { configPath };
}

async function main() {
  const { configPath } = parseArgs(process.argv.slice(2));
  const resolved = path.resolve(process.cwd(), configPath);

  let rawConfig: Record<string, unknown> = {};
  if (fs.existsSync(resolved)) {
    rawConfig = JSON.parse(fs.readFileSync(resolved, "utf8")) as Record<string, unknown>;
  }

  // Allow environment variable overrides
  const merged = {
    ...rawConfig,
    ...(process.env.RELAYROOM_SERVER_URL ? { serverUrl: process.env.RELAYROOM_SERVER_URL } : {}),
    ...(process.env.RELAYROOM_ROOM_ID ? { roomId: process.env.RELAYROOM_ROOM_ID } : {}),
    ...(process.env.RELAYROOM_TOKEN ? { token: process.env.RELAYROOM_TOKEN } : {}),
    ...(process.env.RELAYROOM_BRIDGE_MODE ? { mode: process.env.RELAYROOM_BRIDGE_MODE } : {}),
    ...(process.env.RELAYROOM_BRIDGE_COMMAND ? { command: process.env.RELAYROOM_BRIDGE_COMMAND } : {}),
  };

  const config = BridgeConfigSchema.parse(merged);
  const bridge = new RelayRoomBridge(config);

  const shutdown = () => {
    console.log("Shutting down RelayRoom Bridge...");
    bridge.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await bridge.start();
}

main().catch((err) => {
  console.error("RelayRoom Bridge failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
