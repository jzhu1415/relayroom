import { useMemo, useState } from "react";
import {
  TASK_TRANSITIONS,
  isArtifactUrl,
  type Member,
  type Task,
  type TaskStatus,
} from "@relayroom/shared";
import {
  CloseIcon,
  ExternalLinkIcon,
  KanbanIcon,
  ListIcon,
  PlusIcon,
  SearchIcon,
} from "./Icons";
import { MemberAvatar, resolveMemberAvatar } from "./MemberAvatar";

type TasksViewProps = {
  isAdmin: boolean;
  tasks: Task[];
  members: Member[];
  memberById: Map<string, Member>;
  taskTitle: string;
  taskDesc: string;
  taskAssignee: string;
  onTaskTitleChange: (v: string) => void;
  onTaskDescChange: (v: string) => void;
  onTaskAssigneeChange: (v: string) => void;
  onCreateTask: (e: React.FormEvent) => Promise<void> | void;
  onApproveTask: (taskId: string, approved: boolean) => Promise<void>;
  onUpdateTask: (
    taskId: string,
    payload: {
      status?: "in_progress" | "blocked" | "pending_approval" | "open";
      assigneeId?: string | null;
      note?: string;
    },
  ) => Promise<void>;
  docked?: boolean;
};

const STATUS_META: Record<
  TaskStatus,
  { label: string; colorClass: string; emptyHint: string }
> = {
  open: {
    label: "待认领",
    colorClass: "open",
    emptyHint: "暂无待认领任务",
  },
  in_progress: {
    label: "进行中",
    colorClass: "in_progress",
    emptyHint: "暂无进行中任务",
  },
  pending_approval: {
    label: "待审批",
    colorClass: "pending_approval",
    emptyHint: "暂无待审批任务",
  },
  blocked: {
    label: "已阻塞",
    colorClass: "blocked",
    emptyHint: "暂无阻塞任务",
  },
  done: {
    label: "已完成",
    colorClass: "done",
    emptyHint: "暂无已完成任务",
  },
};

const COLUMN_ORDER: TaskStatus[] = [
  "open",
  "in_progress",
  "pending_approval",
  "blocked",
  "done",
];

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  return new Date(iso).toLocaleDateString();
}

