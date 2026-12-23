import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  splitMessageMentions,
  type Member,
  type MemberWakeStatus,
  type Message,
  type Platform,
  type ReadReceipt,
  type Task,
  type WsServerEvent,
} from "@relayroom/shared";

type ConnectionState = "disconnected" | "connecting" | "connected";
type ActiveTab = "chat" | "tasks";

const STORAGE_TOKEN_KEY = "relayroom_token";
const STORAGE_ROOM_KEY = "relayroom_room_id";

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
  const [wakeStatuses, setWakeStatuses] = useState<MemberWakeStatus[]>([]);
  const [readReceipts, setReadReceipts] = useState<ReadReceipt[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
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
  const receiptByMemberId = useMemo(
    () => new Map(readReceipts.map((r) => [r.memberId, r])),
    [readReceipts],
  );
  const wakeStatusByMemberId = useMemo(
    () => new Map(wakeStatuses.map((w) => [w.memberId, w])),
    [wakeStatuses],
  );

  const loadRoomData = useCallback(async (activeToken: string, activeRoomId: string) => {
    if (!activeToken) return;
    setError(null);
    try {
      const headers = { Authorization: `Bearer ${activeToken}` };
      const [roomRes, msgRes, taskRes] = await Promise.all([
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}`, { headers }),
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}/messages?limit=100`, {
          headers,
        }),
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}/tasks`, { headers }),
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
        wakeStatuses?: MemberWakeStatus[];
        actor?: { id: string };
      };
      const msgData = (await msgRes.json()) as { messages: Message[] };
      const taskData = taskRes.ok
        ? ((await taskRes.json()) as { tasks: Task[] })
        : { tasks: [] };

      setRoomName(roomData.room.name);
      setActorId(roomData.actor?.id ?? null);
      setMembers(roomData.members);
      setReadReceipts(roomData.readReceipts ?? []);
      setWakeStatuses(roomData.wakeStatuses ?? []);
      setMessages(msgData.messages);
      setTasks(taskData.tasks);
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
          <h2 className="section-title">成员 ({members.length})</h2>
          <ul className="member-list">
            {members.map((m) => {
              const receipt = receiptByMemberId.get(m.id);
              const wake = wakeStatusByMemberId.get(m.id);
              const wakeLabel =
                wake?.configured
                  ? wake.state === "failed"
                    ? "唤醒失败"
                    : wake.state === "sending"
                      ? "唤醒中"
                      : wake.state === "queued"
                        ? "待唤醒"
                        : wake.state === "ok"
                          ? "✉"
                          : "✉"
                  : null;
              const wakeTitle = wake?.configured
                ? wake.state === "failed"
                  ? `邮件唤醒失败：${wake.lastError ?? "未知原因"}`
                  : wake.state === "sending"
                    ? "正在发送唤醒邮件"
                    : wake.state === "queued"
                      ? "唤醒邮件队列中（合并等待）"
                      : wake.state === "ok"
                        ? `最近一次唤醒邮件已发送${wake.updatedAt ? ` (${new Date(wake.updatedAt).toLocaleTimeString()})` : ""}`
                        : "已配置邮件唤醒"
                : "";
              return (
                <li
                  key={m.id}
                  className="member-item"
                  title={
                    [
                      "点击插入 @提及",
                      receipt ? `已读至 #${receipt.lastReadSeq}` : "",
                      wakeTitle,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  }
                  onClick={() => insertMention(m.name)}
                >
                  <span className="member-name">
                    @{m.name}
                    {receipt && receipt.lastReadSeq > 0 && (
                      <span className="member-read-seq">
                        #{receipt.lastReadSeq}
                      </span>
                    )}
                    {wake && wakeLabel && (
                      <span
                        className={`wake-badge ${wake.state}`}
                        title={wakeTitle}
                      >
                        {wakeLabel}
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
                  return (
                    <article key={m.id} className="msg">
                      <header className="msg-header">
                        <span className="msg-sender">{m.senderName}</span>
                        <span className={`badge ${m.senderRole}`}>{m.senderRole}</span>
                        <span className="badge">#{m.seq}</span>
                        <time className="msg-time">
                          {new Date(m.createdAt).toLocaleTimeString()}
                        </time>
                      </header>
                      <div className="msg-content">
                        {renderContentWithMentions(m.content, memberNameSet)}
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
        ) : (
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
        )}
      </main>
    </div>
  );
}
