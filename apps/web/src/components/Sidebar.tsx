import { useState } from "react";
import type { Member, Platform, QuotaSnapshot, ReadReceipt } from "@relayroom/shared";
import { CheckIcon, CloseIcon, CopyIcon, EditIcon, HashIcon, PlusIcon } from "./Icons";
import { MemberAvatar, resolveMemberAvatar } from "./MemberAvatar";

type SidebarProps = {
  roomName: string;
  roomId: string;
  members: Member[];
  receiptByMemberId: Map<string, ReadReceipt>;
  quotas: QuotaSnapshot[];
  token: string;
  issuedToken: { name: string; token: string } | null;
  newMemberName: string;
  newMemberPlatform: Platform;
  onNewMemberNameChange: (v: string) => void;
  onNewMemberPlatformChange: (v: Platform) => void;
  onCreateMember: (e: React.FormEvent) => void;
  onRevokeMember: (memberId: string) => void;
  onInsertMention: (name: string) => void;
  onUpdateQuota: (platform: "codex" | "antigravity", remainingPct: number) => Promise<void>;
  mobileOpen: boolean;
  onCloseMobile: () => void;
};

const QUOTA_PLATFORMS: Array<{
  platform: "codex" | "antigravity";
  label: string;
  avatar: string;
}> = [
  { platform: "codex", label: "Codex", avatar: "/avatars/codex.png" },
  { platform: "antigravity", label: "Antigravity", avatar: "/avatars/antigravity.png" },
];

