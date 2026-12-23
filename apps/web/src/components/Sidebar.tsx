import { useState } from "react";
import type { Member, Platform, ReadReceipt } from "@relayroom/shared";
import { CheckIcon, CloseIcon, CopyIcon, HashIcon, PlusIcon } from "./Icons";
import { MemberAvatar, resolveMemberAvatar } from "./MemberAvatar";

type SidebarProps = {
  roomName: string;
  roomId: string;
  members: Member[];
  receiptByMemberId: Map<string, ReadReceipt>;
  token: string;
  issuedToken: { name: string; token: string } | null;
  newMemberName: string;
  newMemberPlatform: Platform;
  onNewMemberNameChange: (v: string) => void;
  onNewMemberPlatformChange: (v: Platform) => void;
  onCreateMember: (e: React.FormEvent) => void;
  onRevokeMember: (memberId: string) => void;
  onInsertMention: (name: string) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
};

export function Sidebar({
  roomName,
  roomId,
  members,
  receiptByMemberId,
  token,
  issuedToken,
  newMemberName,
  newMemberPlatform,
  onNewMemberNameChange,
  onNewMemberPlatformChange,
  onCreateMember,
  onRevokeMember,
  onInsertMention,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);

  const handleCopyToken = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedToken(true);
      window.setTimeout(() => setCopiedToken(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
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
      </aside>
    </>
  );
}
