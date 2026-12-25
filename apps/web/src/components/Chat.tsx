import { memo, useEffect, useMemo, useRef, useState } from "react";
import { FILE_TYPES, validateFiles, splitMessageMentions, type Member, type Message, type ReadReceipt, type Relay } from "@relayroom/shared";
import type { ThinkingAgent } from "../lib/agentActivity";
import { MessageFile, PendingFiles } from "./Attachments";
import { CloseIcon, PaperclipIcon, SendIcon } from "./Icons";
import { MemberAvatar, resolveMemberAvatar } from "./MemberAvatar";

const acceptFiles = Object.keys(FILE_TYPES).map(ext => "." + ext).join(",");
function summary(message: Message) {
  return message.content || message.attachments?.map(f => f.name).join("、") || "附件";
}

const date = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "short" });
const time = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" });

function ThinkingBubble({ member, step }: ThinkingAgent) {
  return (
    <div className="msg-row thinking-row">
      <MemberAvatar name={member.name} avatarUrl={resolveMemberAvatar(member)} size="lg" role={member.role} />
      <div className="msg-body">
        <div className="msg-header">
          <strong>{member.name}</strong>
          <span className="platform">{member.platform === "mcp" ? "MCP" : member.platform}</span>
          {step && <span className="thinking-step">接龙 · 第 {step} 位</span>}
          <span className="thinking-label">思考中<span className="thinking-dots" aria-hidden="true"><i /><i /><i /></span></span>
        </div>
        <div className="msg-bubble">已收到问题，正在组织思路…</div>
      </div>
    </div>
  );
}

