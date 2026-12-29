import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ExternalLink,
  Globe,
  Highlighter,
  MessageSquare,
  Plus,
  Quote,
  Send,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type { Annotation, BlockItem, Citation, RagMessage, SelectionAnchor, WebSource } from '../types';
import { formatAiResultAsNoteMd, renderMarkdownRich } from '../utils/render';
import { isModifiedMouseEvent } from '../utils/router';

export type ReaderRagScope = 'entry' | 'source' | 'all';
export type ReaderWebMode = 'auto' | 'force' | 'off';

interface Props {
  entryId: string;
  sourceScope: 'public' | 'personal';
  webSearchEnabled: boolean;
  blocks: BlockItem[];
  messages: RagMessage[];
  streaming: boolean;
  scope: ReaderRagScope;
  webMode: ReaderWebMode;
  activeAnchor: SelectionAnchor | null;
  existingAnnotations: Annotation[];
  onScopeChange: (scope: ReaderRagScope) => void;
  onWebModeChange: (mode: ReaderWebMode) => void;
  onClearAnchor: () => void;
  onNewSession: () => void;
  onAsk: (question: string) => Promise<void>;
  onScrollToBlock: (blockId: string) => void;
  onOpenEntry: (entryId: string, blockId?: string | null) => void;
  onSaveMessageAsAnnotation: (payload: {
    anchor: SelectionAnchor;
    mode: 'create' | 'append';
    existingId?: string;
    noteMd: string;
  }) => Promise<Annotation | null>;
  onEditSavedAnnotation: (annotationId: string) => void;
}

function getQuickPrompts(anchor: SelectionAnchor, block: BlockItem | undefined): string[] {
  if (block?.block_type === 'code') {
    return ['解释这段代码的逻辑与作用', '关键 API 与边界注意事项', '查找书库中相关用法'];
  }
  const hasCjk = /[\u4e00-\u9fff\u3400-\u4dbf]/.test(anchor.quote_text);
  const lang = block?.detected_language || '';
  if (lang === 'classical_zh' && anchor.side === 'original') {
    return ['结合语境做白话释义', '拆解字词古义与典故出处', '对比书库其他相关论述'];
  }
  if (!hasCjk && (lang === 'en' || anchor.side === 'original')) {
    return ['结合上下文精解含义', '拆解句法结构与专业术语', '关联书库内其他条目'];
  }
  return ['深入解释核心概念与历史背景', '分析这段话在全文论证中的作用', '跨书库对比相关观点'];
}

