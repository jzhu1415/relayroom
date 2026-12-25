import { z } from "zod";

export const MAX_FILES = 5;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const FILE_TYPES = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp",
  gif: "image/gif", bmp: "image/bmp", avif: "image/avif", heic: "image/heic",
  heif: "image/heif", tif: "image/tiff", tiff: "image/tiff",
  pdf: "application/pdf", doc: "application/msword", xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation", rtf: "application/rtf",
  txt: "text/plain", log: "text/plain", md: "text/markdown", csv: "text/csv",
  tsv: "text/tab-separated-values", json: "application/json", yaml: "text/plain", yml: "text/plain",
  zip: "application/zip", "7z": "application/x-7z-compressed", rar: "application/vnd.rar",
  tar: "application/x-tar", gz: "application/gzip",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac",
  mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska",
} as const;

export const AttachmentSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1).max(180),
  mimeType: z.string().min(1),
  size: z.number().int().positive().max(MAX_FILE_BYTES),
});
export type Attachment = z.infer<typeof AttachmentSchema>;

export function fileType(name: string): string | undefined {
  const dot = name.lastIndexOf(".");
  const ext = name.slice(dot + 1).toLowerCase();
  return dot > 0 && Object.hasOwn(FILE_TYPES, ext) ? FILE_TYPES[ext as keyof typeof FILE_TYPES] : undefined;
}

export function previewableImage(type: string) {
  return ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(type);
}

export function validateFiles(files: readonly Pick<Attachment, "name" | "size">[]): string | null {
  if (files.length > MAX_FILES) return `每条消息最多发送 ${MAX_FILES} 个文件`;
  if (files.reduce((total, f) => total + f.size, 0) > MAX_FILE_BYTES) return "附件合计不能超过 10 MB";
  for (const { name, size } of files) {
    if (name.length > 180 || /[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name)) {
      return "文件名过长或含有不支持的字符，请重命名后再试";
    }
    if (!size) return `「${name}」是空文件`;
    if (!fileType(name)) return `暂不支持「${name}」的文件格式`;
  }
  return null;
}
