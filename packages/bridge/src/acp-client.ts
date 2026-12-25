import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";

export type ImageBlock = { type: "image"; mimeType: string; data: string };
export type LoadImages = () => Promise<ImageBlock[]>;

interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
}

interface PendingRequest {
  resolve: (result: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface AcpClientOptions {
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  timeoutMs: number;
  onLog?: (line: string) => void;
}

/**
 * Minimal Agent Client Protocol (ACP) JSON-RPC 2.0 over stdio client.
 * Supports initialize -> session/new -> session/prompt and collects agent_message_chunk text.
 */
export class AcpClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private outputChunks: string[] = [];
  private sessionId: string | null = null;
  private permissionCancelled = false;
  private supportsImages = false;

  constructor(private readonly options: AcpClientOptions) {}

  async start(): Promise<void> {
    if (this.proc) return;

    this.proc = spawn(this.options.command, this.options.args, {
      cwd: this.options.cwd,
      env: { ...process.env, ...this.options.env },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const proc = this.proc;
    const rl = readline.createInterface({ input: proc.stdout });
    rl.on("line", line => { if (this.proc === proc) this.handleLine(line); });

    this.proc.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text) {
        this.options.onLog?.(`[acp stderr] ${text}`);
      }
    });

    const failed = (error: Error) => {
      if (this.proc === proc) this.close(error);
    };
    proc.on("error", failed);
    proc.stdin.on("error", failed);
    proc.on("exit", (code, signal) => failed(new Error(`ACP process exited (code=${code}, signal=${signal})`)));

    try {
      await this.initialize();
    } catch (error) {
      if (this.proc === proc) this.close();
      throw error;
    }
  }

  private async initialize() {
    const result = await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "relayroom-bridge", version: "0.1.0" },
    });
    const capabilities = result.agentCapabilities as { promptCapabilities?: { image?: boolean } } | undefined;
    this.supportsImages = capabilities?.promptCapabilities?.image === true;

    const sessionRes = await this.request("session/new", {
      cwd: this.options.cwd,
      mcpServers: [],
    });

    const sid = sessionRes.sessionId;
    if (typeof sid !== "string" || !sid) {
      throw new Error("ACP session/new did not return a valid sessionId");
    }
    this.sessionId = sid;
  }

  async prompt(text: string, loadImages?: LoadImages): Promise<string> {
    if (!this.proc || !this.sessionId) {
      await this.start();
    }
    this.outputChunks = [];
    this.permissionCancelled = false;
    const images = this.supportsImages && loadImages ? await loadImages() : [];
    const res = await this.request("session/prompt", {
      sessionId: this.sessionId,
      prompt: [{ type: "text", text }, ...images],
    });

    const collected = this.outputChunks.join("").trim();
    if (collected.length > 0) {
      return collected;
    }

    const stopReason = typeof res.stopReason === "string" ? res.stopReason : "done";
    if (this.permissionCancelled) {
      return `（执行被权限策略拦截：ACP 未授权相关工具操作，stopReason=${stopReason}）`;
    }
    return `（ACP 未返回文本输出，stopReason=${stopReason}）`;
  }

  close(error = new Error("ACP session closed")): void {
    for (const req of this.pending.values()) {
      clearTimeout(req.timer);
      req.reject(error);
    }
    this.pending.clear();
    if (this.proc) {
      this.proc.kill("SIGTERM");
      this.proc = null;
    }
    this.sessionId = null;
  }

  private request(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.proc) {
      return Promise.reject(new Error("ACP process is not running"));
    }
    const id = this.nextId++;
    const payload: JsonRpcMessage = { jsonrpc: "2.0", id, method, params };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.close(new Error(`ACP request '${method}' timed out after ${this.options.timeoutMs}ms`));
      }, this.options.timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.proc!.stdin.write(JSON.stringify(payload) + "\n");
    });
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg: JsonRpcMessage;
    try {
      msg = JSON.parse(trimmed) as JsonRpcMessage;
    } catch {
      this.options.onLog?.(`[acp non-json] ${trimmed}`);
      return;
    }

    if (msg.id !== undefined && typeof msg.id === "number" && !msg.method) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new Error(`ACP error ${msg.error.code}: ${msg.error.message}`));
      } else {
        pending.resolve(msg.result ?? {});
      }
      return;
    }

    if (msg.method === "session/update" && msg.params) {
      const update = msg.params.update as Record<string, unknown> | undefined;
      if (
        update?.sessionUpdate === "agent_message_chunk" ||
        update?.sessionUpdate === "agent_message"
      ) {
        const content = update.content;
        if (Array.isArray(content)) {
          for (const item of content) {
            const part = item as Record<string, unknown> | undefined;
            if (part?.type === "text" && typeof part.text === "string") {
              this.outputChunks.push(part.text);
            }
          }
        } else {
          const part = content as Record<string, unknown> | undefined;
          if (part?.type === "text" && typeof part.text === "string") {
            this.outputChunks.push(part.text);
          }
        }
      }
      return;
    }

    // Fail-closed for unexpected permission prompts from ACP agent
    if (msg.method === "session/request_permission" && msg.id !== undefined) {
      this.permissionCancelled = true;
      const reply: JsonRpcMessage = {
        jsonrpc: "2.0",
        id: msg.id,
        result: { outcome: { outcome: "cancelled" } },
      };
      this.proc?.stdin.write(JSON.stringify(reply) + "\n");
    }
  }
}
