import { useEffect, useMemo, useRef, useState } from "react";
import { splitMessageMentions, type Member, type Message, type ReadReceipt } from "@relayroom/shared";
import { CloseIcon, SendIcon } from "./Icons";
import { MemberAvatar, resolveMemberAvatar } from "./MemberAvatar";

const date = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", weekday: "short" });
const time = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" });

export function Chat({ messages, members, actorId, readReceipts, draft, setDraft, sending,
  onSend, reply, setReply, onMention, inputRef }: {
  messages: Message[];
  members: Map<string, Member>;
  actorId: string | null;
  readReceipts: ReadReceipt[];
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
  const [below, setBelow] = useState(false);
  const [picker, setPicker] = useState(false);
  const messageById = useMemo(() => new Map(messages.map(m => [m.id, m])), [messages]);
  const names = useMemo(() => new Set([...members.values()].map(m => m.name.toLowerCase())), [members]);
  const latest = messages.at(-1);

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

  return <>
    <section ref={list} className="messages" aria-label="群聊记录" onScroll={e => {
      const el = e.currentTarget;
      follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 60;
      if (follow.current) setBelow(false);
    }}>
      {!messages.length ? <div className="empty-state-card">
        <img src="/wire.svg" width="256" height="136" alt="" />
        <h2 className="empty-state-title">{actorId ? "发起第一段对话" : "正在加入房间…"}</h2>
        {actorId && <p>输入 @ 提及成员，或直接发送群消息。</p>}
      </div> : messages.map((m, index) => {
        const isSelf = m.senderId === actorId;
        const member = members.get(m.senderId);
        const original = m.replyToId ? messageById.get(m.replyToId) : null;
        const readers = readReceipts.filter(r => r.memberId !== m.senderId && r.lastReadSeq >= m.seq);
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
                {m.replyToId && <div className="quote">{original ? `${original.senderName} · ${original.content}` : "回复了更早的消息"}</div>}
                {splitMessageMentions(m.content, names).map((part, i) => part.isMention
                  ? <span className="mention" key={i}>{part.text}</span> : part.text)}
              </div>
              <footer className="msg-footer">
                {isSelf && <span title={readers.map(r => r.memberName).join("、")}>{readers.length ? `${readers.length} 人已读` : "未读"}</span>}
                <button disabled={sending} onClick={() => { setReply(m); inputRef.current?.focus(); }}>回复</button>
              </footer>
            </div>
          </article>
        </div>;
      })}
    </section>
    <footer className="composer">
      {below && <button className="to-latest btn btn-secondary" onClick={scrollDown}>查看新消息 ↓</button>}
      <div className="composer-inner">
        {reply && <div className="reply-row"><div className="quote">{reply.senderName} · {reply.content}</div>
          <button className="icon-btn" aria-label="取消回复" onClick={() => setReply(null)}><CloseIcon /></button></div>}
        <textarea ref={inputRef} aria-label="群聊消息" value={draft} rows={2} maxLength={16000}
          placeholder="写一条消息…" disabled={sending || !actorId}
          onChange={e => {
            setDraft(e.target.value);
            setPicker(/(^|\s)@$/.test(e.target.value));
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") setPicker(false);
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              setPicker(false);
              void onSend();
            }
          }} />
        <div className="composer-actions">
          <button className="icon-btn at-btn" aria-label="提及成员" aria-expanded={picker} onClick={() => setPicker(!picker)}>@</button>
          {picker && <div className="picker" onKeyDown={e => {
            if (e.key === "Escape") { setPicker(false); inputRef.current?.focus(); }
          }}>
            {["所有人", ...Array.from(members.values(), m => m.name)].map((name, i) =>
              <button key={i} onClick={() => { onMention(name); setPicker(false); }}>@{name}</button>)}
          </div>}
          <small>Enter 发送　Shift + Enter 换行</small>
          <button className="btn send" disabled={sending || !actorId || !draft.trim()} onClick={() => { setPicker(false); void onSend(); }}>
            <SendIcon />{sending ? "发送中…" : "发送"}
          </button>
        </div>
      </div>
    </footer>
  </>;
}
