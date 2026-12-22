import { useCallback, useEffect, useRef, useState } from "react";
import type { Member, Message, WsServerEvent } from "@relayroom/shared";

type ConnectionState = "disconnected" | "connecting" | "connected";

const STORAGE_TOKEN_KEY = "relayroom_token";
const STORAGE_ROOM_KEY = "relayroom_room_id";

function renderContentWithMentions(content: string) {
  const parts = content.split(/(@[\p{L}\p{N}_-]{1,64})/gu);
  return parts.map((part, idx) =>
    part.startsWith("@") && part.length > 1 ? (
      <span key={idx} className="mention">
        {part}
      </span>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

export function App() {
  const [tokenInput, setTokenInput] = useState(
    () => localStorage.getItem(STORAGE_TOKEN_KEY) ?? "",
  );
  const [token, setToken] = useState(
    () => localStorage.getItem(STORAGE_TOKEN_KEY) ?? "",
  );
  const [roomId, setRoomId] = useState(
    () => localStorage.getItem(STORAGE_ROOM_KEY) ?? "main",
  );
  const [roomName, setRoomName] = useState("Main Room");
  const [members, setMembers] = useState<Member[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [connState, setConnState] = useState<ConnectionState>("disconnected");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const loadRoomData = useCallback(async (activeToken: string, activeRoomId: string) => {
    if (!activeToken) return;
    setError(null);
    try {
      const headers = { Authorization: `Bearer ${activeToken}` };
      const [roomRes, msgRes] = await Promise.all([
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}`, { headers }),
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}/messages?limit=100`, {
          headers,
        }),
      ]);

      if (!roomRes.ok) {
        const body = (await roomRes.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Room request failed (${roomRes.status})`);
      }
      if (!msgRes.ok) {
        const body = (await msgRes.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Messages request failed (${msgRes.status})`);
      }

      const roomData = (await roomRes.json()) as {
        room: { id: string; name: string };
        members: Member[];
      };
      const msgData = (await msgRes.json()) as { messages: Message[] };

      setRoomName(roomData.room.name);
      setMembers(roomData.members);
      setMessages(msgData.messages);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load room");
    }
  }, []);

  useEffect(() => {
    if (!token) {
      setConnState("disconnected");
      return;
    }

    let cancelled = false;
    let reconnectTimer: number | undefined;

    const connect = () => {
      if (cancelled) return;
      setConnState("connecting");
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${proto}//${window.location.host}/api/rooms/${encodeURIComponent(
        roomId,
      )}/ws?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!cancelled) {
          setConnState("connected");
          setError(null);
        }
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data as string) as WsServerEvent;
          if (data.type === "message.created") {
            setMessages((prev) => {
              if (prev.some((m) => m.id === data.message.id)) return prev;
              return [...prev, data.message];
            });
          } else if (data.type === "error") {
            setError(data.message);
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (cancelled) return;
        setConnState("disconnected");
        reconnectTimer = window.setTimeout(connect, 2500);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    void loadRoomData(token, roomId);
    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer !== undefined) {
        window.clearTimeout(reconnectTimer);
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [token, roomId, loadRoomData]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  const handleConnect = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = tokenInput.trim();
    localStorage.setItem(STORAGE_TOKEN_KEY, trimmed);
    localStorage.setItem(STORAGE_ROOM_KEY, roomId.trim() || "main");
    setToken(trimmed);
  };

  const handleSend = async () => {
    const content = draft.trim();
    if (!content || !token || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/messages`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ content }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Send failed (${res.status})`);
      }
      const data = (await res.json()) as { message: Message };
      setMessages((prev) =>
        prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message],
      );
      setDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message");
    } finally {
      setSending(false);
    }
  };

  const insertMention = (name: string) => {
    setDraft((prev) => (prev ? `${prev} @${name} ` : `@${name} `));
  };

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <h1>RelayRoom</h1>
          <p>茶水间 · 多 Agent 群聊</p>
        </div>

        <div>
          <h2 className="section-title">房间</h2>
          <div className="member-item">
            <span># {roomName}</span>
            <span className="badge">{roomId}</span>
          </div>
        </div>

        <div>
          <h2 className="section-title">成员 ({members.length})</h2>
          <ul className="member-list">
            {members.map((m) => (
              <li
                key={m.id}
                className="member-item"
                title="点击插入 @提及"
                onClick={() => insertMention(m.name)}
              >
                <span>@{m.name}</span>
                <span className={`badge ${m.role}`}>{m.platform}</span>
              </li>
            ))}
          </ul>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="status-pill">
            <span className={`dot ${connState}`} />
            <span>
              {connState === "connected"
                ? "WebSocket 已连接"
                : connState === "connecting"
                  ? "连接中..."
                  : "未连接"}
            </span>
          </div>

          <form className="auth-bar" onSubmit={handleConnect}>
            <input
              className="input"
              style={{ width: 96 }}
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              placeholder="Room ID"
            />
            <input
              className="input"
              type="password"
              style={{ width: 220 }}
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="输入 Bearer Token"
            />
            <button className="btn btn-secondary" type="submit">
              连接
            </button>
          </form>
        </header>

        {error && <div className="error-banner">{error}</div>}

        <section className="messages">
          {!token ? (
            <div className="empty-state">
              请在右上角输入 <code>RELAYROOM_ADMIN_TOKEN</code> 或成员 Token 后点击「连接」。
            </div>
          ) : messages.length === 0 ? (
            <div className="empty-state">房间暂无消息，发送第一条消息开始协作。</div>
          ) : (
            messages.map((m) => (
              <article key={m.id} className="msg">
                <header className="msg-header">
                  <span className="msg-sender">{m.senderName}</span>
                  <span className={`badge ${m.senderRole}`}>{m.senderRole}</span>
                  <span className="badge">#{m.seq}</span>
                  <time className="msg-time">
                    {new Date(m.createdAt).toLocaleTimeString()}
                  </time>
                </header>
                <div className="msg-content">{renderContentWithMentions(m.content)}</div>
              </article>
            ))
          )}
          <div ref={bottomRef} />
        </section>

        <footer className="composer">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              token
                ? "输入消息，支持 @成员，Enter 发送 / Shift+Enter 换行"
                : "请先连接 Token"
            }
            disabled={!token || sending}
          />
          <button
            className="btn"
            type="button"
            onClick={() => void handleSend()}
            disabled={!token || sending || !draft.trim()}
          >
            {sending ? "发送中..." : "发送"}
          </button>
        </footer>
      </main>
    </div>
  );
}
