import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type MemberWakeStatus,
  type MuseStatus,
  type QuotaWindow,
  type KbDocument,
  type KbSearchResult,
  type Member,
  type Message,
  type Platform,
  type QuotaSnapshot,
  type ReadReceipt,
  type Relay,
  type Task,
  type WsServerEvent,
} from "@relayroom/shared";
import { BookIcon, ChatIcon, CloseIcon, KanbanIcon, MenuIcon } from "./components/Icons";
import { Chat } from "./components/Chat";
import { useAgentActivity } from "./lib/useAgentActivity";
import { KbView } from "./components/KbView";
import { Sidebar } from "./components/Sidebar";
import { TasksView } from "./components/TasksView";
import { apiJson, mergeMessages, messageBody, roomUrl, upsertQuota } from "./lib/api";

type ConnectionState = "disconnected" | "connecting" | "connected";
type ActiveTab = "chat" | "tasks" | "kb";

const STORAGE_TOKEN_KEY = "relayroom_token";
const STORAGE_ROOM_KEY = "relayroom_room_id";

export function App() {
  const [token, setToken] = useState(() => localStorage.getItem(STORAGE_TOKEN_KEY) ?? "");
  const [roomId, setRoomId] = useState(() => localStorage.getItem(STORAGE_ROOM_KEY) ?? "main");
  const [error, setError] = useState("");
  const leave = useCallback((reason = "") => {
    localStorage.removeItem(STORAGE_TOKEN_KEY);
    setToken("");
    setError(reason);
  }, []);
  if (token) return <Workspace token={token} roomId={roomId} leave={leave} />;
  return <main className="lobby">
    <section className="join">
      <h1 className="brand"><img src="/relay.svg" width="36" height="36" alt="" />RelayRoom</h1>
      <img className="wire" src="/wire.svg" width="384" height="204" alt="" />
      <h2>加入协作房间</h2>
      <p>与团队和 AI 成员聊天、分派任务、共享知识。</p>
      <form onSubmit={e => {
        e.preventDefault();
        const values = new FormData(e.currentTarget);
        const next = String(values.get("token")).trim();
        const room = String(values.get("room")).trim() || "main";
        if (!next) return setError("请输入访问令牌");
        localStorage.setItem(STORAGE_TOKEN_KEY, next);
        localStorage.setItem(STORAGE_ROOM_KEY, room);
        setRoomId(room);
        setToken(next);
        setError("");
      }}>
        <label>房间 ID<input className="input" name="room" autoComplete="off" spellCheck={false} defaultValue={roomId} /></label>
        <label>访问令牌<input className="input" type="password" name="token" autoComplete="current-password" required placeholder="管理员或成员 Token" /></label>
        {error && <div className="error-banner" role="alert">{error}</div>}
        <button className="btn">进入房间</button>
        <small>此设备会记住登录信息，退出房间即可清除令牌。</small>
      </form>
    </section>
  </main>;
}

