import { Fragment, useMemo, useState, type ReactNode } from "react";
import type { KbDocument, KbSearchResult } from "@relayroom/shared";
import {
  BookIcon,
  CheckIcon,
  CopyIcon,
  EditIcon,
  PlusIcon,
  SearchIcon,
} from "./Icons";

type KbViewProps = {
  kbDocs: KbSearchResult[];
  kbQuery: string;
  selectedKbDoc: KbDocument | null;
  kbEditingId: string | null;
  kbTitle: string;
  kbTagsInput: string;
  kbContent: string;
  kbSaving: boolean;
  onKbQueryChange: (v: string) => void;
  onSearchKb: (queryText?: string) => Promise<void>;
  onOpenKbDoc: (docId: string) => Promise<void>;
  onStartNewKbDoc: () => void;
  onStartEditKbDoc: (doc: KbDocument) => void;
  onCancelEditKbDoc: () => void;
  onKbTitleChange: (v: string) => void;
  onKbTagsInputChange: (v: string) => void;
  onKbContentChange: (v: string) => void;
  onSaveKbDoc: (e: React.FormEvent) => Promise<void>;
  docked?: boolean;
  onClearSelectedKbDoc?: () => void;
};

function renderInlineMarkdown(text: string): ReactNode[] {
  const tokens = text.split(/(`[^`]+`|\*\*[^*]+\*\*|https?:\/\/[^\s)]+)/g);
  return tokens.map((token, i) => {
    if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
      return (
        <code key={i} className="md-inline-code">
          {token.slice(1, -1)}
        </code>
      );
    }
    if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      return <strong key={i}>{token.slice(2, -2)}</strong>;
    }
    if (token.startsWith("http://") || token.startsWith("https://")) {
      return (
        <a
          key={i}
          className="md-link"
          href={token}
          target="_blank"
          rel="noreferrer"
        >
          {token}
        </a>
      );
    }
    return <Fragment key={i}>{token}</Fragment>;
  });
}

function MarkdownPreview({ content }: { content: string }) {
  const blocks = useMemo(() => {
    const lines = content.split("\n");
    const result: ReactNode[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i]!;
      const trimmed = line.trim();

      if (trimmed.startsWith("```")) {
        const lang = trimmed.slice(3).trim();
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
          codeLines.push(lines[i]!);
          i += 1;
        }
        i += 1;
        result.push(
          <pre key={`code-${i}`} className="md-code-block">
            {lang && <div className="md-code-lang">{lang}</div>}
            <code>{codeLines.join("\n")}</code>
          </pre>,
        );
        continue;
      }

      if (trimmed.startsWith("### ")) {
        result.push(
          <h4 key={`h4-${i}`} className="md-h3">
            {renderInlineMarkdown(trimmed.slice(4))}
          </h4>,
        );
        i += 1;
        continue;
      }
      if (trimmed.startsWith("## ")) {
        result.push(
          <h3 key={`h3-${i}`} className="md-h2">
            {renderInlineMarkdown(trimmed.slice(3))}
          </h3>,
        );
        i += 1;
        continue;
      }
      if (trimmed.startsWith("# ")) {
        result.push(
          <h2 key={`h2-${i}`} className="md-h1">
            {renderInlineMarkdown(trimmed.slice(2))}
          </h2>,
        );
        i += 1;
        continue;
      }

      if (trimmed.startsWith("> ")) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i]!.trim().startsWith("> ")) {
          quoteLines.push(lines[i]!.trim().slice(2));
          i += 1;
        }
        result.push(
          <blockquote key={`bq-${i}`} className="md-blockquote">
            {quoteLines.map((ql, idx) => (
              <div key={idx}>{renderInlineMarkdown(ql)}</div>
            ))}
          </blockquote>,
        );
        continue;
      }

      if (/^[-*]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i]!.trim())) {
          items.push(lines[i]!.trim().replace(/^[-*]\s+/, ""));
          i += 1;
        }
        result.push(
          <ul key={`ul-${i}`} className="md-list">
            {items.map((item, idx) => (
              <li key={idx}>{renderInlineMarkdown(item)}</li>
            ))}
          </ul>,
        );
        continue;
      }

      if (/^\d+\.\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i]!.trim())) {
          items.push(lines[i]!.trim().replace(/^\d+\.\s+/, ""));
          i += 1;
        }
        result.push(
          <ol key={`ol-${i}`} className="md-list">
            {items.map((item, idx) => (
              <li key={idx}>{renderInlineMarkdown(item)}</li>
            ))}
          </ol>,
        );
        continue;
      }

      if (trimmed === "---" || trimmed === "***") {
        result.push(<hr key={`hr-${i}`} className="md-hr" />);
        i += 1;
        continue;
      }

      if (trimmed === "") {
        i += 1;
        continue;
      }

      const paraLines: string[] = [];
      while (
        i < lines.length &&
        lines[i]!.trim() !== "" &&
        !lines[i]!.trim().startsWith("#") &&
        !lines[i]!.trim().startsWith("```") &&
        !lines[i]!.trim().startsWith("> ") &&
        !/^[-*]\s+/.test(lines[i]!.trim()) &&
        !/^\d+\.\s+/.test(lines[i]!.trim())
      ) {
        paraLines.push(lines[i]!);
        i += 1;
      }
      result.push(
        <p key={`p-${i}`} className="md-p">
          {renderInlineMarkdown(paraLines.join(" "))}
        </p>,
      );
    }

    return result;
  }, [content]);

  return <div className="md-body">{blocks}</div>;
}

