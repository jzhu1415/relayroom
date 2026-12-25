import { z } from "zod";
import {
  AttachmentSchema, MAX_FILES, MAX_FILE_BYTES, PostMessageInputSchema, fileType,
  previewableImage, validateFiles, type Attachment, type PostMessageInput,
} from "@relayroom/shared";
import type { Env } from "../types.js";
import { ServiceError } from "./common.js";

const fileList = AttachmentSchema.array().max(MAX_FILES);
const captionSchema = PostMessageInputSchema.extend({ content: z.string().trim().max(16000).default("") });

export function parseAttachments(json: string): Attachment[] | undefined {
  if (!json || json === "[]") return undefined;
  return fileList.parse(JSON.parse(json));
}

export async function multipartMessage(request: Request): Promise<PostMessageInput & { files: File[] }> {
  const form = await request.formData().catch(() => null);
  if (!form) throw new ServiceError(400, "invalid_form", "无法读取附件，请重新选择");
  const files = form.getAll("files");
  if (!files.length || !files.every((file): file is File => file instanceof File)) {
    throw new ServiceError(400, "missing_files", "请选择要发送的文件");
  }
  let payload: unknown;
  try {
    payload = form.has("payload") ? JSON.parse(String(form.get("payload"))) : { content: form.get("content") ?? "" };
  } catch {
    throw new ServiceError(400, "invalid_payload", "消息格式错误");
  }
  const parsed = captionSchema.safeParse(payload);
  if (!parsed.success) throw new ServiceError(400, "invalid_payload", "请检查消息内容或接龙设置");
  return { ...parsed.data, files };
}

// Browser-declared MIME types are not trustworthy. Only allow inline previews
// for known raster formats whose headers match the filename.
function matchesHeader(type: string, data: Uint8Array) {
  const ascii = String.fromCharCode(...data);
  switch (type) {
    case "image/png": return ascii.startsWith("\x89PNG\r\n\x1a\n") && ascii.slice(12, 16) === "IHDR";
    case "image/jpeg": return ascii.startsWith("\xff\xd8\xff");
    case "image/gif": return /^GIF8[79]a/.test(ascii);
    case "image/webp": return ascii.startsWith("RIFF") && ascii.slice(8, 12) === "WEBP";
    case "application/pdf": return ascii.startsWith("%PDF-");
    default: return true;
  }
}

export async function saveAttachments(env: Env, roomId: string, messageId: string, files: File[]) {
  const error = validateFiles(files);
  if (error) {
    const tooLarge = files.reduce((sum, f) => sum + f.size, 0) > MAX_FILE_BYTES;
    throw new ServiceError(tooLarge ? 413 : 400, "invalid_file", error);
  }
  const metadata = await Promise.all(files.map(async file => {
    const mimeType = fileType(file.name)!;
    if (previewableImage(mimeType) || mimeType === "application/pdf") {
      const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
      if (!matchesHeader(mimeType, bytes)) {
        throw new ServiceError(415, "wrong_type", `「${file.name}」的内容与扩展名不符`);
      }
    }
    return { id: crypto.randomUUID(), name: file.name, size: file.size, mimeType };
  }));
  await Promise.all(metadata.map(async ({ id }, index) => {
    const query = new URLSearchParams({ room: roomId, message: messageId, file: id });
    const stub = env.ATTACHMENTS.get(env.ATTACHMENTS.idFromName(id));
    const result = await stub.fetch(`https://file/store?${query}`, { method: "PUT", body: files[index]! });
    if (!result.ok) throw new ServiceError(503, "storage_error", "文件保存失败，请重试");
  }));
  return metadata;
}

export async function getAttachment(env: Env, roomId: string, messageId: string, fileId: string) {
  const row = await env.DB.prepare(
    "SELECT attachments_json FROM messages WHERE room_id = ?1 AND id = ?2",
  ).bind(roomId, messageId).first<{ attachments_json: string }>();
  const file = row && parseAttachments(row.attachments_json)?.find(f => f.id === fileId);
  if (!file) throw new ServiceError(404, "not_found", "附件不存在或不可访问");
  const stub = env.ATTACHMENTS.get(env.ATTACHMENTS.idFromName(file.id));
  const result = await stub.fetch("https://file/content");
  if (!result.ok || !result.body) throw new ServiceError(503, "storage_error", "附件暂时无法读取");
  return { file, result };
}

export async function downloadAttachment(env: Env, roomId: string, messageId: string, fileId: string) {
  const { file, result } = await getAttachment(env, roomId, messageId, fileId);
  const name = encodeURIComponent(file.name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16));
  return new Response(result.body, {
    headers: {
      "Content-Type": file.mimeType,
      "Content-Disposition": `attachment; filename*=UTF-8''${name}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
