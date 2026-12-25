import { spawn } from "node:child_process";
import { AcpClient, type LoadImages } from "./acp-client.js";
import type { BridgeConfig } from "./config.js";

export interface PromptRunner {
  runPrompt(prompt: string, loadImages?: LoadImages): Promise<string>;
  close(): void;
}

export function createRunner(
  config: BridgeConfig,
  onLog?: (line: string) => void,
): PromptRunner {
  const cwd = config.cwd ?? process.cwd();

  if (config.mode === "echo") {
    return {
      async runPrompt(prompt: string) {
        const preview = prompt.replace(/\s+/g, " ").slice(0, 120);
        return `[echo-bridge] 已收到指令：${preview}`;
      },
      close() {},
    };
  }

  if (config.mode === "command") {
    return {
      runPrompt(prompt: string) {
        return new Promise((resolve, reject) => {
          const child = spawn(config.command, config.args, {
            cwd,
            env: {
              ...process.env,
              ...config.env,
              RELAYROOM_PROMPT: prompt,
            },
            stdio: ["pipe", "pipe", "pipe"],
          });

          let stdout = "";
          let stderr = "";
          const timer = setTimeout(() => {
            child.kill("SIGTERM");
            reject(new Error(`Command timed out after ${config.promptTimeoutMs}ms`));
          }, config.promptTimeoutMs);

          child.stdout.on("data", (d: Buffer) => {
            stdout += d.toString("utf8");
          });
          child.stderr.on("data", (d: Buffer) => {
            stderr += d.toString("utf8");
          });
          child.on("error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
          child.on("close", (code) => {
            clearTimeout(timer);
            if (code !== 0) {
              reject(
                new Error(
                  `Command exited with ${code}: ${stderr.trim() || stdout.trim()}`,
                ),
              );
              return;
            }
            resolve(stdout.trim() || "(command completed with empty output)");
          });

          child.stdin.on("error", err => {
            clearTimeout(timer);
            child.kill("SIGTERM");
            reject(err);
          });
          child.stdin.end(prompt);
        });
      },
      close() {},
    };
  }

  const acp = new AcpClient({
    command: config.command,
    args: config.args,
    cwd,
    env: config.env,
    timeoutMs: config.promptTimeoutMs,
    onLog,
  });

  return {
    runPrompt: (prompt, loadImages) => acp.prompt(prompt, loadImages),
    close: () => acp.close(),
  };
}
