import { Buffer } from "node:buffer";
import { z } from "zod";
import { MAX_FILES, PostMessageInputSchema, previewableImage } from "@relayroom/shared";
import { getAttachment } from "./services/attachments.js";
import { ServiceError } from "./services/common.js";
import type { Env } from "./types.js";

const MAX_MCP_BYTES = 4 * 1024 * 1024;
const MAX_BASE64 = 4 * Math.ceil(MAX_MCP_BYTES / 3);

export const messageFields = {
  content: { type: "string", maxLength: 16000, description: "Use an empty string only when attaching files." },
  files: {
    type: "array", minItems: 1, maxItems: MAX_FILES,
    description: "Optional files, 4 MB combined. Use actual base64 file data without a data URL prefix.",
    items: {
      type: "object", required: ["name", "data"], additionalProperties: false,
      properties: {
        name: { type: "string", minLength: 1, maxLength: 180 },
        data: { type: "string", minLength: 1, maxLength: MAX_BASE64 },
      },
    },
  },
};

const mcpMessage = PostMessageInputSchema.omit({ senderName: true }).extend({
  content: z.string().trim().max(16000),
  files: z.array(z.object({
    name: z.string().min(1).max(180),
    data: z.string().min(1).max(MAX_BASE64),
  })).min(1).max(MAX_FILES).optional(),
});
const mcpReply = mcpMessage.pick({ content: true, files: true }).extend({ replyToId: z.string().trim().min(1) });

export function parseMcpMessage(args: unknown, inboxOnly: boolean) {
  const { files, ...payload } = (inboxOnly ? mcpReply : mcpMessage).parse(args);
  if (!files) return PostMessageInputSchema.parse(payload);
  let total = 0;
  const decoded = files.map(({ name, data }) => {
    const bytes = Buffer.from(data, "base64");
    if (!bytes.length || bytes.toString("base64") !== data) {
      throw new ServiceError(400, "invalid_file", "Expected base64 file data");
    }
    total += bytes.length;
    if (total > MAX_MCP_BYTES) throw new ServiceError(413, "too_large", "MCP uploads are limited to 4 MB");
    return new File([bytes], name);
  });
  return { ...payload, files: decoded };
}

export async function readMcpFile(env: Env, roomId: string, args: unknown) {
  const { messageId, fileId } = z.object({
    messageId: z.string().min(1).max(128), fileId: z.string().uuid(),
  }).parse(args);
  const { file, result } = await getAttachment(env, roomId, messageId, fileId);
  const { mimeType, size } = file;
  const text = mimeType.startsWith("text/") || mimeType === "application/json";
  if (size > (text ? 256 * 1024 : MAX_MCP_BYTES)) {
    await result.body?.cancel();
    throw new ServiceError(413, "too_large", "File exceeds MCP size limit. Download it in RelayRoom.");
  }
  const bytes = Buffer.from(await result.arrayBuffer());
  if (text) return { type: "text", text: bytes.toString("utf8") };
  if (previewableImage(mimeType)) return { type: "image", mimeType, data: bytes.toString("base64") };
  return { type: "resource", resource: {
    uri: `relayroom://attachment/${fileId}`, mimeType, blob: bytes.toString("base64"),
  } };
}
