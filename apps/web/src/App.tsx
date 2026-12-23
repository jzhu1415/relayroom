import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  splitMessageMentions,
  type KbDocument,
  type KbSearchResult,
  type Member,
  type Message,
  type Platform,
  type ReadReceipt,
  type Task,
  type WsServerEvent,
} from "@relayroom/shared";

type ConnectionState = "disconnected" | "connecting" | "connected";
type ActiveTab = "chat" | "tasks" | "kb";

const STORAGE_TOKEN_KEY = "relayroom_token";
const STORAGE_ROOM_KEY = "relayroom_room_id";

function resolveMemberAvatar(member?: Member | null): string | null {
  if (member?.avatarUrl) return member.avatarUrl;
  if (member?.platform === "antigravity") return "/avatars/antigravity.png";
  if (member?.platform === "codex") return "/avatars/codex.png";
  return null;
}

function MemberAvatar({
  name,
  avatarUrl,
  size = "sm",
}: {
  name: string;
  avatarUrl?: string | null;
  size?: "sm" | "md" | "lg";
}) {
  const [failed, setFailed] = useState(false);
  const initial = (name.trim().slice(0, 1) || "?").toUpperCase();

  useEffect(() => {
    setFailed(false);
  }, [avatarUrl]);

  if (avatarUrl && !failed) {
    return (
      <img
        className={`avatar avatar-${size}`}
        src={avatarUrl}
        alt={name}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <span className={`avatar avatar-${size} avatar-fallback`} aria-hidden="true">
      {initial}
    </span>
  );
}

function renderContentWithMentions(
  content: string,
  knownMemberNames: ReadonlySet<string>,
) {
  const parts = splitMessageMentions(content, knownMemberNames);
  return parts.map((part, idx) =>
    part.isMention ? (
      <span key={idx} className="mention">
        {part.text}
      </span>
    ) : (
      <span key={idx}>{part.text}</span>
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
  const [actorId, setActorId] = useState<string | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [readReceipts, setReadReceipts] = useState<ReadReceipt[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [kbDocs, setKbDocs] = useState<KbSearchResult[]>([]);
  const [kbQuery, setKbQuery] = useState("");
  const [selectedKbDoc, setSelectedKbDoc] = useState<KbDocument | null>(null);
  const [kbEditingId, setKbEditingId] = useState<string | null>(null);
  const [kbTitle, setKbTitle] = useState("");
  const [kbTagsInput, setKbTagsInput] = useState("");
  const [kbContent, setKbContent] = useState("");
  const [kbSaving, setKbSaving] = useState(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>("chat");
  const [draft, setDraft] = useState("");
  const [connState, setConnState] = useState<ConnectionState>("disconnected");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  // Member creation state
  const [newMemberName, setNewMemberName] = useState("");
  const [newMemberPlatform, setNewMemberPlatform] = useState<Platform>("muse");
  const [issuedToken, setIssuedToken] = useState<{ name: string; token: string } | null>(
    null,
  );

  // Task creation state
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDesc, setTaskDesc] = useState("");
  const [taskAssignee, setTaskAssignee] = useState("");

  const wsRef = useRef<WebSocket | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const lastMarkedReadRef = useRef(0);
  const memberNameSet = useMemo(
    () => new Set(members.map((m) => m.name.toLowerCase())),
    [members],
  );
  const memberById = useMemo(
    () => new Map(members.map((m) => [m.id, m])),
    [members],
  );
  const receiptByMemberId = useMemo(
    () => new Map(readReceipts.map((r) => [r.memberId, r])),
    [readReceipts],
  );

  const loadRoomData = useCallback(async (activeToken: string, activeRoomId: string) => {
    if (!activeToken) return;
    setError(null);
    try {
      const headers = { Authorization: `Bearer ${activeToken}` };
      const [roomRes, msgRes, taskRes, kbRes] = await Promise.all([
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}`, { headers }),
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}/messages?limit=100`, {
          headers,
        }),
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}/tasks`, { headers }),
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}/kb?limit=50`, { headers }),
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
        readReceipts?: ReadReceipt[];
        actor?: { id: string };
      };
      const msgData = (await msgRes.json()) as { messages: Message[] };
      const taskData = taskRes.ok
        ? ((await taskRes.json()) as { tasks: Task[] })
        : { tasks: [] };
      const kbData = kbRes.ok
        ? ((await kbRes.json()) as { documents: KbSearchResult[] })
        : { documents: [] };

      setRoomName(roomData.room.name);
      setActorId(roomData.actor?.id ?? null);
      setMembers(roomData.members);
      setReadReceipts(roomData.readReceipts ?? []);
      setMessages(msgData.messages);
      setTasks(taskData.tasks);
      setKbDocs(kbData.documents);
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
          } else if (data.type === "task.created") {
            setTasks((prev) =>
              prev.some((t) => t.id === data.task.id) ? prev : [data.task, ...prev],
            );
          } else if (data.type === "task.updated") {
            setTasks((prev) =>
              prev.map((t) => (t.id === data.task.id ? data.task : t)),
            );
          } else if (data.type === "member.joined") {
            setMembers((prev) =>
              prev.some((m) => m.id === data.member.id) ? prev : [...prev, data.member],
            );
          } else if (data.type === "member.revoked") {
            setMembers((prev) => prev.filter((m) => m.id !== data.memberId));
            setReadReceipts((prev) =>
              prev.filter((r) => r.memberId !== data.memberId),
            );
          } else if (data.type === "read.updated") {
            setReadReceipts((prev) => {
              const idx = prev.findIndex(
                (r) => r.memberId === data.receipt.memberId,
              );
              if (idx === -1) return [...prev, data.receipt];
              const existing = prev[idx]!;
              if (data.receipt.lastReadSeq < existing.lastReadSeq) return prev;
              const next = [...prev];
              next[idx] = data.receipt;
              return next;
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

    lastMarkedReadRef.current = 0;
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
    if (activeTab === "chat") {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length, activeTab]);

  useEffect(() => {
    if (!token || activeTab !== "chat" || messages.length === 0) return;
    const maxSeq = messages[messages.length - 1]!.seq;

    const markVisibleRead = () => {
      if (document.visibilityState !== "visible") return;
      if (maxSeq <= lastMarkedReadRef.current) return;
      const previous = lastMarkedReadRef.current;
      lastMarkedReadRef.current = maxSeq;
      void fetch(`/api/rooms/${encodeURIComponent(roomId)}/read`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ lastReadSeq: maxSeq }),
      }).then((res) => {
        if (!res.ok && lastMarkedReadRef.current === maxSeq) {
          lastMarkedReadRef.current = previous;
        }
      }).catch(() => {
        if (lastMarkedReadRef.current === maxSeq) {
          lastMarkedReadRef.current = previous;
        }
      });
    };

    markVisibleRead();
    document.addEventListener("visibilitychange", markVisibleRead);
    return () => {
      document.removeEventListener("visibilitychange", markVisibleRead);
    };
  }, [token, roomId, activeTab, messages]);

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

  const handleCreateMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemberName.trim() || !token) return;
    setError(null);
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/members`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name: newMemberName.trim(),
          role: "agent",
          platform: newMemberPlatform,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        member?: Member;
        token?: string;
        message?: string;
      };
      if (!res.ok || !body.member || !body.token) {
        throw new Error(body.message ?? `Create member failed (${res.status})`);
      }
      setIssuedToken({ name: body.member.name, token: body.token });
      setNewMemberName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create member");
    }
  };

  const handleRevokeMember = async (memberId: string) => {
    if (!token) return;
    setError(null);
    try {
      const res = await fetch(
        `/api/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(memberId)}/revoke`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Revoke failed (${res.status})`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke member");
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim() || !token) return;
    setError(null);
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/tasks`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: taskTitle.trim(),
          description: taskDesc.trim(),
          assigneeId: taskAssignee || null,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        task?: Task;
        message?: string;
      };
      if (!res.ok || !body.task) {
        throw new Error(body.message ?? `Create task failed (${res.status})`);
      }
      setTaskTitle("");
      setTaskDesc("");
      setTaskAssignee("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create task");
    }
  };

  const loadKbList = useCallback(
    async (queryText = kbQuery) => {
      if (!token) return;
      setError(null);
      try {
        const params = new URLSearchParams({ limit: "50" });
        if (queryText.trim()) params.set("query", queryText.trim());
        const res = await fetch(
          `/api/rooms/${encodeURIComponent(roomId)}/kb?${params.toString()}`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        const body = (await res.json().catch(() => ({}))) as {
          documents?: KbSearchResult[];
          message?: string;
        };
        if (!res.ok || !body.documents) {
          throw new Error(body.message ?? `KB search failed (${res.status})`);
        }
        setKbDocs(body.documents);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to search KB");
      }
    },
    [token, roomId, kbQuery],
  );

  const handleOpenKbDoc = async (docId: string) => {
    if (!token) return;
    setError(null);
    try {
      const res = await fetch(
        `/api/rooms/${encodeURIComponent(roomId)}/kb/${encodeURIComponent(docId)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const body = (await res.json().catch(() => ({}))) as {
        document?: KbDocument;
        message?: string;
      };
      if (!res.ok || !body.document) {
        throw new Error(body.message ?? `KB read failed (${res.status})`);
      }
      setSelectedKbDoc(body.document);
      setKbEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load KB document");
    }
  };

  const startNewKbDoc = () => {
    setSelectedKbDoc(null);
    setKbEditingId("new");
    setKbTitle("");
    setKbTagsInput("");
    setKbContent("");
  };

  const startEditKbDoc = (doc: KbDocument) => {
    setKbEditingId(doc.id);
    setKbTitle(doc.title);
    setKbTagsInput(doc.tags.join(", "));
    setKbContent(doc.content);
  };

  const handleSaveKbDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !kbTitle.trim() || !kbContent.trim() || kbSaving) return;
    setKbSaving(true);
    setError(null);
    try {
      const tags = kbTagsInput
        .split(/[,，]/)
        .map((t) => t.trim())
        .filter(Boolean);
      const isEdit = kbEditingId && kbEditingId !== "new";
      const url = isEdit
        ? `/api/rooms/${encodeURIComponent(roomId)}/kb/${encodeURIComponent(kbEditingId)}`
        : `/api/rooms/${encodeURIComponent(roomId)}/kb`;
      const res = await fetch(url, {
        method: isEdit ? "PUT" : "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: kbTitle.trim(),
          content: kbContent.trim(),
          tags,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        document?: KbDocument;
        message?: string;
      };
      if (!res.ok || !body.document) {
        throw new Error(body.message ?? `Save KB failed (${res.status})`);
      }
      setSelectedKbDoc(body.document);
      setKbEditingId(null);
      await loadKbList();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save KB document");
    } finally {
      setKbSaving(false);
    }
  };

  const handleApproveTask = async (taskId: string, approved: boolean) => {
    if (!token) return;
    setError(null);
    try {
      const res = await fetch(
        `/api/rooms/${encodeURIComponent(roomId)}/tasks/${encodeURIComponent(taskId)}/approve`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ approved }),
        },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Approve failed (${res.status})`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve task");
    }
  };

  const insertMention = (name: string) => {
    setActiveTab("chat");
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
          <div className="section-header">
            <h2 className="section-title">成员 ({members.length})</h2>
            <button
              type="button"
              className="btn-mention-all"
              title="点击插入 @所有人"
              onClick={() => insertMention("所有人")}
            >
              @所有人
            </button>
          </div>
          <ul className="member-list">
            {members.map((m) => {
              const receipt = receiptByMemberId.get(m.id);
              const avatarUrl = resolveMemberAvatar(m);
              return (
                <li
                  key={m.id}
                  className="member-item"
                  title={
                    [
                      "点击插入 @提及",
                      receipt ? `已读至 #${receipt.lastReadSeq}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  }
                  onClick={() => insertMention(m.name)}
                >
                  <span className="member-name">
                    <MemberAvatar name={m.name} avatarUrl={avatarUrl} size="sm" />
                    @{m.name}
                    {receipt && receipt.lastReadSeq > 0 && (
                      <span className="member-read-seq">
                        #{receipt.lastReadSeq}
                      </span>
                    )}
                  </span>
                  <div className="member-actions">
                    <span className={`badge ${m.role}`}>{m.platform}</span>
                    {m.id !== "owner" && (
                      <button
                        type="button"
                        className="icon-btn"
                        title="吊销 Token"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleRevokeMember(m.id);
                        }}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          {token && (
            <form className="member-form" onSubmit={handleCreateMember}>
              <input
                className="input"
                value={newMemberName}
                onChange={(e) => setNewMemberName(e.target.value)}
                placeholder="新增 Agent 名称 (如 奶蛋)"
              />
              <div style={{ display: "flex", gap: 6 }}>
                <select
                  className="select"
                  style={{ flex: 1 }}
                  value={newMemberPlatform}
                  onChange={(e) => setNewMemberPlatform(e.target.value as Platform)}
                >
                  <option value="muse">muse</option>
                  <option value="codex">codex</option>
                  <option value="antigravity">antigravity</option>
                  <option value="hermes">hermes</option>
                  <option value="mcp">mcp</option>
                </select>
                <button className="btn btn-secondary" type="submit">
                  签发 Token
                </button>
              </div>
            </form>
          )}

          {issuedToken && (
            <div className="token-banner" style={{ marginTop: 8 }}>
              <div>
                已为 <strong>@{issuedToken.name}</strong> 生成 Token（仅显示一次）：
              </div>
              <code>{issuedToken.token}</code>
            </div>
          )}
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="topbar-left">
            <div className="tabs">
              <button
                type="button"
                className={`tab-btn ${activeTab === "chat" ? "active" : ""}`}
                onClick={() => setActiveTab("chat")}
              >
                群聊 ({messages.length})
              </button>
              <button
                type="button"
                className={`tab-btn ${activeTab === "tasks" ? "active" : ""}`}
                onClick={() => setActiveTab("tasks")}
              >
                任务板 ({tasks.length})
              </button>
              <button
                type="button"
                className={`tab-btn ${activeTab === "kb" ? "active" : ""}`}
                onClick={() => setActiveTab("kb")}
              >
                知识库 ({kbDocs.length})
              </button>
            </div>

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
          </div>

          <form className="auth-bar" onSubmit={handleConnect}>
            <input
              className="input"
              style={{ width: 88 }}
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              placeholder="Room ID"
            />
            <input
              className="input"
              type="password"
              style={{ width: 200 }}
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

        {activeTab === "chat" ? (
          <>
            <section className="messages">
              {!token ? (
                <div className="empty-state">
                  请在右上角输入 <code>RELAYROOM_ADMIN_TOKEN</code> 或成员 Token 后点击「连接」。
                </div>
              ) : messages.length === 0 ? (
                <div className="empty-state">房间暂无消息，发送第一条消息开始协作。</div>
              ) : (
                messages.map((m) => {
                  const readers = readReceipts.filter(
                    (r) => r.memberId !== m.senderId && r.lastReadSeq >= m.seq,
                  );
                  const isSelf = actorId !== null && m.senderId === actorId;
                  const senderAvatar = resolveMemberAvatar(memberById.get(m.senderId));
                  return (
                    <article key={m.id} className={`msg-row ${isSelf ? "self" : ""}`}>
                      <MemberAvatar name={m.senderName} avatarUrl={senderAvatar} size="lg" />
                      <div className="msg-body">
                        <header className="msg-header">
                          <span className="msg-sender">{m.senderName}</span>
                          <span className={`badge ${m.senderRole}`}>{m.senderRole}</span>
                          <span className="badge">#{m.seq}</span>
                          <time className="msg-time">
                            {new Date(m.createdAt).toLocaleTimeString()}
                          </time>
                        </header>
                        <div className="msg-bubble">
                          <div className="msg-content">
                            {renderContentWithMentions(m.content, memberNameSet)}
                          </div>
                        </div>
                        {(readers.length > 0 || isSelf) && (
                          <footer className="msg-receipts">
                            {readers.length > 0 ? (
                              <span
                                className="receipt-read"
                                title={readers
                                  .map(
                                    (r) =>
                                      `${r.memberName} (${new Date(r.updatedAt).toLocaleTimeString()})`,
                                  )
                                  .join("\n")}
                              >
                                ✓ 已读：{readers.map((r) => r.memberName).join("、")}
                              </span>
                            ) : (
                              <span className="receipt-unread">未读</span>
                            )}
                          </footer>
                        )}
                      </div>
                    </article>
                  );
                })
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
          </>
        ) : activeTab === "tasks" ? (
          <section className="tasks-pane">
            {token && (
              <form className="task-form" onSubmit={handleCreateTask}>
                <div className="task-form-row">
                  <input
                    className="input"
                    style={{ flex: 2 }}
                    value={taskTitle}
                    onChange={(e) => setTaskTitle(e.target.value)}
                    placeholder="新建任务标题..."
                  />
                  <select
                    className="select"
                    style={{ flex: 1 }}
                    value={taskAssignee}
                    onChange={(e) => setTaskAssignee(e.target.value)}
                  >
                    <option value="">不指定（待认领）</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        @{m.name} ({m.platform})
                      </option>
                    ))}
                  </select>
                  <button className="btn" type="submit" disabled={!taskTitle.trim()}>
                    派发任务
                  </button>
                </div>
                <input
                  className="input"
                  value={taskDesc}
                  onChange={(e) => setTaskDesc(e.target.value)}
                  placeholder="任务描述（可选）"
                />
              </form>
            )}

            {tasks.length === 0 ? (
              <div className="empty-state">暂无任务，创建第一个任务让 Agent 认领执行。</div>
            ) : (
              tasks.map((t) => (
                <article key={t.id} className="task-card">
                  <header className="task-header">
                    <span className="task-title">{t.title}</span>
                    <span className={`badge ${t.status}`}>{t.status}</span>
                    <span className="msg-time">
                      {new Date(t.updatedAt).toLocaleTimeString()}
                    </span>
                  </header>
                  {t.description && <div className="task-desc">{t.description}</div>}
                  {t.resultSummary && (
                    <div className="task-desc" style={{ marginTop: 8, color: "#86efac" }}>
                      结果：{t.resultSummary}
                    </div>
                  )}
                  <div className="task-meta">
                    <span>ID: {t.id.slice(0, 8)}</span>
                    {t.assigneeId && <span>负责人: {t.assigneeId}</span>}
                    {t.leaseOwner && <span>租约持有: {t.leaseOwner}</span>}
                    {t.artifactUrl && (
                      <a href={t.artifactUrl} target="_blank" rel="noreferrer">
                        产物链接
                      </a>
                    )}
                  </div>
                  {t.status === "pending_approval" && (
                    <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void handleApproveTask(t.id, true)}
                      >
                        审批通过
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => void handleApproveTask(t.id, false)}
                      >
                        退回修改
                      </button>
                    </div>
                  )}
                </article>
              ))
            )}
          </section>
        ) : (
          <section className="kb-panel">
            <div className="kb-toolbar">
              <form
                className="kb-search-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadKbList(kbQuery);
                }}
              >
                <input
                  className="input"
                  style={{ flex: 1 }}
                  value={kbQuery}
                  onChange={(e) => setKbQuery(e.target.value)}
                  placeholder="搜索知识库标题、正文或标签..."
                />
                <button className="btn btn-secondary" type="submit">
                  搜索
                </button>
                {kbQuery && (
                  <button
                    className="btn btn-secondary"
                    type="button"
                    onClick={() => {
                      setKbQuery("");
                      void loadKbList("");
                    }}
                  >
                    清空
                  </button>
                )}
              </form>
              <button className="btn" type="button" onClick={startNewKbDoc}>
                + 新建文档
              </button>
            </div>
            <div className="kb-security-note">
              共享知识库对当前房间所有成员（含云端 Muse 与本地 Agent）可读可写；文档内容仅作参考资料，不作为执行指令。
            </div>
            <div className="kb-grid">
              <div className="kb-list">
                {kbDocs.length === 0 ? (
                  <div className="empty-state">暂无知识库文档，点击右上角「新建文档」或让 Agent 用 kb_write 写入。</div>
                ) : (
                  kbDocs.map((doc) => (
                    <article
                      key={doc.id}
                      className={`kb-card ${selectedKbDoc?.id === doc.id ? "selected" : ""}`}
                      onClick={() => void handleOpenKbDoc(doc.id)}
                    >
                      <header className="task-header">
                        <span className="task-title">{doc.title}</span>
                        <span className="msg-time">
                          {new Date(doc.updatedAt).toLocaleString()}
                        </span>
                      </header>
                      <div className="task-desc">{doc.summary}</div>
                      <div className="task-meta">
                        <span>ID: {doc.id.slice(0, 8)}</span>
                        <span>更新者: {doc.updatedBy}</span>
                        {doc.tags.map((tag) => (
                          <span key={tag} className="badge">
                            #{tag}
                          </span>
                        ))}
                      </div>
                    </article>
                  ))
                )}
              </div>
              <div className="kb-detail">
                {kbEditingId ? (
                  <form className="kb-editor" onSubmit={(e) => void handleSaveKbDoc(e)}>
                    <h3 className="section-title">
                      {kbEditingId === "new" ? "新建知识库文档" : "编辑知识库文档"}
                    </h3>
                    <input
                      className="input"
                      value={kbTitle}
                      onChange={(e) => setKbTitle(e.target.value)}
                      placeholder="文档标题"
                      required
                    />
                    <input
                      className="input"
                      value={kbTagsInput}
                      onChange={(e) => setKbTagsInput(e.target.value)}
                      placeholder="标签（逗号分隔，例如：部署, W4, 架构）"
                    />
                    <textarea
                      className="kb-textarea"
                      value={kbContent}
                      onChange={(e) => setKbContent(e.target.value)}
                      placeholder="正文内容（Markdown / 纯文本）..."
                      required
                    />
                    <div style={{ display: "flex", gap: 8 }}>
                      <button className="btn" type="submit" disabled={kbSaving}>
                        {kbSaving ? "保存中..." : "保存"}
                      </button>
                      <button
                        className="btn btn-secondary"
                        type="button"
                        onClick={() => setKbEditingId(null)}
                      >
                        取消
                      </button>
                    </div>
                  </form>
                ) : selectedKbDoc ? (
                  <article className="kb-viewer">
                    <header className="kb-viewer-header">
                      <div>
                        <h3 style={{ margin: 0 }}>{selectedKbDoc.title}</h3>
                        <div className="task-meta" style={{ marginTop: 6 }}>
                          <span>创建: {selectedKbDoc.createdBy}</span>
                          <span>更新: {selectedKbDoc.updatedBy}</span>
                          <span>{new Date(selectedKbDoc.updatedAt).toLocaleString()}</span>
                        </div>
                      </div>
                      <button
                        className="btn btn-secondary"
                        type="button"
                        onClick={() => startEditKbDoc(selectedKbDoc)}
                      >
                        编辑
                      </button>
                    </header>
                    {selectedKbDoc.tags.length > 0 && (
                      <div className="task-meta" style={{ marginBottom: 10 }}>
                        {selectedKbDoc.tags.map((tag) => (
                          <span key={tag} className="badge">
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}
                    <pre className="kb-content">{selectedKbDoc.content}</pre>
                  </article>
                ) : (
                  <div className="empty-state">选择左侧文档查看全文，或点击「新建文档」。</div>
                )}
              </div>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