export function Chat({ files, setFiles, token, thinking, messages, members, actorId, readReceipts, relays, relayOrder, setRelayOrder,
  onCancelRelay, draft, setDraft, sending, onSend, reply, setReply, onMention, inputRef }: {
  files: File[];
  setFiles: (files: File[]) => void;
  token: string;
  thinking: ThinkingAgent[];
  messages: Message[];
  members: Map<string, Member>;
  actorId: string | null;
  readReceipts: ReadReceipt[];
  relays: Relay[];
  relayOrder: string[];
  setRelayOrder: React.Dispatch<React.SetStateAction<string[]>>;
  onCancelRelay: (relayId: string) => Promise<void>;
  draft: string;
  setDraft: (draft: string) => void;
  sending: boolean;
  onSend: () => Promise<void>;
  reply: Message | null;
  setReply: (msg: Message | null) => void;
  onMention: (name: string) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const list = useRef<HTMLElement>(null);
  const follow = useRef(true);
  const input = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState("");
  const [dragging, setDragging] = useState(false);
  function addFiles(selected: FileList | null) {
    if (!selected?.length || sending || !actorId) return;
    const next = [...files, ...selected];
    const error = validateFiles(next);
    setFileError(error ?? "");
    if (!error) {
      setFiles(next);
      inputRef.current?.focus();
    }
  }

  const dropHandlers = {
    onDragOver(e: React.DragEvent) {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = sending || !actorId ? "none" : "copy";
      setDragging(!sending && !!actorId);
    },
    onDragLeave(e: React.DragEvent) {
      if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragging(false);
    },
    onDrop(e: React.DragEvent) {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setDragging(false);
      addFiles(e.dataTransfer.files);
    },
  };
  const [below, setBelow] = useState(false);
  const [picker, setPicker] = useState(false);
  const [showRelayPicker, setShowRelayPicker] = useState(false);
  const agents = useMemo(() => [...members.values()].filter(m => m.role === "agent"), [members]);
  const latest = messages.at(-1);

  useEffect(() => { if (sending) setFileError(""); }, [sending]);

  const toggleRelayAgent = (memberId: string) => {
    setRelayOrder(prev => prev.includes(memberId)
      ? prev.filter(id => id !== memberId)
      : prev.length < 10 ? [...prev, memberId] : prev);
  };

  const scrollDown = () => {
    const node = list.current;
    if (node) node.scrollTop = node.scrollHeight;
    follow.current = true;
    setBelow(false);
  };
  useEffect(() => {
    if (follow.current || latest?.senderId === actorId) scrollDown();
    else setBelow(true);
  }, [latest?.id, actorId]);

  useEffect(() => {
    if (follow.current) scrollDown();
  }, [thinking.length, files.length, fileError]);

  return <>
    <section {...dropHandlers} ref={list} className="messages" aria-label="群聊记录" onScroll={e => {
      const el = e.currentTarget;
      follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 60;
      if (follow.current) setBelow(false);
    }}>
      {!messages.length ? <div className="empty-state-card">
        <img src="/wire.svg" width="256" height="136" alt="" />
        <h2 className="empty-state-title">{actorId ? "发起第一段对话" : "正在加入房间…"}</h2>
        {actorId && <p>输入 @ 提及成员，或直接发送群消息。</p>}
      </div> : <History messages={messages} actorId={actorId} members={members}
        token={token} readReceipts={readReceipts} sending={sending} setReply={setReply} inputRef={inputRef} />}
      <div className="message-entry thinking-list" role="status" aria-label="等待回复" aria-atomic="false">
        {thinking.map(agent => <ThinkingBubble key={agent.member.id} {...agent} />)}
      </div>
    </section>
    <footer {...dropHandlers} className={`composer${dragging ? " drop-target" : ""}`}>
      {below && <button className="to-latest btn btn-secondary" onClick={scrollDown}>查看新消息 ↓</button>}
      <div className="composer-inner">
        {relays.length > 0 && <div className="relay-status-list" role="status">
          {relays.map(r => (
            <div className="relay-status-row" key={r.id}>
              <span className="relay-badge">接龙中</span>
              <span className="relay-steps">
                {r.participants.map((p, idx) => (
                  <span key={p.memberId} className={idx < r.currentIndex ? "done" : idx === r.currentIndex ? "current" : ""}>
                    {idx > 0 ? " → " : ""}{idx + 1}. {p.memberName}{idx < r.currentIndex ? " ✓" : idx === r.currentIndex ? " ·" : ""}
                  </span>
                ))}
              </span>
              <button type="button" className="text-action" onClick={() => void onCancelRelay(r.id)}>停止</button>
            </div>
          ))}
        </div>}
        {reply && <div className="reply-row"><div className="quote">{reply.senderName} · {summary(reply)}</div>
          <button className="icon-btn" disabled={sending} aria-label="取消回复" onClick={() => setReply(null)}><CloseIcon /></button></div>}
        {(showRelayPicker || relayOrder.length > 0) && agents.length >= 2 && (
          <div className="relay-picker" aria-label="接龙顺序">
            <span className="relay-picker-label">接龙顺序</span>
            {agents.map(a => {
              const idx = relayOrder.indexOf(a.id);
              return (
                <button
                  type="button"
                  key={a.id}
                  disabled={sending} className={`relay-chip ${idx >= 0 ? "selected" : ""}`}
                  onClick={() => toggleRelayAgent(a.id)}
                >
                  {idx >= 0 && <span className="relay-step-num">{idx + 1}</span>}
                  {a.name}
                </button>
              );
            })}
            {relayOrder.length === 1 && <small className="relay-hint">再选 1 个 agent 即可接龙</small>}
            {relayOrder.length > 0 && (
              <button type="button" disabled={sending} className="text-action" onClick={() => setRelayOrder([])}>清空</button>
            )}
          </div>
        )}
        {!!files.length && <PendingFiles files={files} sending={sending} remove={index => {
          setFiles(files.filter((_, i) => i !== index));
          setFileError("");
        }} />}
        {fileError && <div className="file-error" role="alert">{fileError}
          <button className="icon-btn" aria-label="关闭附件提示" onClick={() => setFileError("")}><CloseIcon /></button>
        </div>}
        <textarea ref={inputRef} aria-label="群聊消息" value={draft} rows={2} maxLength={16000}
          placeholder={relayOrder.length >= 2 ? "输入接龙话题，将按顺序逐个唤起 agent 回答…" : files.length ? "添加说明（可选）…" : "写一条消息，或粘贴、拖入文件…"} disabled={sending || !actorId}
          onPaste={e => {
            if (!e.clipboardData.files.length) return;
            e.preventDefault();
            addFiles(e.clipboardData.files);
          }}
          onChange={e => {
            setDraft(e.target.value);
            setPicker(/(^|\s)@$/.test(e.target.value));
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") { setPicker(false); setShowRelayPicker(false); }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              setPicker(false);
              void onSend();
            }
          }} />
        <div className="composer-actions">
          <input ref={input} type="file" multiple hidden accept={acceptFiles} onChange={e => {
            addFiles(e.currentTarget.files);
            e.currentTarget.value = "";
          }} />
          <button type="button" className="icon-btn" disabled={sending || !actorId} aria-label="添加附件"
            title="添加附件 · 最多 5 个，合计 10 MB" onClick={() => input.current?.click()}><PaperclipIcon /></button>
          <button disabled={sending} className="icon-btn at-btn" aria-label="提及成员" aria-expanded={picker} onClick={() => setPicker(!picker)}>@</button>
          {agents.length >= 2 && (
            <button
              type="button"
              disabled={sending} className={`relay-toggle ${showRelayPicker || relayOrder.length > 0 ? "active" : ""}`}
              aria-pressed={showRelayPicker || relayOrder.length > 0}
              onClick={() => setShowRelayPicker(v => !v)}
            >
              接龙{relayOrder.length >= 2 ? ` (${relayOrder.length})` : ""}
            </button>
          )}
          {picker && <div className="picker" onKeyDown={e => {
            if (e.key === "Escape") { setPicker(false); inputRef.current?.focus(); }
          }}>
            {["所有人", ...Array.from(members.values(), m => m.name)].map((name, i) =>
              <button key={i} onClick={() => { onMention(name); setPicker(false); }}>@{name}</button>)}
          </div>}
          <small>Enter 发送　Shift + Enter 换行</small>
          <button className="btn send" disabled={sending || !actorId || (!draft.trim() && !files.length) || relayOrder.length === 1} onClick={() => { setPicker(false); void onSend(); }}>
            <SendIcon />{sending ? "发送中…" : relayOrder.length >= 2 ? "发起接龙" : "发送"}
          </button>
        </div>
      </div>
    </footer>
  </>;
}