export const ReaderRagDrawer: React.FC<Props> = ({
  entryId,
  sourceScope,
  webSearchEnabled,
  blocks,
  messages,
  streaming,
  scope,
  webMode,
  activeAnchor,
  existingAnnotations,
  onScopeChange,
  onWebModeChange,
  onClearAnchor,
  onNewSession,
  onAsk,
  onScrollToBlock,
  onOpenEntry,
  onSaveMessageAsAnnotation,
  onEditSavedAnnotation,
}) => {
  const [question, setQuestion] = useState('');
  const [savedMsgMap, setSavedMsgMap] = useState<Record<string, string>>({});
  const [savingMsgId, setSavingMsgId] = useState<string | null>(null);
  const [conflictMsg, setConflictMsg] = useState<{
    msgId: string;
    anchor: SelectionAnchor;
    existing: Annotation;
    noteMd: string;
  } | null>(null);

  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (messages.length > 0) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  useEffect(() => {
    if (activeAnchor) {
      inputRef.current?.focus();
    }
  }, [activeAnchor]);

  const anchorBlock = useMemo(
    () => (activeAnchor?.block_id ? blocks.find((b) => b.id === activeAnchor.block_id) : undefined),
    [activeAnchor?.block_id, blocks]
  );

  const quickPrompts = useMemo(
    () => (activeAnchor ? getQuickPrompts(activeAnchor, anchorBlock) : []),
    [activeAnchor, anchorBlock]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q || streaming) return;
    setQuestion('');
    await onAsk(q);
  };

  const handleCitationClick = (c: Citation) => {
    if (c.entry_id === entryId && c.block_id) {
      onScrollToBlock(c.block_id);
    } else {
      onOpenEntry(c.entry_id, c.block_id);
    }
  };

  const handleMarkdownClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    const internal = target.closest('a[data-internal-entry]') as HTMLElement | null;
    if (internal) {
      if (isModifiedMouseEvent(e)) return;
      e.preventDefault();
      const eid = internal.getAttribute('data-internal-entry');
      if (eid) onOpenEntry(eid);
    }
  };

  const handleSaveMsgAnnotation = async (msg: RagMessage) => {
    if (!msg.selection || !msg.content_md.trim() || savingMsgId) return;
    if (savedMsgMap[msg.id]) {
      onEditSavedAnnotation(savedMsgMap[msg.id]);
      return;
    }
    const anchor = msg.selection;
    const noteMd = formatAiResultAsNoteMd({
      label: '划词问答沉淀',
      contentMd: msg.content_md,
      citations: msg.citations,
      webSources: msg.web_sources,
    });
    const dup = existingAnnotations.find(
      (a) =>
        !a.is_orphaned &&
        a.block_id === anchor.block_id &&
        a.side === anchor.side &&
        a.quote_text === anchor.quote_text
    );
    if (dup) {
      setConflictMsg({ msgId: msg.id, anchor, existing: dup, noteMd });
      return;
    }
    setSavingMsgId(msg.id);
    try {
      const saved = await onSaveMessageAsAnnotation({ anchor, mode: 'create', noteMd });
      if (saved) setSavedMsgMap((prev) => ({ ...prev, [msg.id]: saved.id }));
    } finally {
      setSavingMsgId(null);
    }
  };

  const resolveConflict = async (mode: 'create' | 'append') => {
    if (!conflictMsg) return;
    setSavingMsgId(conflictMsg.msgId);
    try {
      const saved = await onSaveMessageAsAnnotation({
        anchor: conflictMsg.anchor,
        mode,
        existingId: mode === 'append' ? conflictMsg.existing.id : undefined,
        noteMd: conflictMsg.noteMd,
      });
      if (saved) {
        setSavedMsgMap((prev) => ({ ...prev, [conflictMsg.msgId]: saved.id }));
      }
      setConflictMsg(null);
    } finally {
      setSavingMsgId(null);
    }
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {/* Scope & Web Grounding Controls Bar */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2 shrink-0">
        <div className="flex items-center justify-between gap-1.5">
          <div className="inline-flex items-center bg-[var(--bg-subtle)] p-0.5 rounded-lg text-[11px]">
            {(
              [
                { id: 'entry', label: '本条目' },
                { id: 'source', label: '本书源' },
                { id: 'all', label: '全书库' },
              ] as { id: ReaderRagScope; label: string }[]
            ).map((sc) => (
              <button
                key={sc.id}
                type="button"
                onClick={() => onScopeChange(sc.id)}
                className={`px-2 py-1 rounded-md font-medium transition-colors ${
                  scope === sc.id
                    ? 'bg-[var(--bg-surface)] text-[var(--accent-text)] shadow-xs'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {sc.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onNewSession}
            className="px-2 py-1 rounded-lg sl-btn-ghost text-[11px] font-medium inline-flex items-center gap-1"
            title="开启新的条目问答会话"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新会话</span>
          </button>
        </div>

        {webSearchEnabled && (
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-[var(--ink-muted)] inline-flex items-center gap-1">
              <Globe className="w-3 h-3" />
              <span>联网查证</span>
              {sourceScope === 'personal' && webMode === 'off' && (
                <span className="text-[10px] opacity-80">（私有默认离线）</span>
              )}
            </span>
            <div className="inline-flex items-center bg-[var(--bg-subtle)] p-0.5 rounded-lg">
              {(
                [
                  { id: 'auto', label: '自动' },
                  { id: 'force', label: '强制联网' },
                  { id: 'off', label: '离线' },
                ] as { id: ReaderWebMode; label: string }[]
              ).map((wm) => (
                <button
                  key={wm.id}
                  type="button"
                  onClick={() => onWebModeChange(wm.id)}
                  className={`px-2 py-0.5 rounded font-medium transition-colors ${
                    webMode === wm.id
                      ? wm.id === 'off'
                        ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                        : 'bg-[var(--status-success-bg)] text-[var(--status-success-ink)] shadow-xs'
                      : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  {wm.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Messages Stream */}
      <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
        {messages.length === 0 && (
          <div className="text-center py-8 space-y-2">
            <MessageSquare className="w-8 h-8 text-[var(--ink-faint)] mx-auto" />
            <p className="text-xs text-[var(--ink-muted)] leading-relaxed px-3">
              划选正文点「提问」或直接发问；支持结合当前语境、跨书库检索与按需联网查证，回答可一键存为批注。
            </p>
          </div>
        )}

        {messages.map((m) => (
          <div
            key={m.id}
            className={`p-3.5 rounded-2xl ${
              m.role === 'user'
                ? 'bg-[var(--accent)] text-white ml-6'
                : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] mr-2'
            }`}
          >
            {m.role === 'user' ? (
              <div className="space-y-1.5">
                {m.selection?.quote_text && (
                  <button
                    type="button"
                    onClick={() => m.selection?.block_id && onScrollToBlock(m.selection.block_id)}
                    className="w-full text-left text-[11px] bg-white/15 hover:bg-white/25 rounded-lg px-2 py-1 border-l-2 border-white/60 line-clamp-2 transition-colors"
                    title="点击定位到原文内容块"
                  >
                    「{m.selection.quote_text}」
                  </button>
                )}
                <div className="text-[13.5px] leading-relaxed whitespace-pre-wrap break-words">{m.content_md}</div>
              </div>
            ) : (
              <>
                <div
                  onClick={handleMarkdownClick}
                  className="prose-block text-[13.5px] leading-[1.75] text-[var(--ink-reading)]"
                  dangerouslySetInnerHTML={{ __html: renderMarkdownRich(m.content_md || '检索与思考中...') }}
                />

                {m.meta?.web_warning && (
                  <div className="mt-2 px-2.5 py-1.5 rounded-lg bg-[var(--status-warn-bg)] border border-[var(--status-warn-border)] text-[var(--status-warn-ink)] text-[11px] flex items-center gap-1.5">
                    <ShieldAlert className="w-3 h-3 shrink-0" />
                    <span>{m.meta.web_warning}</span>
                  </div>
                )}

                {m.citations && m.citations.length > 0 && (
                  <div className="mt-2.5 pt-2.5 border-t border-[var(--border-subtle)] flex flex-wrap gap-1.5">
                    {m.citations.map((c) => (
                      <button
                        key={`${c.block_id}-${c.index}`}
                        type="button"
                        onClick={() => handleCitationClick(c)}
                        className="px-2 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--accent-border)] text-[var(--accent-text)] hover:bg-[var(--accent-soft)] text-[11px] font-medium transition-colors max-w-full truncate"
                        title={`${c.source_title} / ${c.entry_title}：${c.excerpt}`}
                      >
                        [{c.index}] {c.entry_id === entryId ? `块 #${c.block_index}` : `${c.entry_title}`}
                      </button>
                    ))}
                  </div>
                )}

                {m.web_sources && m.web_sources.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-[var(--border-subtle)] flex flex-wrap gap-1.5">
                    {m.web_sources.map((w: WebSource) => (
                      <a
                        key={`${w.index}-${w.url}`}
                        href={w.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2 py-1 rounded-lg bg-[var(--status-success-bg)] border border-[var(--status-success-border)] text-[var(--status-success-ink)] hover:opacity-85 text-[11px] font-medium inline-flex items-center gap-1 max-w-full"
                        title={w.snippet || w.url}
                      >
                        <Globe className="w-3 h-3 shrink-0" />
                        <span className="truncate">[W{w.index}] {w.title}</span>
                        <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                      </a>
                    ))}
                  </div>
                )}

                {/* Save AI answer as Annotation button (when anchored to a selection) */}
                {m.selection && m.content_md && !streaming && (
                  <div className="mt-2.5 pt-2 border-t border-[var(--border-subtle)] flex items-center justify-end">
                    <button
                      type="button"
                      disabled={savingMsgId === m.id}
                      onClick={() => handleSaveMsgAnnotation(m)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                        savedMsgMap[m.id]
                          ? 'bg-[var(--status-success-bg)] text-[var(--status-success-ink)] border border-[var(--status-success-border)]'
                          : 'bg-[var(--bg-surface)] border border-[var(--border-default)] text-[var(--ink-secondary)] hover:text-[var(--accent-text)] hover:border-[var(--accent-border)]'
                      }`}
                    >
                      {savedMsgMap[m.id] ? (
                        <Check className="w-3 h-3" />
                      ) : (
                        <Highlighter className="w-3 h-3" />
                      )}
                      <span>
                        {savedMsgMap[m.id]
                          ? '已存批注 · 编辑'
                          : savingMsgId === m.id
                          ? '保存中...'
                          : '存为批注'}
                      </span>
                    </button>
                  </div>
                )}

                {conflictMsg && conflictMsg.msgId === m.id && (
                  <div className="mt-2 p-2.5 rounded-xl bg-[var(--status-warn-bg)] border border-[var(--status-warn-border)] space-y-2 text-[11px]">
                    <div className="font-medium text-[var(--status-warn-ink)]">
                      该片段已有批注，要追加还是另存一条？
                    </div>
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConflictMsg(null)}
                        className="px-2 py-1 rounded-lg sl-btn-secondary"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        onClick={() => resolveConflict('create')}
                        className="px-2 py-1 rounded-lg sl-btn-secondary font-medium"
                      >
                        另存新批注
                      </button>
                      <button
                        type="button"
                        onClick={() => resolveConflict('append')}
                        className="px-2.5 py-1 rounded-lg sl-btn-primary font-medium"
                      >
                        追加到已有
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        ))}
        <div ref={endRef} />
      </div>

      {/* Selection Anchor Bar + Adaptive Quick Prompts + Input Composer */}
      <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0 safe-pb">
        {activeAnchor && (
          <div className="px-3 pt-2.5 pb-1.5 space-y-2 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70">
            <div className="flex items-start justify-between gap-2">
              <button
                type="button"
                onClick={() => activeAnchor.block_id && onScrollToBlock(activeAnchor.block_id)}
                className="min-w-0 flex-1 text-left flex items-start gap-1.5 text-[11.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                title="点击定位到原文内容块"
              >
                <Quote className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0 mt-0.5" />
                <span className="line-clamp-2 leading-snug">「{activeAnchor.quote_text}」</span>
              </button>
              <button
                type="button"
                onClick={onClearAnchor}
                className="p-0.5 rounded sl-btn-ghost shrink-0"
                title="取消引用该划选片段"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {quickPrompts.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {quickPrompts.map((p) => (
                  <button
                    key={p}
                    type="button"
                    disabled={streaming}
                    onClick={() => onAsk(p)}
                    className="px-2 py-1 rounded-lg bg-[var(--accent-soft)] hover:bg-[var(--accent)] text-[var(--accent-text)] hover:text-white text-[11px] font-medium inline-flex items-center gap-1 transition-colors disabled:opacity-45"
                  >
                    <Sparkles className="w-2.5 h-2.5 shrink-0" />
                    <span>{p}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-3 flex gap-2">
          <input
            ref={inputRef}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={activeAnchor ? '针对划选内容继续提问...' : '向当前条目或书库提问...'}
            className="flex-1 px-3.5 py-2 text-base sm:text-xs rounded-xl sl-input"
          />
          <button
            type="submit"
            disabled={streaming || !question.trim()}
            className="px-3.5 py-2 rounded-xl sl-btn-primary disabled:opacity-45 shrink-0"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
};