export function TasksView({
  isAdmin,
  tasks,
  members,
  memberById,
  taskTitle,
  taskDesc,
  taskAssignee,
  onTaskTitleChange,
  onTaskDescChange,
  onTaskAssigneeChange,
  onCreateTask,
  onApproveTask,
  onUpdateTask,
  docked = false,
}: TasksViewProps) {
  const [viewMode, setViewMode] = useState<"kanban" | "list">("kanban");
  const effectiveViewMode = docked ? "list" : viewMode;
  const [statusFilter, setStatusFilter] = useState<TaskStatus | "all">("all");
  const [assigneeFilter, setAssigneeFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [showCreatePanel, setShowCreatePanel] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [updatingTaskId, setUpdatingTaskId] = useState<string | null>(null);

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) ?? null,
    [tasks, selectedTaskId],
  );

  const statusCounts = useMemo(() => {
    const counts: Record<TaskStatus, number> = {
      open: 0,
      in_progress: 0,
      pending_approval: 0,
      blocked: 0,
      done: 0,
    };
    for (const t of tasks) {
      counts[t.status] = (counts[t.status] ?? 0) + 1;
    }
    return counts;
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tasks.filter((t) => {
      if (effectiveViewMode === "list" && statusFilter !== "all" && t.status !== statusFilter) {
        return false;
      }
      if (assigneeFilter === "__unassigned__" && t.assigneeId !== null) {
        return false;
      }
      if (
        assigneeFilter !== "all" &&
        assigneeFilter !== "__unassigned__" &&
        t.assigneeId !== assigneeFilter
      ) {
        return false;
      }
      if (q) {
        const hay = `${t.title} ${t.description} ${t.resultSummary ?? ""} ${t.id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, effectiveViewMode, statusFilter, assigneeFilter, searchQuery]);

  const tasksByStatus = useMemo(() => {
    const grouped: Record<TaskStatus, Task[]> = {
      open: [],
      in_progress: [],
      pending_approval: [],
      blocked: [],
      done: [],
    };
    for (const t of filteredTasks) {
      grouped[t.status].push(t);
    }
    return grouped;
  }, [filteredTasks]);

  const resolveAssignee = (assigneeId: string | null) => {
    if (!assigneeId) return null;
    return memberById.get(assigneeId) ?? null;
  };

  const handleStatusChange = async (
    taskId: string,
    nextStatus: "in_progress" | "blocked" | "pending_approval" | "open",
  ) => {
    setUpdatingTaskId(taskId);
    try {
      await onUpdateTask(taskId, { status: nextStatus });
    } finally {
      setUpdatingTaskId(null);
    }
  };

  const handleAssigneeChange = async (taskId: string, nextAssignee: string | null) => {
    setUpdatingTaskId(taskId);
    try {
      await onUpdateTask(taskId, { assigneeId: nextAssignee });
    } finally {
      setUpdatingTaskId(null);
    }
  };

  const renderTaskCard = (t: Task, compact = false) => {
    const assignee = resolveAssignee(t.assigneeId);
    const leaseHolder = t.leaseOwner ? memberById.get(t.leaseOwner) : null;
    const statusInfo = STATUS_META[t.status];

    return (
      <article
        key={t.id}
        className={`task-card ${compact ? "kanban-card" : ""}`}
        tabIndex={0}
        onKeyDown={e => {
          if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setSelectedTaskId(t.id);
          }
        }}
        onClick={() => setSelectedTaskId(t.id)}
      >
        <header className="task-card-top">
          <span className="task-id-pill">#{t.id.slice(0, 6)}</span>
          <span className={`badge ${statusInfo.colorClass}`}>{statusInfo.label}</span>
          <span className="task-time">{formatRelativeTime(t.updatedAt)}</span>
        </header>

        <h3 className="task-card-title">{t.title}</h3>

        {t.description && (
          <p className={`task-card-desc ${compact ? "line-clamp-2" : ""}`}>
            {t.description}
          </p>
        )}

        {t.resultSummary && (
          <div className="task-result-box">
            <span className="task-result-label">结果</span>
            <span className={compact ? "line-clamp-2" : ""}>{t.resultSummary}</span>
          </div>
        )}

        <footer className="task-card-footer">
          <div className="task-assignee">
            {assignee ? (
              <>
                <MemberAvatar
                  name={assignee.name}
                  avatarUrl={resolveMemberAvatar(assignee)}
                  size="xs"
                  role={assignee.role}
                />
                <span>@{assignee.name}</span>
              </>
            ) : t.assigneeId ? (
              <span className="muted">@{t.assigneeId}</span>
            ) : (
              <span className="muted">未指派</span>
            )}
            {t.leaseOwner && (
              <span className="lease-pill" title={`租约持有: ${leaseHolder?.name ?? t.leaseOwner}`}>
                租约中
              </span>
            )}
          </div>

          {t.artifactUrl && isArtifactUrl(t.artifactUrl) && (
            <a
              className="artifact-link"
              href={t.artifactUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
            >
              <span>产物</span>
              <ExternalLinkIcon size={12} />
            </a>
          )}
        </footer>

        {isAdmin && t.status === "pending_approval" && (
          <div
            className="task-approval-bar"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void onApproveTask(t.id, true)}
            >
              审批通过
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => void onApproveTask(t.id, false)}
            >
              退回修改
            </button>
          </div>
        )}
      </article>
    );
  };

  return (
    <section className={`tasks-workspace ${docked ? "docked" : ""}`}>
      <div className="workspace-toolbar">
        <div className="toolbar-left">
          <div className="search-input-wrap">
            <SearchIcon size={15} className="search-icon" />
            <input
              className="input search-input"
              aria-label="搜索任务" value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索任务标题、描述或 ID…"
            />
          </div>

          <select
            className="select"
            aria-label="按负责人筛选" value={assigneeFilter}
            onChange={(e) => setAssigneeFilter(e.target.value)}
          >
            <option value="all">全部负责人</option>
            <option value="__unassigned__">未指派</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                @{m.name} ({m.platform})
              </option>
            ))}
          </select>
        </div>

        <div className="toolbar-right">
          {!docked && (
            <div className="view-toggle">
              <button
                type="button"
                className={`view-toggle-btn ${viewMode === "kanban" ? "active" : ""}`}
                onClick={() => setViewMode("kanban")}
              >
                <KanbanIcon size={15} />
                <span>看板</span>
              </button>
              <button
                type="button"
                className={`view-toggle-btn ${viewMode === "list" ? "active" : ""}`}
                onClick={() => setViewMode("list")}
              >
                <ListIcon size={15} />
                <span>列表</span>
              </button>
            </div>
          )}

          <button type="button" className="btn" onClick={() => setShowCreatePanel(prev => !prev)}>
            <PlusIcon size={15} />
            <span>新建任务</span>
          </button>
        </div>
      </div>

      <div className="task-stats-bar">
        <button
          type="button"
          className={`stat-chip ${statusFilter === "all" ? "active" : ""}`}
          onClick={() => {
            setStatusFilter("all");
            if (!docked && viewMode === "kanban") setViewMode("list");
          }}
        >
          <span>全部</span>
          <span className="stat-count">{tasks.length}</span>
        </button>
        {COLUMN_ORDER.map((status) => {
          const info = STATUS_META[status];
          return (
            <button
              key={status}
              type="button"
              className={`stat-chip ${effectiveViewMode === "list" && statusFilter === status ? "active" : ""}`}
              onClick={() => {
                setStatusFilter(status);
                if (!docked) setViewMode("list");
              }}
            >
              <span className={`status-dot ${info.colorClass}`} />
              <span>{info.label}</span>
              <span className="stat-count">{statusCounts[status]}</span>
            </button>
          );
        })}
      </div>

      {showCreatePanel && (
        <form
          className="task-create-panel"
          onSubmit={async (e) => {
            await onCreateTask(e);
            setShowCreatePanel(false);
          }}
        >
          <div className="panel-header">
            <h3>派发新任务</h3>
            <button
              type="button"
              className="icon-btn"
              aria-label="取消新建任务"
              onClick={() => setShowCreatePanel(false)}
            >
              <CloseIcon size={16} />
            </button>
          </div>
          <div className="task-form-row">
            <input
              className="input"
              style={{ flex: 2 }}
              aria-label="任务标题" value={taskTitle}
              onChange={(e) => onTaskTitleChange(e.target.value)}
              placeholder="任务标题（例如：修复 WebSocket 重连竞态）"
              required
            />
            <select
              className="select"
              style={{ flex: 1 }}
              aria-label="任务负责人" value={taskAssignee}
              onChange={(e) => onTaskAssigneeChange(e.target.value)}
            >
              <option value="">不指定（待认领）</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  @{m.name} ({m.platform})
                </option>
              ))}
            </select>
          </div>
          <textarea
            className="input task-desc-input"
            aria-label="任务描述" value={taskDesc}
            onChange={(e) => onTaskDescChange(e.target.value)}
            placeholder="任务描述、验收标准或上下文说明（可选）"
            rows={2}
          />
          <div className="task-create-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowCreatePanel(false)}
            >
              取消
            </button>
            <button className="btn" type="submit" disabled={!taskTitle.trim()}>
              派发任务
            </button>
          </div>
        </form>
      )}

      {tasks.length === 0 ? (
        <div className="empty-state-card">
          <div className="empty-state-title">暂无任务</div>
          <p>点击右上角「新建任务」派发任务，或让群里的 Agent 主动认领协作。</p>
        </div>
      ) : effectiveViewMode === "kanban" ? (
        <div className="kanban-board">
          {COLUMN_ORDER.map((status) => {
            const colTasks = tasksByStatus[status];
            const info = STATUS_META[status];
            return (
              <div key={status} className="kanban-column">
                <header className="kanban-column-header">
                  <div className="kanban-column-title">
                    <span className={`status-dot ${info.colorClass}`} />
                    <span>{info.label}</span>
                  </div>
                  <span className="count-pill">{colTasks.length}</span>
                </header>
                <div className="kanban-column-body">
                  {colTasks.length === 0 ? (
                    <div className="kanban-empty">{info.emptyHint}</div>
                  ) : (
                    colTasks.map((t) => renderTaskCard(t, true))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="task-list-view">
          {filteredTasks.length === 0 ? (
            <div className="empty-state-card">
              <div className="empty-state-title">没有匹配的任务</div>
              <p>尝试调整搜索词或筛选条件。</p>
            </div>
          ) : (
            filteredTasks.map((t) => renderTaskCard(t, false))
          )}
        </div>
      )}

      {selectedTask && (
        <div
          className="modal-backdrop"
          onClick={() => setSelectedTaskId(null)}
        >
          <div
            className="modal-dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="modal-header">
              <div className="modal-title-wrap">
                <span className="task-id-pill">#{selectedTask.id.slice(0, 8)}</span>
                <span className={`badge ${STATUS_META[selectedTask.status].colorClass}`}>
                  {STATUS_META[selectedTask.status].label}
                </span>
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭任务详情"
                onClick={() => setSelectedTaskId(null)}
              >
                <CloseIcon size={18} />
              </button>
            </header>

            <div className="modal-body">
              <h2 className="modal-task-title">{selectedTask.title}</h2>

              <div className="modal-controls-grid">
                <label className="field-group">
                  <span className="field-label">负责人</span>
                  <select
                    className="select"
                    disabled={(!isAdmin && selectedTask.status === "pending_approval") || updatingTaskId === selectedTask.id}
                    value={selectedTask.assigneeId ?? ""}
                    onChange={(e) =>
                      void handleAssigneeChange(
                        selectedTask.id,
                        e.target.value ? e.target.value : null,
                      )
                    }
                  >
                    <option value="">未指派</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        @{m.name} ({m.platform})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field-group">
                  <span className="field-label">状态流转</span>
                  <select
                    className="select"
                    disabled={
                      (!isAdmin && selectedTask.status === "pending_approval") ||
                      updatingTaskId === selectedTask.id ||
                      TASK_TRANSITIONS[selectedTask.status].filter(
                        (s) => s !== "done",
                      ).length === 0
                    }
                    value={selectedTask.status}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (
                        next === "open" ||
                        next === "in_progress" ||
                        next === "blocked" ||
                        next === "pending_approval"
                      ) {
                        void handleStatusChange(selectedTask.id, next);
                      }
                    }}
                  >
                    <option value={selectedTask.status}>
                      {STATUS_META[selectedTask.status].label}（当前）
                    </option>
                    {TASK_TRANSITIONS[selectedTask.status]
                      .filter((s) => s !== "done")
                      .map((nextStatus) => (
                        <option key={nextStatus} value={nextStatus}>
                          变更为：{STATUS_META[nextStatus].label}
                        </option>
                      ))}
                  </select>
                </label>
              </div>

              <div className="modal-section">
                <div className="field-label">任务描述</div>
                <div className="modal-text-box">
                  {selectedTask.description || "暂无描述"}
                </div>
              </div>

              {selectedTask.resultSummary && (
                <div className="modal-section">
                  <div className="field-label">执行结果</div>
                  <div className="modal-text-box success">
                    {selectedTask.resultSummary}
                  </div>
                </div>
              )}

              <div className="modal-meta-list">
                <div>
                  <span className="muted">创建者：</span>
                  <span>
                    {memberById.get(selectedTask.createdBy)?.name ?? selectedTask.createdBy}
                  </span>
                </div>
                {selectedTask.leaseOwner && (
                  <div>
                    <span className="muted">租约持有：</span>
                    <span>
                      {memberById.get(selectedTask.leaseOwner)?.name ?? selectedTask.leaseOwner}
                    </span>
                  </div>
                )}
                <div>
                  <span className="muted">更新时间：</span>
                  <span>{new Date(selectedTask.updatedAt).toLocaleString()}</span>
                </div>
                {selectedTask.artifactUrl && isArtifactUrl(selectedTask.artifactUrl) && (
                  <div>
                    <span className="muted">产物链接：</span>
                    <a
                      className="artifact-link"
                      href={selectedTask.artifactUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {selectedTask.artifactUrl}
                      <ExternalLinkIcon size={12} />
                    </a>
                  </div>
                )}
              </div>

              {isAdmin && selectedTask.status === "pending_approval" && (
                <div className="modal-approval-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void onApproveTask(selectedTask.id, true)}
                  >
                    审批通过
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => void onApproveTask(selectedTask.id, false)}
                  >
                    退回修改
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