const History = memo(function History({
  messages, actorId, members, token, readReceipts, sending, setReply, inputRef,
}: Pick<React.ComponentProps<typeof Chat>, "messages" | "actorId" | "members" | "token" | "readReceipts" | "sending" | "setReply" | "inputRef">) {
  const messageById = useMemo(() => new Map(messages.map(m => [m.id, m])), [messages]);
  const names = useMemo(() => new Set([...members.values()].map(m => m.name.toLowerCase())), [members]);
  return messages.map((m, index) => {
    const isSelf = m.senderId === actorId;
    const member = members.get(m.senderId);
    const original = m.replyToId ? messageById.get(m.replyToId) : null;
    const readers = isSelf ? readReceipts.filter(r => r.memberId !== m.senderId && r.lastReadSeq >= m.seq) : [];
    const day = new Date(m.createdAt);
    const showDate = index === 0 || day.toDateString() !== new Date(messages[index - 1]!.createdAt).toDateString();
    return <div key={m.id} className="message-entry">
      {showDate && <div className="day-label">{date.format(day)}</div>}
      <article className={`msg-row ${isSelf ? "self" : ""}`}>
        <MemberAvatar name={m.senderName} avatarUrl={resolveMemberAvatar(member)} size="lg" role={m.senderRole} />
        <div className="msg-body">
          <header className="msg-header">
            <strong>{isSelf ? "我" : m.senderName}</strong>
            {!isSelf && member?.platform && member.platform !== "web" && <span className="platform">{member.platform}</span>}
            <time dateTime={m.createdAt} title={`#${m.seq} · ${day.toLocaleString()}`}>{time.format(day)}</time>
          </header>
          <div className="msg-bubble">
            {m.replyToId && <div className="quote">{original ? `${original.senderName} · ${summary(original)}` : "回复了更早的消息"}</div>}
            {m.content && <span>{splitMessageMentions(m.content, names).map((part, i) => part.isMention
              ? <span className="mention" key={i}>{part.text}</span> : part.text)}</span>}
            {m.attachments?.map(file => <MessageFile key={file.id} file={file} message={m} token={token} />)}
          </div>
          <footer className="msg-footer">
            {isSelf && <span title={readers.map(r => r.memberName).join("、")}>{readers.length ? `${readers.length} 人已读` : "未读"}</span>}
            <button disabled={sending} onClick={() => { setReply(m); inputRef.current?.focus(); }}>回复</button>
          </footer>
        </div>
      </article>
    </div>;
  });
});
