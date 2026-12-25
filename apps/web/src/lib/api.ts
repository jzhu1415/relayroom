import type { Attachment, Message, PostMessageInput, QuotaSnapshot } from "@relayroom/shared";

export function roomUrl(roomId: string, path = ""): string {
  return `/api/rooms/${encodeURIComponent(roomId)}${path}`;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function apiJson<T>(
  url: string,
  token: string,
  options: {
    method?: string;
    body?: unknown;
    signal?: AbortSignal;
    fallbackError?: string;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };
  let body: string | FormData | undefined;
  if (options.body instanceof FormData) {
    body = options.body; // fetch supplies the multipart boundary
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  const res = await fetch(url, {
    method: options.method ?? "GET",
    headers,
    body,
    signal: options.signal,
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => ({}))) as { message?: string };
    throw new ApiError(
      res.status,
      errBody.message ?? options.fallbackError ?? `Request failed (${res.status})`,
    );
  }

  return (await res.json()) as T;
}

export function mergeMessages(prev: Message[], incoming: Message[]): Message[] {
  // Messages are immutable. Preserve object identity on POST/WS echoes and
  // reconnect so loaded previews don't restart their authenticated downloads.
  if (incoming.length === 1 && incoming[0]!.seq > (prev.at(-1)?.seq ?? -1)) return prev.concat(incoming);
  const seen = new Set(prev.map(m => m.id));
  const added = incoming.filter(m => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    return true;
  });
  if (!added.length) return prev;
  return prev.concat(added).sort((a, b) => a.seq - b.seq);
}

export function upsertQuota(prev: QuotaSnapshot[], next: QuotaSnapshot): QuotaSnapshot[] {
  const win = next.window ?? "default";
  const filtered = prev.filter(
    (q) =>
      !(
        q.memberId === next.memberId &&
        q.platform === next.platform &&
        (q.window ?? "default") === win
      ),
  );
  return [next, ...filtered];
}

export function messageBody(payload: PostMessageInput, files: File[]) {
  if (!files.length) return payload;
  const form = new FormData();
  form.set("payload", JSON.stringify(payload));
  for (const file of files) form.append("files", file);
  return form;
}

export async function fetchAttachment(message: Message, file: Attachment, token: string, signal?: AbortSignal) {
  const url = roomUrl(message.roomId, `/messages/${encodeURIComponent(message.id)}/files/${encodeURIComponent(file.id)}`);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` }, signal, redirect: "error",
  });
  if (!response.ok) throw new Error("文件暂时无法读取");
  const blob = await response.blob();
  if (blob.size !== file.size || blob.type !== file.mimeType) throw new Error("文件信息不匹配");
  return blob;
}