function Workspace({ token, roomId, leave }: {
  token: string;
  roomId: string;
  leave: (reason?: string) => void;
}) {
  const [isAdmin, setIsAdmin] = useState(false);
  const [muse, setMuse] = useState<MuseStatus[]>([]);
  const [wakeStatuses, setWakeStatuses] = useState<MemberWakeStatus[]>([]);
  const [reply, setReply] = useState<Message | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [roomName, setRoomName] = useState("Main Room");
  const [actorId, setActorId] = useState<string | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [readReceipts, setReadReceipts] = useState<ReadReceipt[]>([]);
  const [quotas, setQuotas] = useState<QuotaSnapshot[]>([]);
  const [relays, setRelays] = useState<Relay[]>([]);
  const [relayOrder, setRelayOrder] = useState<string[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const { thinking, trackMessage, stopTracking } = useAgentActivity(messages, members, muse, relays);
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
  const [files, setFiles] = useState<File[]>([]);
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
  const lastMarkedReadRef = useRef(0);
  const memberById = useMemo(
    () => new Map(members.map((m) => [m.id, m])),
    [members],
  );
  const receiptByMemberId = useMemo(
    () => new Map(readReceipts.map((r) => [r.memberId, r])),
    [readReceipts],
  );

  const loadRoomData = useCallback(async (activeToken: string, activeRoomId: string, signal: AbortSignal) => {
    if (!activeToken) return;
    setError(null);
    try {
      const options = { headers: { Authorization: `Bearer ${activeToken}` }, signal };
      const [roomRes, msgRes, taskRes, kbRes] = await Promise.all([
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}`, options),
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}/messages?limit=100`, options),
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}/tasks`, options),
        fetch(`/api/rooms/${encodeURIComponent(activeRoomId)}/kb?limit=50`, options),
      ]);

      if (signal.aborted) return;
      if ([401, 403, 404].includes(roomRes.status)) {
        leave("无法进入房间，请检查房间 ID 和令牌。");
        return;
      }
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
        muse?: MuseStatus[];
        wakeStatuses?: MemberWakeStatus[];
        relays?: Relay[];
        actor?: { id: string; isAdmin: boolean };
      };
      const msgData = (await msgRes.json()) as { messages: Message[] };
      const taskData = taskRes.ok
        ? ((await taskRes.json()) as { tasks: Task[] })
        : { tasks: [] };
      const kbData = kbRes.ok
        ? ((await kbRes.json()) as { documents: KbSearchResult[] })
        : { documents: [] };

      if (signal.aborted) return;
      setIsAdmin(roomData.actor?.isAdmin ?? false);
      setWakeStatuses(roomData.wakeStatuses ?? []);
      setMuse(roomData.muse ?? []);
      setRoomName(roomData.room.name);
      setActorId(roomData.actor?.id ?? null);
      setMembers(roomData.members);
      setReadReceipts(roomData.readReceipts ?? []);
      setQuotas(roomData.quotas ?? []);
      setRelays(roomData.relays ?? []);
      setMessages((prev) => mergeMessages(prev, msgData.messages));
      setTasks(taskData.tasks);
      setKbDocs(kbData.documents);
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "加载房间失败");
    }
  }, [leave]);

  useEffect(() => {
    if (!token) {
      setConnState("disconnected");
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    let reconnecting = false;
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
          if (reconnecting) void loadRoomData(token, roomId, controller.signal);
          reconnecting = true;
        }
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data as string) as WsServerEvent;
          if (data.type === "message.created") {
            trackMessage(data.message);
            setMessages(prev => mergeMessages(prev, [data.message]));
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
            setQuotas((prev) => upsertQuota(prev, data.quota));
          } else if (data.type === "relay.updated") {
            if (data.relay.status !== "active") stopTracking(data.relay.currentMessageId);
            setRelays((prev) => {
              const filtered = prev.filter((r) => r.id !== data.relay.id);
              return data.relay.status === "active" ? [data.relay, ...filtered] : filtered;
            });
          } else if (data.type === "error") {
            setError(data.message);
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = (event) => {
        if (cancelled) return;
        if (event.code === 4003) return leave("访问令牌已撤销，请使用新令牌加入房间。");
        setConnState("disconnected");
        reconnectTimer = window.setTimeout(connect, 2500);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    lastMarkedReadRef.current = 0;
    void loadRoomData(token, roomId, controller.signal);
    connect();

    return () => {
      controller.abort();
      cancelled = true;
      if (reconnectTimer !== undefined) {
        window.clearTimeout(reconnectTimer);
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [token, roomId, loadRoomData, trackMessage, stopTracking, leave]);

  useEffect(() => {
    if (!mobileSidebarOpen) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileSidebarOpen(false);
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [mobileSidebarOpen]);

  const hasMuse = members.some(m => m.platform === "muse");
  useEffect(() => {
    if (!hasMuse) return;
    const controller = new AbortController();
    const refresh = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/muse`, {
          headers: { Authorization: `Bearer ${token}` }, signal: controller.signal,
        });
        if (res.ok) {
          const data = await res.json() as { muse: MuseStatus[] };
          if (!controller.signal.aborted) setMuse(data.muse);
        }
      } catch { /* Retry on the next refresh. */ }
    };
    const timer = window.setTimeout(refresh, 450);
    const interval = window.setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [hasMuse, roomId, token, messages.length, members.length]);

  const handleMuseMode = async (memberId: string, mode: MuseStatus["mode"]) => {
    try {
      const data = await apiJson<{ muse: MuseStatus[] }>(
        roomUrl(roomId, `/members/${encodeURIComponent(memberId)}/muse`),
        token,
        { method: "PATCH", body: { mode }, fallbackError: "收件设置保存失败" },
      );
      setMuse(data.muse);
    } catch (err) { setError(err instanceof Error ? err.message : "收件设置保存失败"); }
  };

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

  const handleSend = async () => {
    const content = draft.trim();
    if ((!content && !files.length) || !token || sending || relayOrder.length === 1) return;
    setSending(true);
    setError(null);
    try {
      const data = await apiJson<{ message: Message }>(roomUrl(roomId, "/messages"), token, {
        method: "POST",
        body: messageBody({
          content,
          replyToId: reply?.id,
          relay: relayOrder.length >= 2 ? relayOrder : undefined,
        }, files),
      });
      trackMessage(data.message);
      setMessages((prev) => mergeMessages(prev, [data.message]));
      setDraft("");
      setFiles([]);
      setReply(null);
      setRelayOrder([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message");
    } finally {
      setSending(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  const handleCancelRelay = async (relayId: string) => {
    if (!token) return;
    setError(null);
    try {
      const data = await apiJson<{ relay: Relay }>(
        roomUrl(roomId, `/relays/${encodeURIComponent(relayId)}/cancel`),
        token,
        { method: "POST" },
      );
      stopTracking(data.relay.currentMessageId);
      setRelays((prev) => prev.filter((r) => r.id !== data.relay.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "停止接龙失败");
    }
  };

  const handleCreateMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemberName.trim() || !token) return;
    setError(null);
    try {
      const body = await apiJson<{ member?: Member; token?: string }>(
        roomUrl(roomId, "/members"),
        token,
        {
          method: "POST",
          body: { name: newMemberName.trim(), role: "agent", platform: newMemberPlatform },
        },
      );
      if (!body.member || !body.token) {
        throw new Error("Create member failed");
      }
      const created = body.member;
      setMembers(prev => prev.some(m => m.id === created.id) ? prev : [...prev, created]);
      setIssuedToken({ name: created.name, token: body.token });
      setNewMemberName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create member");
    }
  };

  const handleRevokeMember = async (memberId: string) => {
    if (!token) return;
    setError(null);
    try {
      await apiJson(
        roomUrl(roomId, `/members/${encodeURIComponent(memberId)}/revoke`),
        token,
        { method: "POST" },
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke member");
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim() || !token) return;
    setError(null);
    try {
      const body = await apiJson<{ task?: Task }>(roomUrl(roomId, "/tasks"), token, {
        method: "POST",
        body: {
          title: taskTitle.trim(),
          description: taskDesc.trim(),
          assigneeId: taskAssignee || null,
        },
      });
      if (!body.task) throw new Error("Create task failed");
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
      const body = await apiJson<{ task?: Task }>(
        roomUrl(roomId, `/tasks/${encodeURIComponent(taskId)}`),
        token,
        { method: "PATCH", body: payload },
      );
      if (!body.task) throw new Error("Update task failed");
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
        const body = await apiJson<{ documents?: KbSearchResult[] }>(
          roomUrl(roomId, `/kb?${params.toString()}`),
          token,
        );
        if (!body.documents) throw new Error("KB search failed");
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
      const body = await apiJson<{ document?: KbDocument }>(
        roomUrl(roomId, `/kb/${encodeURIComponent(docId)}`),
        token,
      );
      if (!body.document) throw new Error("KB read failed");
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
        ? roomUrl(roomId, `/kb/${encodeURIComponent(kbEditingId)}`)
        : roomUrl(roomId, "/kb");
      const body = await apiJson<{ document?: KbDocument }>(url, token, {
        method: isEdit ? "PUT" : "POST",
        body: {
          title: kbTitle.trim(),
          content: kbContent.trim(),
          tags,
        },
      });
      if (!body.document) throw new Error("Save KB failed");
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
      await apiJson(
        roomUrl(roomId, `/tasks/${encodeURIComponent(taskId)}/approve`),
        token,
        { method: "POST", body: { approved } },
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to approve task");
    }
  };

  const handleUpdateQuota = async (
    member: Member,
    window: QuotaWindow,
    remainingPct: number,
  ) => {
    setError(null);
    try {
      const body = await apiJson<{ quota?: QuotaSnapshot }>(
        roomUrl(roomId, "/quotas"),
        token,
        {
          method: "POST",
          body: {
            memberId: member.id,
            window,
            usedPct: Math.max(0, Math.min(100, 100 - remainingPct)),
            remainingPct,
          },
        },
      );
      if (!body.quota) throw new Error("Update quota failed");
      setQuotas((prev) => upsertQuota(prev, body.quota!));
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "更新额度失败");
      return false;
    }
  };

  const insertMention = (name: string) => {
    setActiveTab("chat");
    setMobileSidebarOpen(false);
    setDraft(prev => [prev.replace(/(^|\s)@$/, "").trimEnd(), `@${name} `].filter(Boolean).join(" "));
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const isRightSidebarOpen = activeTab === "chat" && rightPanel !== null;
  const tasksViewProps = {
    isAdmin,
    tasks,
    members,
    memberById,
    taskTitle,
    taskDesc,
    taskAssignee,
    onTaskTitleChange: setTaskTitle,
    onTaskDescChange: setTaskDesc,
    onTaskAssigneeChange: setTaskAssignee,
    onCreateTask: handleCreateTask,
    onApproveTask: handleApproveTask,
    onUpdateTask: handleUpdateTask,
  };
  const kbViewProps = {
    kbDocs,
    kbQuery,
    selectedKbDoc,
    kbEditingId,
    kbTitle,
    kbTagsInput,
    kbContent,
    kbSaving,
    onKbQueryChange: setKbQuery,
    onSearchKb: loadKbList,
    onOpenKbDoc: handleOpenKbDoc,
    onStartNewKbDoc: startNewKbDoc,
    onStartEditKbDoc: startEditKbDoc,
    onCancelEditKbDoc: () => setKbEditingId(null),
    onKbTitleChange: setKbTitle,
    onKbTagsInputChange: setKbTagsInput,
    onKbContentChange: setKbContent,
    onSaveKbDoc: handleSaveKbDoc,
  };

  return (
    <div className={`layout ${isRightSidebarOpen ? "with-right-sidebar" : ""}`}>
      <Sidebar
        roomName={roomName}
        roomId={roomId}
        members={members}
        receiptByMemberId={receiptByMemberId}
        quotas={quotas}
        isAdmin={isAdmin}
        muse={muse}
        wakeStatuses={wakeStatuses}
        onMuseMode={handleMuseMode}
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
                className={`tab-btn ${activeTab === "chat" && !rightPanel ? "active" : ""}`}
                onClick={() => { setActiveTab("chat"); setRightPanel(null); }}
              >
                <ChatIcon size={15} />
                <span>群聊</span>
              </button>
              <button
                type="button"
                className={`tab-btn ${
                  activeTab === "tasks" || (activeTab === "chat" && rightPanel === "tasks")
                    ? "active"
                    : ""
                }`}
                onClick={() => {
                  if (activeTab === "chat" && window.matchMedia("(min-width: 1080px)").matches) {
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
                  if (activeTab === "chat" && window.matchMedia("(min-width: 1080px)").matches) {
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
                className="btn btn-secondary btn-sm dock-button"
                onClick={() => {
                  setRightPanel(activeTab);
                  setActiveTab("chat");
                }}
              >
                停靠右侧栏
              </button>
            )}

          </div>
          <div className="connection">
            <span className="status-pill" role="status">
              <i className={`dot ${connState}`} />
              {connState === "connected" ? "已连接" : connState === "connecting" ? "连接中…" : "正在重连"}
            </span>
            <button className="text-action" onClick={() => {
              if (confirm("退出房间并清除此设备上的令牌？")) leave();
            }}>退出</button>
          </div>
        </header>

        {error && <div className="error-banner" role="alert">{error}
          <button className="icon-btn" aria-label="关闭错误提示" onClick={() => setError(null)}><CloseIcon /></button>
        </div>}

        {activeTab === "chat" ? (
          <Chat files={files} setFiles={setFiles} token={token} thinking={thinking} messages={messages} members={memberById} actorId={actorId} readReceipts={readReceipts}
            relays={relays} relayOrder={relayOrder} setRelayOrder={setRelayOrder} onCancelRelay={handleCancelRelay}
            draft={draft} setDraft={setDraft} sending={sending} onSend={handleSend}
            reply={reply} setReply={setReply} inputRef={inputRef} onMention={insertMention} />
        ) : activeTab === "tasks" ? (
          <TasksView {...tasksViewProps} />
        ) : (
          <KbView {...kbViewProps} />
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
              <TasksView docked {...tasksViewProps} />
            ) : (
              <KbView
                docked
                {...kbViewProps}
                onClearSelectedKbDoc={() => setSelectedKbDoc(null)}
              />
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
