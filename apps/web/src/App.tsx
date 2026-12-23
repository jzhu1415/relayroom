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
  type Task,
  type WsServerEvent,
} from "@relayroom/shared";
import { BookIcon, ChatIcon, CloseIcon, KanbanIcon, MenuIcon } from "./components/Icons";
import { Chat } from "./components/Chat";
import { KbView } from "./components/KbView";
import { MemberAvatar, resolveMemberAvatar } from "./components/MemberAvatar";
import { Sidebar } from "./components/Sidebar";
import { TasksView } from "./components/TasksView";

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
      setMessages(prev => {
        const combined = new Map([...prev, ...msgData.messages].map(m => [m.id, m]));
        return [...combined.values()].sort((a, b) => a.seq - b.seq);
      });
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
            setMessages((prev) => {
              if (prev.some((m) => m.id === data.message.id)) return prev;
              return [...prev, data.message].sort((a, b) => a.seq - b.seq);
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
  }, [token, roomId, loadRoomData]);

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
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(memberId)}/muse`, {
        method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      if (!res.ok) throw new Error("收件设置保存失败");
      setMuse(((await res.json()) as { muse: MuseStatus[] }).muse);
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
        body: JSON.stringify({ content, replyToId: reply?.id }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `Send failed (${res.status})`);
      }
      const data = (await res.json()) as { message: Message };
      setMessages((prev) =>
        prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message].sort((a, b) => a.seq - b.seq),
      );
      setDraft("");
      setReply(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message");
    } finally {
      setSending(false);
      requestAnimationFrame(() => inputRef.current?.focus());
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
    member: Member,
    window: QuotaWindow,
    remainingPct: number,
  ) => {
    setError(null);
    try {
      const res = await fetch(`/api/rooms/${encodeURIComponent(roomId)}/quotas`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          memberId: member.id,
          window,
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
          <Chat messages={messages} members={memberById} actorId={actorId} readReceipts={readReceipts}
            draft={draft} setDraft={setDraft} sending={sending} onSend={handleSend}
            reply={reply} setReply={setReply} inputRef={inputRef} onMention={insertMention} />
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