export function KbView({
  kbDocs,
  kbQuery,
  selectedKbDoc,
  kbEditingId,
  kbTitle,
  kbTagsInput,
  kbContent,
  kbSaving,
  onKbQueryChange,
  onSearchKb,
  onOpenKbDoc,
  onStartNewKbDoc,
  onStartEditKbDoc,
  onCancelEditKbDoc,
  onKbTitleChange,
  onKbTagsInputChange,
  onKbContentChange,
  onSaveKbDoc,
  docked = false,
  onClearSelectedKbDoc,
}: KbViewProps) {
  const [selectedTag, setSelectedTag] = useState<string>("all");
  const [rawMode, setRawMode] = useState(false);
  const [editorTab, setEditorTab] = useState<"write" | "preview">("write");
  const [copiedDoc, setCopiedDoc] = useState(false);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const doc of kbDocs) {
      for (const tag of doc.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [kbDocs]);

  const visibleDocs = useMemo(() => {
    if (selectedTag === "all") return kbDocs;
    return kbDocs.filter((d) => d.tags.includes(selectedTag));
  }, [kbDocs, selectedTag]);

  const handleCopyDoc = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedDoc(true);
      window.setTimeout(() => setCopiedDoc(false), 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  const showDetailOnlyInDocked = docked && (Boolean(kbEditingId) || Boolean(selectedKbDoc));

  return (
    <section className={`kb-workspace ${docked ? "docked" : ""}`}>
      {!showDetailOnlyInDocked && (
        <>
          <div className="workspace-toolbar">
            <form
              className="kb-search-form"
              onSubmit={(e) => {
                e.preventDefault();
                void onSearchKb(kbQuery);
              }}
            >
              <div className="search-input-wrap" style={{ flex: 1 }}>
                <SearchIcon size={15} className="search-icon" />
                <input
                  className="input search-input"
                  aria-label="搜索知识库" value={kbQuery}
                  onChange={(e) => onKbQueryChange(e.target.value)}
                  placeholder="搜索知识库标题、正文或标签…"
                />
              </div>
              <button className="btn btn-secondary" type="submit">
                搜索
              </button>
              {kbQuery && (
                <button
                  className="btn btn-secondary"
                  type="button"
                  onClick={() => {
                    onKbQueryChange("");
                    void onSearchKb("");
                  }}
                >
                  清空
                </button>
              )}
            </form>

            <div className="toolbar-right">
              {!docked && (
                <span className="kb-security-pill" title="共享知识库对当前房间所有成员可读可写，仅作参考资料">
                  房间共享 · 仅作参考
                </span>
              )}
              <button className="btn" type="button" onClick={onStartNewKbDoc}>
                <PlusIcon size={15} />
                <span>新建文档</span>
              </button>
            </div>
          </div>

          {allTags.length > 0 && (
            <div className="kb-tags-bar">
              <button
                type="button"
                className={`tag-filter-chip ${selectedTag === "all" ? "active" : ""}`}
                onClick={() => setSelectedTag("all")}
              >
                全部 ({kbDocs.length})
              </button>
              {allTags.map(([tag, count]) => (
                <button
                  key={tag}
                  type="button"
                  className={`tag-filter-chip ${selectedTag === tag ? "active" : ""}`}
                  onClick={() => setSelectedTag(selectedTag === tag ? "all" : tag)}
                >
                  #{tag} <span className="tag-count">{count}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      <div className={`kb-split ${docked ? "docked" : ""}`}>
        {(!docked || !showDetailOnlyInDocked) && (
          <div className="kb-sidebar-list">
          {visibleDocs.length === 0 ? (
            <div className="empty-state-card compact">
              <div className="empty-state-title">暂无知识库文档</div>
              <p>点击右上角「新建文档」或让 Agent 使用 kb_write 写入。</p>
            </div>
          ) : (
            visibleDocs.map((doc) => {
              const isSelected = selectedKbDoc?.id === doc.id && !kbEditingId;
              return (
                <article
                  key={doc.id}
                  className={`kb-doc-item ${isSelected ? "selected" : ""}`}
                  tabIndex={0}
                  role="button"
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void onOpenKbDoc(doc.id);
                    }
                  }}
                  onClick={() => void onOpenKbDoc(doc.id)}
                >
                  <div className="kb-doc-item-header">
                    <h4 className="kb-doc-item-title">{doc.title}</h4>
                    <span className="kb-doc-item-time">
                      {new Date(doc.updatedAt).toLocaleDateString()}
                    </span>
                  </div>
                  <p className="kb-doc-item-summary">{doc.summary}</p>
                  <div className="kb-doc-item-footer">
                    <span className="kb-author">@{doc.updatedBy}</span>
                    <div className="kb-item-tags">
                      {doc.tags.slice(0, 3).map((tag) => (
                        <span key={tag} className="badge">
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </div>
                </article>
              );
            })
          )}
          </div>
        )}

        {(!docked || showDetailOnlyInDocked) && (
          <div className="kb-detail-pane">
            {docked && showDetailOnlyInDocked && (
              <div className="kb-docked-backbar">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    onCancelEditKbDoc();
                    onClearSelectedKbDoc?.();
                  }}
                >
                  ← 返回文档列表
                </button>
              </div>
            )}
          {kbEditingId ? (
            <form className="kb-editor-card" onSubmit={(e) => void onSaveKbDoc(e)}>
              <div className="kb-editor-header">
                <h3>{kbEditingId === "new" ? "新建知识库文档" : "编辑知识库文档"}</h3>
                <div className="view-toggle">
                  <button
                    type="button"
                    className={`view-toggle-btn ${editorTab === "write" ? "active" : ""}`}
                    onClick={() => setEditorTab("write")}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className={`view-toggle-btn ${editorTab === "preview" ? "active" : ""}`}
                    onClick={() => setEditorTab("preview")}
                  >
                    预览
                  </button>
                </div>
              </div>

              <div className="kb-editor-fields">
                <input
                  className="input kb-title-input"
                  aria-label="文档标题" value={kbTitle}
                  onChange={(e) => onKbTitleChange(e.target.value)}
                  placeholder="输入文档标题…"
                  required
                />
                <input
                  className="input"
                  aria-label="文档标签" value={kbTagsInput}
                  onChange={(e) => onKbTagsInputChange(e.target.value)}
                  placeholder="标签（逗号分隔，例如：部署, W4, 架构）"
                />
              </div>

              {editorTab === "write" ? (
                <textarea
                  className="kb-textarea"
                  aria-label="文档正文" value={kbContent}
                  onChange={(e) => onKbContentChange(e.target.value)}
                  placeholder="支持 Markdown 格式（# 标题、``` 代码块、- 列表、**加粗**）…"
                  required
                />
              ) : (
                <div className="kb-editor-preview">
                  {kbContent.trim() ? (
                    <MarkdownPreview content={kbContent} />
                  ) : (
                    <div className="muted">暂无正文内容可预览</div>
                  )}
                </div>
              )}

              <div className="kb-editor-actions">
                <button
                  className="btn btn-secondary"
                  type="button"
                  onClick={onCancelEditKbDoc}
                >
                  取消
                </button>
                <button className="btn" type="submit" disabled={kbSaving}>
                  {kbSaving ? "保存中..." : "保存文档"}
                </button>
              </div>
            </form>
          ) : selectedKbDoc ? (
            <article className="kb-reader-card">
              <header className="kb-reader-header">
                <div className="kb-reader-title-block">
                  <h2>{selectedKbDoc.title}</h2>
                  <div className="kb-reader-meta">
                    <span>创建者：@{selectedKbDoc.createdBy}</span>
                    <span>最后更新：@{selectedKbDoc.updatedBy}</span>
                    <span>{new Date(selectedKbDoc.updatedAt).toLocaleString()}</span>
                  </div>
                  {selectedKbDoc.tags.length > 0 && (
                    <div className="kb-reader-tags">
                      {selectedKbDoc.tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          className="tag-filter-chip small"
                          onClick={() => setSelectedTag(tag)}
                        >
                          #{tag}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="kb-reader-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setRawMode((prev) => !prev)}
                  >
                    {rawMode ? "渲染视图" : "原文"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void handleCopyDoc(selectedKbDoc.content)}
                  >
                    {copiedDoc ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                    <span>{copiedDoc ? "已复制" : "复制"}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => onStartEditKbDoc(selectedKbDoc)}
                  >
                    <EditIcon size={13} />
                    <span>编辑</span>
                  </button>
                </div>
              </header>

              <div className="kb-reader-body">
                {rawMode ? (
                  <pre className="kb-raw-content">{selectedKbDoc.content}</pre>
                ) : (
                  <MarkdownPreview content={selectedKbDoc.content} />
                )}
              </div>
            </article>
          ) : (
            <div className="empty-state-card">
              <BookIcon size={28} className="empty-icon" />
              <div className="empty-state-title">选择一篇文档开始阅读</div>
              <p>从左侧列表选择知识库文档，或点击右上角「新建文档」记录团队规范与沉淀。</p>
            </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
