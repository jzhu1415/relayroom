import { useEffect, useRef, useState } from "react";
import { fileType, previewableImage, type Attachment, type Message } from "@relayroom/shared";
import { fetchAttachment } from "../lib/api";
import { CloseIcon, DownloadIcon } from "./Icons";

function fileSize(bytes: number) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + " KB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

function FileInfo({ file }: { file: Pick<Attachment, "name" | "size"> }) {
  return <span className="file-info">
    <strong title={file.name} dir="auto">{file.name}</strong>
    <small>{fileSize(file.size)}</small>
  </span>;
}

function FileMark({ name }: { name: string }) {
  return <span aria-hidden="true" className="file-mark">{name.split(".").at(-1)?.toUpperCase()}</span>;
}

function LocalThumbnail({ file }: { file: File }) {
  const [src, setSrc] = useState("");
  useEffect(() => {
    // Never preview a user-provided MIME type as an active document.
    const url = URL.createObjectURL(file.slice(0, file.size, fileType(file.name)));
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src ? <img src={src} width="36" height="36" alt="" /> : null;
}

export function PendingFiles({ files, sending, remove }: {
  files: File[];
  sending: boolean;
  remove: (index: number) => void;
}) {
  return <ul className="pending-files" aria-label="待发送的文件">
    {files.map((file, index) => <li className="file-row" key={index + file.name}>
      {previewableImage(fileType(file.name) ?? "") ? <LocalThumbnail file={file} /> : <FileMark name={file.name} />}
      <FileInfo file={file} />
      <button className="icon-btn" disabled={sending} onClick={() => remove(index)} aria-label={`移除 ${file.name}`}><CloseIcon /></button>
    </li>)}
  </ul>;
}

export function MessageFile({ file, message, token }: {
  file: Attachment;
  message: Message;
  token: string;
}) {
  const image = previewableImage(file.mimeType);
  const card = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState("");
  const [previewFailed, setPreviewFailed] = useState(false);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [nearby, setNearby] = useState(false);

  useEffect(() => {
    if (!image || !card.current) return;
    const observer = new IntersectionObserver(([entry]) => setNearby(!!entry?.isIntersecting), { rootMargin: "350px" });
    observer.observe(card.current);
    return () => observer.disconnect();
  }, [image]);

  useEffect(() => {
    if (!nearby || !image) return;
    const controller = new AbortController();
    let url: string | undefined;
    setPreviewFailed(false);
    fetchAttachment(message, file, token, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setPreview(url);
    }).catch(() => {
      if (!controller.signal.aborted) setPreviewFailed(true);
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
      setPreview("");
    };
  }, [nearby, image, message, file, token]);

  async function download() {
    setBusy(true);
    setDownloadFailed(false);
    try {
      const url = preview || URL.createObjectURL(await fetchAttachment(message, file, token));
      const link = document.createElement("a");
      link.href = url;
      link.download = file.name;
      link.click();
      if (!preview) window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch {
      setDownloadFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return <div className="file-card" ref={card}>
    {image && !previewFailed && <button className="image-preview" disabled={!preview}
      aria-label={`放大查看 ${file.name}`} onClick={() => dialog.current?.showModal()}>
      {preview ? <img src={preview} alt={file.name} onError={() => setPreviewFailed(true)} /> : "正在加载图片…"}
    </button>}
    <button className="file-row" disabled={busy} onClick={download} aria-label={`下载 ${file.name}`}>
      {!image && <FileMark name={file.name} />}
      <FileInfo file={file} />
      {busy ? <small>下载中…</small> : <DownloadIcon />}
    </button>
    {downloadFailed
      ? <small role="alert" className="file-error">下载失败，点击文件重试</small>
      : previewFailed && <small className="file-error">无法预览，点击文件下载原图</small>}
    {preview && <dialog ref={dialog} className="file-dialog" aria-label={file.name}
      onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
      <div className="file-row">
        <FileInfo file={file} />
        <button className="icon-btn" aria-label="下载原图" onClick={download}><DownloadIcon /></button>
        <button className="icon-btn" aria-label="关闭预览" onClick={() => dialog.current?.close()}><CloseIcon /></button>
      </div>
      <img src={preview} alt={file.name} />
    </dialog>}
  </div>;
}
