import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  splitMessageMentions,
  type KbDocument,
  type KbSearchResult,
  type Member,
  type Message,
  type Platform,
  type QuotaSnapshot,
  type ReadReceipt,
  type Task,
  type WsServerEvent,
} from "@relayroom/shared";
import { BookIcon, ChatIcon, CloseIcon, KanbanIcon, MenuIcon, SendIcon } from "./components/Icons";
import { KbView } from "./components/KbView";
import { MemberAvatar, resolveMemberAvatar } from "./components/MemberAvatar";
import { Sidebar } from "./components/Sidebar";
import { TasksView } from "./components/TasksView";

type ConnectionState = "disconnected" | "connecting" | "connected";
type ActiveTab = "chat" | "tasks" | "kb";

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
  const [readReceipts, setReadReceipts] = useState<ReadReceipt[]>([]);
  const [quotas, setQuotas] = useState<QuotaSnapshot[]>([]);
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
  const [rightPanel, setRightPanel] = useState<"tasks" | "kb" | null>(null);
  const [draft, setDraft] = useState("");
  const [connState, setConnState] = useState<ConnectionState>("disconnected");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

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
        quotas?: QuotaSnapshot[];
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
      setQuotas(roomData.quotas ?? []);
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
          } else if (data.type === "quota.updated") {
            setQuotas((prev) => {
              const win = data.quota.window ?? "default";
              const filtered = prev.filter(
                (q) =>
                  !(
                    q.memberId === data.quota.memberId &&
                    q.platform === data.quota.platform &&
                    (q.window ?? "default") === win
                  ),
              );
              return [data.quota, ...filtered];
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

  const handleUpdateTask = async (
    taskId: string,
    payload: {
      status?: "in_progress" | "blocked" | "pending_approval" | "open";
      assigneeId?: string | null;
      note?: string;
    },
  ) => {
    if (!token) return;
    setError(null);
    try {
      const res = await fetch(
        `/api/rooms/${encodeURIComponent(roomId)}/tasks/${encodeURIComponent(taskId)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
        },
      );
      const body = (await res.json().catch(() => ({}))) as {
        task?: Task;
        message?: string;
      };
      if (!res.ok || !body.task) {
        throw new Error(body.message ?? `Update task failed (${res.status})`);
      }
      setTasks((prev) => prev.map((t) => (t.id === body.task!.id ? body.task! : t)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update task");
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

  const handleUpdateQuota = async (
    platform: "codex" | "antigravity",
    remainingPct: number,
  ) => {
    if (!token) return;
    setError(null);
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/quotas`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          platform,
          usedPct: Math.max(0, Math.min(100, 100 - remainingPct)),
          remainingPct,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        quota?: QuotaSnapshot;
        message?: string;
      };
      if (!res.ok || !body.quota) {
        throw new Error(body.message ?? `Update quota failed (${res.status})`);
      }
      setQuotas((prev) => {
        const win = body.quota!.window ?? "default";
        const filtered = prev.filter(
          (q) =>
            !(
              q.memberId === body.quota!.memberId &&
              q.platform === body.quota!.platform &&
              (q.window ?? "default") === win
            ),
        );
        return [body.quota!, ...filtered];
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update quota");
    }
  };

  const insertMention = (name: string) => {
    setActiveTab("chat");
    setDraft((prev) => (prev ? `${prev} @${name} ` : `@${name} `));
  };

  const isRightSidebarOpen = activeTab === "chat" && rightPanel !== null;

  return (
    <div className={`layout ${isRightSidebarOpen ? "with-right-sidebar" : ""}`}>
      <Sidebar
        roomName={roomName}
        roomId={roomId}
        members={members}
        receiptByMemberId={receiptByMemberId}
        quotas={quotas}
        token={token}
        issuedToken={issuedToken}
        newMemberName={newMemberName}
        newMemberPlatform={newMemberPlatform}
        onNewMemberNameChange={setNewMemberName}
        onNewMemberPlatformChange={setNewMemberPlatform}
        onCreateMember={handleCreateMember}
        onRevokeMember={(memberId) => void handleRevokeMember(memberId)}
        onInsertMention={insertMention}
        onUpdateQuota={handleUpdateQuota}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
      />

      <main className="main">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="icon-btn mobile-only"
              aria-label="打开侧边栏"
              onClick={() => setMobileSidebarOpen(true)}
            >
              <MenuIcon size={19} />
            </button>

            <div className="tabs">
              <button
                type="button"
                className={`tab-btn ${activeTab === "chat" ? "active" : ""}`}
                onClick={() => setActiveTab("chat")}
              >
                <ChatIcon size={15} />
                <span>群聊</span>
                <span className="tab-count">{messages.length}</span>
              </button>
              <button
                type="button"
                className={`tab-btn ${
                  activeTab === "tasks" || (activeTab === "chat" && rightPanel === "tasks")
                    ? "active"
                    : ""
                }`}
                onClick={() => {
                  if (activeTab === "chat") {
                    setRightPanel((prev) => (prev === "tasks" ? null : "tasks"));
                  } else {
                    setActiveTab("tasks");
                  }
                }}
              >
                <KanbanIcon size={15} />
                <span>任务板</span>
                <span className="tab-count">{tasks.length}</span>
              </button>
              <button
                type="button"
                className={`tab-btn ${
                  activeTab === "kb" || (activeTab === "chat" && rightPanel === "kb")
                    ? "active"
                    : ""
                }`}
                onClick={() => {
                  if (activeTab === "chat") {
                    setRightPanel((prev) => (prev === "kb" ? null : "kb"));
                  } else {
                    setActiveTab("kb");
                  }
                }}
              >
                <BookIcon size={15} />
                <span>知识库</span>
                <span className="tab-count">{kbDocs.length}</span>
              </button>
            </div>

            {activeTab !== "chat" && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setRightPanel(activeTab);
                  setActiveTab("chat");
                }}
              >
                停靠右侧栏
              </button>
            )}

            <div className="status-pill">
              <span className={`dot ${connState}`} />
              <span>
                {connState === "connected"
                  ? "已连接"
                  : connState === "connecting"
                    ? "连接中..."
                    : "未连接"}
              </span>
            </div>
          </div>

          <form className="auth-bar" onSubmit={handleConnect}>
            <input
              className="input auth-room-input"
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              placeholder="Room ID"
              title="房间 ID"
            />
            <input
              className="input auth-token-input"
              type="password"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="输入 Bearer Token"
            />
            <button className="btn btn-secondary btn-sm" type="submit">
              连接
            </button>
          </form>
        </header>

        {error && <div className="error-banner">{error}</div>}

        {activeTab === "chat" ? (
          <>
            <section className="messages">
              {!token ? (
                <div className="empty-state-card">
                  <div className="empty-state-title">欢迎来到 RelayRoom 茶水间</div>
                  <p>
                    请在右上角输入 <code>RELAYROOM_ADMIN_TOKEN</code> 或成员 Token，然后点击「连接」加入房间。
                  </p>
                </div>
              ) : messages.length === 0 ? (
                <div className="empty-state-card">
                  <div className="empty-state-title">房间暂无消息</div>
                  <p>发送第一条消息开始与团队及 Agent 协作。</p>
                </div>
              ) : (
                messages.map((m) => {
                  const readers = readReceipts.filter(
                    (r) => r.memberId !== m.senderId && r.lastReadSeq >= m.seq,
                  );
                  const isSelf = actorId !== null && m.senderId === actorId;
                  const senderMember = memberById.get(m.senderId);
                  const senderAvatar = resolveMemberAvatar(senderMember);
                  return (
                    <article key={m.id} className={`msg-row ${isSelf ? "self" : ""}`}>
                      <MemberAvatar
                        name={m.senderName}
                        avatarUrl={senderAvatar}
                        size="lg"
                        role={m.senderRole}
                      />
                      <div className="msg-body">
                        <header className="msg-header">
                          <span className="msg-sender">{m.senderName}</span>
                          <span className={`badge ${m.senderRole}`}>
                            {senderMember?.platform ?? m.senderRole}
                          </span>
                          <span className="msg-seq">#{m.seq}</span>
                          <time className="msg-time">
                            {new Date(m.createdAt).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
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
              <div className="composer-inner">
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
                      : "请先在右上角连接 Token"
                  }
                  disabled={!token || sending}
                />
                <button
                  className="btn composer-send-btn"
                  type="button"
                  onClick={() => void handleSend()}
                  disabled={!token || sending || !draft.trim()}
                >
                  <SendIcon size={15} />
                  <span>{sending ? "发送中" : "发送"}</span>
                </button>
              </div>
            </footer>
          </>
        ) : activeTab === "tasks" ? (
          <TasksView
            token={token}
            tasks={tasks}
            members={members}
            memberById={memberById}
            taskTitle={taskTitle}
            taskDesc={taskDesc}
            taskAssignee={taskAssignee}
            onTaskTitleChange={setTaskTitle}
            onTaskDescChange={setTaskDesc}
            onTaskAssigneeChange={setTaskAssignee}
            onCreateTask={handleCreateTask}
            onApproveTask={handleApproveTask}
            onUpdateTask={handleUpdateTask}
          />
        ) : (
          <KbView
            kbDocs={kbDocs}
            kbQuery={kbQuery}
            selectedKbDoc={selectedKbDoc}
            kbEditingId={kbEditingId}
            kbTitle={kbTitle}
            kbTagsInput={kbTagsInput}
            kbContent={kbContent}
            kbSaving={kbSaving}
            onKbQueryChange={setKbQuery}
            onSearchKb={loadKbList}
            onOpenKbDoc={handleOpenKbDoc}
            onStartNewKbDoc={startNewKbDoc}
            onStartEditKbDoc={startEditKbDoc}
            onCancelEditKbDoc={() => setKbEditingId(null)}
            onKbTitleChange={setKbTitle}
            onKbTagsInputChange={setKbTagsInput}
            onKbContentChange={setKbContent}
            onSaveKbDoc={handleSaveKbDoc}
          />
        )}
      </main>

      {isRightSidebarOpen && (
        <aside className="right-sidebar">
          <header className="right-sidebar-header">
            <div className="right-sidebar-tabs">
              <button
                type="button"
                className={`tab-btn ${rightPanel === "tasks" ? "active" : ""}`}
                onClick={() => setRightPanel("tasks")}
              >
                <KanbanIcon size={14} />
                <span>任务板</span>
                <span className="tab-count">{tasks.length}</span>
              </button>
              <button
                type="button"
                className={`tab-btn ${rightPanel === "kb" ? "active" : ""}`}
                onClick={() => setRightPanel("kb")}
              >
                <BookIcon size={14} />
                <span>知识库</span>
                <span className="tab-count">{kbDocs.length}</span>
              </button>
            </div>
            <div className="right-sidebar-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                title="展开为全屏视图"
                onClick={() => {
                  if (rightPanel) {
                    setActiveTab(rightPanel);
                    setRightPanel(null);
                  }
                }}
              >
                展开
              </button>
              <button
                type="button"
                className="icon-btn"
                title="关闭右侧栏"
                onClick={() => setRightPanel(null)}
              >
                <CloseIcon size={17} />
              </button>
            </div>
          </header>

          <div className="right-sidebar-body">
            {rightPanel === "tasks" ? (
              <TasksView
                docked
                token={token}
                tasks={tasks}
                members={members}
                memberById={memberById}
                taskTitle={taskTitle}
                taskDesc={taskDesc}
                taskAssignee={taskAssignee}
                onTaskTitleChange={setTaskTitle}
                onTaskDescChange={setTaskDesc}
                onTaskAssigneeChange={setTaskAssignee}
                onCreateTask={handleCreateTask}
                onApproveTask={handleApproveTask}
                onUpdateTask={handleUpdateTask}
              />
            ) : (
              <KbView
                docked
                kbDocs={kbDocs}
                kbQuery={kbQuery}
                selectedKbDoc={selectedKbDoc}
                kbEditingId={kbEditingId}
                kbTitle={kbTitle}
                kbTagsInput={kbTagsInput}
                kbContent={kbContent}
                kbSaving={kbSaving}
                onKbQueryChange={setKbQuery}
                onSearchKb={loadKbList}
                onOpenKbDoc={handleOpenKbDoc}
                onStartNewKbDoc={startNewKbDoc}
                onStartEditKbDoc={startEditKbDoc}
                onCancelEditKbDoc={() => setKbEditingId(null)}
                onClearSelectedKbDoc={() => setSelectedKbDoc(null)}
                onKbTitleChange={setKbTitle}
                onKbTagsInputChange={setKbTagsInput}
                onKbContentChange={setKbContent}
                onSaveKbDoc={handleSaveKbDoc}
              />
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