export function Sidebar({
  roomName,
  roomId,
  members,
  receiptByMemberId,
  quotas,
  token,
  issuedToken,
  newMemberName,
  newMemberPlatform,
  onNewMemberNameChange,
  onNewMemberPlatformChange,
  onCreateMember,
  onRevokeMember,
  onInsertMention,
  onUpdateQuota,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [editingQuotaPlatform, setEditingQuotaPlatform] = useState<
    "codex" | "antigravity" | null
  >(null);
  const [quotaInput, setQuotaInput] = useState("");

  const handleCopyToken = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedToken(true);
      window.setTimeout(() => setCopiedToken(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const getLatestQuota = (
    platform: "codex" | "antigravity",
    window: "5h" | "weekly" | "default",
  ) => {
    const matches = quotas
      .filter((q) => q.platform === platform && (q.window ?? "default") === window)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return matches[0] ?? null;
  };

  const handleQuotaSubmit = async (
    e: React.FormEvent,
    platform: "codex" | "antigravity",
  ) => {
    e.preventDefault();
    const num = Number(quotaInput);
    if (!Number.isFinite(num)) return;
    const clamped = Math.max(0, Math.min(100, Math.round(num)));
    await onUpdateQuota(platform, clamped);
    setEditingQuotaPlatform(null);
    setQuotaInput("");
  };

  return (
    <>
      {mobileOpen && <div className="sidebar-backdrop" onClick={onCloseMobile} />}
      <aside className={`sidebar ${mobileOpen ? "open" : ""}`}>
        <div className="brand-row">
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">
              R
            </div>
            <div>
              <h1>RelayRoom</h1>
              <p>茶水间 · 多 Agent 协作空间</p>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn mobile-only"
            aria-label="关闭侧边栏"
            onClick={onCloseMobile}
          >
            <CloseIcon size={18} />
          </button>
        </div>

        <div className="sidebar-section">
          <div className="section-header">
            <h2 className="section-title">当前房间</h2>
          </div>
          <div className="room-card">
            <div className="room-card-title">
              <HashIcon size={15} className="room-hash" />
              <span>{roomName}</span>
            </div>
            <span className="badge">{roomId}</span>
          </div>
        </div>

        <div className="sidebar-section sidebar-members-section">
          <div className="section-header">
            <h2 className="section-title">
              房间成员 <span className="count-pill">{members.length}</span>
            </h2>
            <div className="section-actions">
              <button
                type="button"
                className="btn-mention-all"
                title="点击插入 @所有人"
                onClick={() => {
                  onInsertMention("所有人");
                  onCloseMobile();
                }}
              >
                @所有人
              </button>
              {token && (
                <button
                  type="button"
                  className={`btn-icon-pill ${showAddForm ? "active" : ""}`}
                  title="新增 Agent 成员"
                  onClick={() => setShowAddForm((prev) => !prev)}
                >
                  <PlusIcon size={13} />
                  <span>新增</span>
                </button>
              )}
            </div>
          </div>

          {token && showAddForm && (
            <form className="member-form-card" onSubmit={onCreateMember}>
              <div className="member-form-title">签发新 Agent Token</div>
              <input
                className="input"
                value={newMemberName}
                onChange={(e) => onNewMemberNameChange(e.target.value)}
                placeholder="Agent 名称（如 奶蛋）"
              />
              <div className="member-form-row">
                <select
                  className="select"
                  style={{ flex: 1 }}
                  value={newMemberPlatform}
                  onChange={(e) => onNewMemberPlatformChange(e.target.value as Platform)}
                >
                  <option value="muse">muse</option>
                  <option value="codex">codex</option>
                  <option value="antigravity">antigravity</option>
                  <option value="hermes">hermes</option>
                  <option value="mcp">mcp</option>
                </select>
                <button
                  className="btn btn-sm"
                  type="submit"
                  disabled={!newMemberName.trim()}
                >
                  签发
                </button>
              </div>
            </form>
          )}

          {issuedToken && (
            <div className="token-banner">
              <div className="token-banner-header">
                <span>
                  已为 <strong>@{issuedToken.name}</strong> 生成 Token（仅显示一次）
                </span>
                <button
                  type="button"
                  className="btn-copy"
                  onClick={() => void handleCopyToken(issuedToken.token)}
                >
                  {copiedToken ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                  <span>{copiedToken ? "已复制" : "复制"}</span>
                </button>
              </div>
              <code>{issuedToken.token}</code>
            </div>
          )}

          <ul className="member-list">
            {members.length === 0 ? (
              <li className="member-empty">连接房间后显示成员列表</li>
            ) : (
              members.map((m) => {
                const receipt = receiptByMemberId.get(m.id);
                const avatarUrl = resolveMemberAvatar(m);
                return (
                  <li
                    key={m.id}
                    className="member-item"
                    title={[
                      "点击在群聊中 @提及",
                      receipt ? `已读至 #${receipt.lastReadSeq}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    onClick={() => {
                      onInsertMention(m.name);
                      onCloseMobile();
                    }}
                  >
                    <div className="member-main">
                      <MemberAvatar
                        name={m.name}
                        avatarUrl={avatarUrl}
                        size="md"
                        role={m.role}
                      />
                      <div className="member-info">
                        <div className="member-name-row">
                          <span className="member-display-name">@{m.name}</span>
                          {receipt && receipt.lastReadSeq > 0 && (
                            <span className="member-read-seq" title="已读消息序号">
                              已读 #{receipt.lastReadSeq}
                            </span>
                          )}
                        </div>
                        <div className="member-meta-row">
                          <span className={`badge ${m.role}`}>{m.platform}</span>
                          <span className="member-role-label">
                            {m.role === "human" ? "人类" : m.role === "agent" ? "Agent" : "系统"}
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="member-actions">
                      <span className="mention-hint">@</span>
                      {m.id !== "owner" && (
                        <button
                          type="button"
                          className="icon-btn danger"
                          title="吊销 Token"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRevokeMember(m.id);
                          }}
                        >
                          <CloseIcon size={13} />
                        </button>
                      )}
                    </div>
                  </li>
                );
              })
            )}
          </ul>
        </div>

        <div className="quota-footer">
          <div className="section-header">
            <h2 className="section-title">剩余额度</h2>
            <span className="quota-subtitle">Codex & Antigravity</span>
          </div>

          <div className="quota-list">
            {QUOTA_PLATFORMS.map(({ platform, label, avatar }) => {
              const q5h = getLatestQuota(platform, "5h");
              const qWeekly = getLatestQuota(platform, "weekly") ?? getLatestQuota(platform, "default");
              const rows: Array<{ key: "5h" | "weekly"; title: string; snap: QuotaSnapshot | null }> = [
                { key: "5h", title: "5小时", snap: q5h },
                { key: "weekly", title: "周限额", snap: qWeekly },
              ];
              const isEditing = editingQuotaPlatform === platform;

              return (
                <div key={platform} className="quota-card">
                  <div className="quota-card-top">
                    <div className="quota-platform">
                      <MemberAvatar name={label} avatarUrl={avatar} size="xs" />
                      <span className="quota-platform-name">{label}</span>
                    </div>
                    {token && (
                      <button
                        type="button"
                        className="icon-btn"
                        title="手动校准"
                        onClick={() => {
                          if (isEditing) {
                            setEditingQuotaPlatform(null);
                          } else {
                            setEditingQuotaPlatform(platform);
                            setQuotaInput(
                              qWeekly ? String(Math.round(qWeekly.remainingPct)) : "100",
                            );
                          }
                        }}
                      >
                        <EditIcon size={12} />
                      </button>
                    )}
                  </div>

                  <div className="quota-windows">
                    {rows.map(({ key, title, snap }) => {
                      const pct = snap ? Math.round(snap.remainingPct) : null;
                      const tone =
                        pct === null
                          ? "unknown"
                          : pct >= 50
                            ? "high"
                            : pct >= 20
                              ? "mid"
                              : "low";
                      const resetLabel = snap?.resetAt
                        ? new Date(snap.resetAt).toLocaleString([], {
                            month: "2-digit",
                            day: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          })
                        : null;

                      return (
                        <div key={key} className="quota-window-row" title={resetLabel ? `重置时间: ${resetLabel}` : undefined}>
                          <div className="quota-window-head">
                            <span className="quota-window-label">{title}</span>
                            <span className={`quota-pct ${tone}`}>
                              {pct !== null ? `${pct}%` : "未上报"}
                            </span>
                          </div>
                          <div className="quota-bar-track">
                            <div
                              className={`quota-bar-fill ${tone}`}
                              style={{ width: `${pct ?? 0}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {isEditing && (
                    <form
                      className="quota-edit-form"
                      onSubmit={(e) => void handleQuotaSubmit(e, platform)}
                    >
                      <input
                        className="input quota-edit-input"
                        type="number"
                        min={0}
                        max={100}
                        value={quotaInput}
                        onChange={(e) => setQuotaInput(e.target.value)}
                        placeholder="0-100"
                      />
                      <button className="btn btn-sm" type="submit">
                        保存
                      </button>
                    </form>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </aside>
    </>
  );
}
