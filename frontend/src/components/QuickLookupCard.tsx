import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  BookMarked,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Globe,
  Highlighter,
  Languages,
  Loader2,
  MessageSquare,
  Plus,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { api, consumeSSE } from '../api/client';
import type {
  Annotation,
  Citation,
  QuickLookupMeta,
  SearchHit,
  SelectionAnchor,
  WebSource,
} from '../types';
import { formatAiResultAsNoteMd, renderMarkdownRich } from '../utils/render';
import { isModifiedMouseEvent } from '../utils/router';

interface Props {
  entryId: string;
  sourceId: string;
  sourceScope: 'public' | 'personal';
  canManageSource: boolean;
  webSearchEnabled: boolean;
  anchor: SelectionAnchor;
  rect: { top: number; left: number; bottom: number; centerX: number };
  existingAnnotations: Annotation[];
  onClose: () => void;
  onOpenEntry: (entryId: string, blockId?: string | null) => void;
  onScrollToBlock: (blockId: string) => void;
  onSaveAnnotation: (payload: {
    mode: 'create' | 'append';
    existingId?: string;
    noteMd: string;
  }) => Promise<Annotation | null>;
  onEditSavedAnnotation: (annotationId: string) => void;
  onContinueInRag: (payload: {
    promptLabel: string;
    answerMd: string;
    citations: Citation[];
    webSources: WebSource[];
    anchor: SelectionAnchor;
  }) => Promise<void>;
  onOpenSettings: () => void;
}

type LookupMode = 'auto' | 'translate' | 'encyclopedia';
type TargetLang = 'auto' | 'zh' | 'en';
type LibraryScope = 'all' | 'source' | 'entry';
type WebMode = 'auto' | 'force' | 'off';

export const QuickLookupCard: React.FC<Props> = ({
  entryId,
  sourceId,
  sourceScope,
  canManageSource,
  webSearchEnabled,
  anchor,
  rect,
  existingAnnotations,
  onClose,
  onOpenEntry,
  onScrollToBlock,
  onSaveAnnotation,
  onEditSavedAnnotation,
  onContinueInRag,
  onOpenSettings,
}) => {
  const [reqMode, setReqMode] = useState<LookupMode>('auto');
  const [reqTargetLang, setReqTargetLang] = useState<TargetLang>('auto');
  const [webMode, setWebMode] = useState<WebMode>(() =>
    !webSearchEnabled || sourceScope === 'personal' ? 'off' : 'auto'
  );
  const [libraryScope, setLibraryScope] = useState<LibraryScope>('all');

  const [meta, setMeta] = useState<QuickLookupMeta | null>(null);
  const [contentMd, setContentMd] = useState('');
  const [streaming, setStreaming] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const [libraryHits, setLibraryHits] = useState<Citation[]>([]);
  const [hitsLoading, setHitsLoading] = useState(false);
  const [hitsExpanded, setHitsExpanded] = useState(true);

  const [webSources, setWebSources] = useState<WebSource[]>([]);
  const [webWarning, setWebWarning] = useState<string | null>(null);
  const [suggestedTerm, setSuggestedTerm] = useState<{ source_term: string; target_term: string } | null>(null);

  // Annotation save state
  const [savingAnn, setSavingAnn] = useState(false);
  const [savedAnnId, setSavedAnnId] = useState<string | null>(null);
  const [duplicateConflict, setDuplicateConflict] = useState<Annotation | null>(null);

  // Escalate to RAG drawer state
  const [continuingRag, setContinuingRag] = useState(false);

  // Add to Terminology inline state
  const [showTermForm, setShowTermForm] = useState(false);
  const [termSource, setTermSource] = useState(anchor.quote_text);
  const [termTarget, setTermTarget] = useState('');
  const [termSaving, setTermSaving] = useState(false);
  const [termSaved, setTermSaved] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const activeScopeRef = useRef<LibraryScope>(libraryScope);
  activeScopeRef.current = libraryScope;

  const existingSameQuote = useMemo(
    () =>
      existingAnnotations.find(
        (a) =>
          !a.is_orphaned &&
          a.block_id === anchor.block_id &&
          a.side === anchor.side &&
          a.quote_text === anchor.quote_text
      ) || null,
    [existingAnnotations, anchor.block_id, anchor.side, anchor.quote_text]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const runLookupStream = (nextMode: LookupMode, nextTarget: TargetLang, nextWeb: WebMode) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    setStreaming(true);
    setErrorMsg('');
    setContentMd('');
    setWebSources([]);
    setWebWarning(null);
    setSavedAnnId(null);
    setDuplicateConflict(null);

    consumeSSE(
      '/api/lookup/stream',
      {
        method: 'POST',
        body: JSON.stringify({
          entry_id: entryId,
          block_id: anchor.block_id,
          side: anchor.side,
          quote: anchor.quote_text,
          mode: nextMode,
          target_lang: nextTarget,
          library_scope: activeScopeRef.current,
          web_mode: nextWeb,
        }),
      },
      {
        signal: ctrl.signal,
        onEvent: (ev, payload) => {
          if (ev === 'meta') {
            setMeta(payload as QuickLookupMeta);
          } else if (ev === 'library_hits') {
            setLibraryHits(payload.hits || []);
          } else if (ev === 'web_sources') {
            setWebSources(payload.sources || []);
            setWebWarning(payload.warning || null);
          } else if (ev === 'delta') {
            setContentMd((prev) => prev + (payload.content || ''));
          } else if (ev === 'error') {
            setErrorMsg(payload.message || '速查失败');
            setStreaming(false);
          } else if (ev === 'done') {
            setStreaming(false);
            if (payload.suggested_term) {
              setSuggestedTerm(payload.suggested_term);
              setTermSource(payload.suggested_term.source_term || anchor.quote_text);
              setTermTarget(payload.suggested_term.target_term || '');
            }
          }
        },
        onError: (err) => {
          setErrorMsg(err.message);
          setStreaming(false);
        },
      }
    );
  };

  useEffect(() => {
    runLookupStream(reqMode, reqTargetLang, webMode);
    return () => {
      abortRef.current?.abort();
    };
  }, [entryId, anchor.block_id, anchor.side, anchor.quote_text, reqMode, reqTargetLang, webMode]);

  const handleLibraryScopeChange = async (nextScope: LibraryScope) => {
    setLibraryScope(nextScope);
    setHitsLoading(true);
    try {
      const params = new URLSearchParams({
        q: anchor.quote_text,
        scope_type: nextScope,
        limit: '6',
        use_vector: 'true',
      });
      if (nextScope === 'entry') params.set('scope_id', entryId);
      else if (nextScope === 'source') params.set('scope_id', sourceId);
      const res = await api.get<{ hits: SearchHit[] }>(`/api/search?${params.toString()}`);
      const mapped: Citation[] = (res.hits || [])
        .filter((h) => h.block_id && h.block_id !== anchor.block_id)
        .slice(0, 5)
        .map((h, idx) => ({
          index: idx + 1,
          block_id: h.block_id as string,
          entry_id: h.entry_id,
          source_id: h.source_id,
          entry_title: h.entry_title,
          source_title: h.source_title,
          block_index: h.block_index,
          excerpt: (h.translated_text || h.original_text || '').slice(0, 240),
          match_source: h.match_source,
        }));
      setLibraryHits(mapped);
    } finally {
      setHitsLoading(false);
    }
  };

  const resolvedMode = meta?.resolved_mode || (reqMode === 'auto' ? 'translate' : reqMode);
  const resolvedTargetLang = meta?.target_lang || (reqTargetLang === 'auto' ? 'zh' : reqTargetLang);

  const buildNoteMd = () =>
    formatAiResultAsNoteMd({
      label: resolvedMode === 'translate' ? '划词速查 · 语境精译' : '划词速查 · 百科查证',
      contentMd,
      citations: libraryHits,
      webSources,
    });

  const handleClickSaveAnnotation = async () => {
    if (!contentMd.trim() || savingAnn) return;
    if (savedAnnId) {
      onEditSavedAnnotation(savedAnnId);
      return;
    }
    if (existingSameQuote) {
      setDuplicateConflict(existingSameQuote);
      return;
    }
    await executeSave('create');
  };

  const executeSave = async (mode: 'create' | 'append') => {
    setSavingAnn(true);
    try {
      const saved = await onSaveAnnotation({
        mode,
        existingId: mode === 'append' ? duplicateConflict?.id : undefined,
        noteMd: buildNoteMd(),
      });
      if (saved) {
        setSavedAnnId(saved.id);
        setDuplicateConflict(null);
      }
    } finally {
      setSavingAnn(false);
    }
  };

  const handleContinue = async () => {
    if (!contentMd.trim() || continuingRag) return;
    setContinuingRag(true);
    try {
      const promptLabel =
        resolvedMode === 'translate'
          ? `【划词速查 · 精译】${anchor.quote_text}`
          : `【划词速查 · 查证】${anchor.quote_text}`;
      await onContinueInRag({
        promptLabel,
        answerMd: contentMd,
        citations: libraryHits,
        webSources,
        anchor,
      });
    } finally {
      setContinuingRag(false);
    }
  };

  const handleSaveTerm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!termSource.trim() || !termTarget.trim() || termSaving) return;
    setTermSaving(true);
    try {
      await api.post(`/api/sources/${sourceId}/terminology`, {
        source_term: termSource.trim(),
        target_term: termTarget.trim(),
        note: '来自划词速查',
      });
      setTermSaved(true);
      setShowTermForm(false);
    } finally {
      setTermSaving(false);
    }
  };

  const handleMarkdownClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    const internal = target.closest('a[data-internal-entry]') as HTMLElement | null;
    if (internal) {
      if (isModifiedMouseEvent(e)) return;
      e.preventDefault();
      const eid = internal.getAttribute('data-internal-entry');
      if (eid) {
        onOpenEntry(eid);
        onClose();
      }
    }
  };

  // Clamped desktop popover positioning (bottom sheet on mobile)
  const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 640;
  const cardW = 420;
  const estH = 440;
  const desktopStyle: React.CSSProperties | undefined = isDesktop
    ? {
        top:
          rect.bottom + estH + 16 < window.innerHeight
            ? rect.bottom + 10
            : Math.max(64, Math.min(window.innerHeight - estH - 16, rect.top - estH - 10)),
        left: Math.min(window.innerWidth - cardW - 16, Math.max(16, rect.centerX - cardW / 2)),
        width: `${cardW}px`,
      }
    : undefined;

  const canShowAddTerm =
    canManageSource &&
    anchor.quote_text.length <= 80 &&
    (meta?.detected_lang === 'en' || meta?.detected_lang === 'classical_zh' || suggestedTerm !== null);

  return (
    <div
      role="dialog"
      aria-label="划词速查"
      style={desktopStyle}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-50 bottom-0 left-0 right-0 sm:bottom-auto sm:right-auto max-h-[80dvh] sm:max-h-[72vh] sl-popover rounded-t-3xl sm:rounded-2xl flex flex-col overflow-hidden animate-slide-up"
    >
      {/* Card Header */}
      <div className="px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] space-y-2 shrink-0">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--accent-text)]">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>划词速查</span>
              {meta?.matched_term && (
                <span className="px-1.5 py-0.5 rounded-md bg-[var(--accent-soft)] text-[10px] font-medium">
                  术语表：{meta.matched_term.target_term}
                </span>
              )}
              {meta?.web_triggered && (
                <span className="px-1.5 py-0.5 rounded-md bg-[var(--status-success-bg)] text-[var(--status-success-ink)] border border-[var(--status-success-border)] text-[10px] font-medium inline-flex items-center gap-0.5">
                  <Globe className="w-2.5 h-2.5" />
                  已联网
                </span>
              )}
            </div>
            <div className="text-[13px] font-medium text-[var(--ink-primary)] line-clamp-2 leading-snug">
              「{anchor.quote_text}」
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg sl-btn-ghost shrink-0"
            aria-label="关闭速查"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode, Target Language & Web Grounding Controls */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
          <div className="flex items-center gap-1.5">
            <div className="inline-flex items-center bg-[var(--bg-subtle)] p-0.5 rounded-lg border border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setReqMode('translate')}
                className={`px-2 py-1 rounded-md font-medium flex items-center gap-1 transition-colors ${
                  resolvedMode === 'translate'
                    ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Languages className="w-3 h-3" />
                <span>精译</span>
              </button>
              <button
                type="button"
                onClick={() => setReqMode('encyclopedia')}
                className={`px-2 py-1 rounded-md font-medium flex items-center gap-1 transition-colors ${
                  resolvedMode === 'encyclopedia'
                    ? 'bg-[var(--bg-surface)] text-[var(--accent-text)] shadow-xs'
                    : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <BookOpen className="w-3 h-3" />
                <span>百科</span>
              </button>
            </div>

            {resolvedMode === 'translate' && (
              <button
                type="button"
                onClick={() => setReqTargetLang(resolvedTargetLang === 'zh' ? 'en' : 'zh')}
                className="px-2 py-1 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[var(--ink-secondary)] font-medium inline-flex items-center gap-1 transition-colors"
                title="切换翻译目标语言"
              >
                <ArrowRightLeft className="w-3 h-3" />
                <span>{resolvedTargetLang === 'en' ? '译为英文' : '译为中文'}</span>
              </button>
            )}
          </div>

          {webSearchEnabled && (
            <button
              type="button"
              onClick={() => setWebMode((prev) => (prev === 'force' ? 'off' : 'force'))}
              className={`px-2 py-1 rounded-lg border font-medium inline-flex items-center gap-1 transition-colors ${
                webMode === 'force' || meta?.web_triggered
                  ? 'bg-[var(--status-success-bg)] text-[var(--status-success-ink)] border-[var(--status-success-border)]'
                  : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)] border-[var(--border-subtle)] hover:text-[var(--ink-primary)]'
              }`}
              title={
                sourceScope === 'personal' && webMode !== 'force'
                  ? '个人空间私有书源默认关闭自动联网以保护隐私，点击手动发起联网查证'
                  : '切换联网查证'
              }
            >
              <Globe className="w-3 h-3" />
              <span>
                {webMode === 'force' || meta?.web_triggered
                  ? '联网查证中'
                  : sourceScope === 'personal'
                  ? '私有默认离线 · 点此联网'
                  : '联网查证'}
              </span>
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Card Body */}
      <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4 text-xs bg-[var(--bg-surface-elevated)]">
        {/* Error state */}
        {errorMsg ? (
          <div className="p-3 rounded-xl bg-[var(--status-danger-bg)] border border-[var(--status-danger-border)] text-[var(--status-danger-ink)] flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="leading-relaxed break-words">{errorMsg}</span>
            </div>
            <button onClick={onOpenSettings} className="underline font-semibold shrink-0">
              模型设置
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {streaming && !contentMd ? (
              <div className="flex items-center gap-2 text-[var(--ink-muted)] py-3">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-text)]" />
                <span>
                  {meta?.web_triggered ? '正在并行检索书库与联网查证...' : '正在结合上下文解析...'}
                </span>
              </div>
            ) : (
              <div
                onClick={handleMarkdownClick}
                className="prose-block text-[13.5px] leading-[1.75] text-[var(--ink-reading)]"
                dangerouslySetInnerHTML={{ __html: renderMarkdownRich(contentMd) }}
              />
            )}
          </div>
        )}

        {/* Web Grounding Warning / Fallback Notice */}
        {webWarning && (
          <div className="px-3 py-2 rounded-xl bg-[var(--status-warn-bg)] border border-[var(--status-warn-border)] text-[var(--status-warn-ink)] text-[11px] flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span>{webWarning}</span>
          </div>
        )}

        {/* External Web Grounding Sources */}
        {webSources.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-[var(--border-subtle)]">
            <div className="text-[11px] font-semibold text-[var(--ink-muted)] flex items-center gap-1">
              <Globe className="w-3 h-3" />
              <span>联网查证来源 ({webSources.length})</span>
            </div>
            <div className="space-y-1.5">
              {webSources.map((w) => (
                <a
                  key={`${w.index}-${w.url}`}
                  href={w.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block p-2.5 rounded-xl bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] hover:border-[var(--accent-border)] transition-colors space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-1.5 text-[11.5px] font-medium text-[var(--ink-primary)]">
                    <span className="truncate">
                      <span className="text-[var(--status-success-ink)] font-semibold mr-1">[W{w.index}]</span>
                      {w.title}
                    </span>
                    <ExternalLink className="w-3 h-3 text-[var(--ink-muted)] shrink-0" />
                  </div>
                  {w.snippet && (
                    <p className="text-[11px] text-[var(--ink-secondary)] line-clamp-2 leading-relaxed">{w.snippet}</p>
                  )}
                </a>
              ))}
            </div>
          </div>
        )}

        {/* Internal SmartLibrary Cross-Reference Hits */}
        <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setHitsExpanded((v) => !v)}
              className="text-[11px] font-semibold text-[var(--ink-muted)] hover:text-[var(--ink-primary)] flex items-center gap-1"
            >
              {hitsExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              <span>书库互文 ({libraryHits.length})</span>
            </button>

            <div className="inline-flex items-center bg-[var(--bg-subtle)] p-0.5 rounded-lg text-[10.5px]">
              {(
                [
                  { id: 'all', label: '全书库' },
                  { id: 'source', label: '本书源' },
                  { id: 'entry', label: '本条目' },
                ] as { id: LibraryScope; label: string }[]
              ).map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => handleLibraryScopeChange(sc.id)}
                  className={`px-1.5 py-0.5 rounded font-medium transition-colors ${
                    libraryScope === sc.id
                      ? 'bg-[var(--bg-surface)] text-[var(--accent-text)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {sc.label}
                </button>
              ))}
            </div>
          </div>

          {hitsExpanded && (
            hitsLoading ? (
              <div className="text-[11px] text-[var(--ink-muted)] py-1.5 flex items-center gap-1.5">
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>检索书库片段...</span>
              </div>
            ) : libraryHits.length === 0 ? (
              <div className="text-[11px] text-[var(--ink-muted)] py-1">当前范围内暂无其他相关内容块</div>
            ) : (
              <div className="space-y-1.5">
                {libraryHits.map((h) => (
                  <button
                    key={`${h.entry_id}-${h.block_id}-${h.index}`}
                    type="button"
                    onClick={() => {
                      if (h.entry_id === entryId && h.block_id) {
                        onScrollToBlock(h.block_id);
                      } else {
                        onOpenEntry(h.entry_id, h.block_id);
                      }
                      onClose();
                    }}
                    className="w-full text-left p-2.5 rounded-xl bg-[var(--bg-canvas)] hover:bg-[var(--accent-soft)]/50 border border-[var(--border-subtle)] hover:border-[var(--accent-border)] transition-colors space-y-1"
                  >
                    <div className="flex items-center justify-between gap-1.5 text-[11px]">
                      <span className="font-medium text-[var(--accent-text)] truncate">
                        [{h.index}] {h.source_title} / <span className="text-[var(--ink-primary)]">{h.entry_title}</span>
                      </span>
                      <span className="text-[10px] text-[var(--ink-muted)] shrink-0">块 #{h.block_index}</span>
                    </div>
                    <p className="text-[11.5px] text-[var(--ink-secondary)] line-clamp-2 leading-relaxed">{h.excerpt}</p>
                  </button>
                ))}
              </div>
            )
          )}
        </div>

        {/* Inline Add-to-Terminology Mini Form */}
        {showTermForm && (
          <form
            onSubmit={handleSaveTerm}
            className="p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--accent-border)] space-y-2 animate-fade-in"
          >
            <div className="text-[11px] font-semibold text-[var(--accent-text)]">加入当前书源术语表</div>
            <div className="grid grid-cols-2 gap-2">
              <input
                value={termSource}
                onChange={(e) => setTermSource(e.target.value)}
                placeholder="原词（外文/古文）"
                className="px-2.5 py-1.5 text-xs rounded-lg sl-input"
                required
              />
              <input
                value={termTarget}
                onChange={(e) => setTermTarget(e.target.value)}
                placeholder="统一中文译法"
                className="px-2.5 py-1.5 text-xs rounded-lg sl-input"
                autoFocus
                required
              />
            </div>
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setShowTermForm(false)}
                className="px-2.5 py-1 rounded-lg sl-btn-secondary text-[11px]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={termSaving || !termSource.trim() || !termTarget.trim()}
                className="px-3 py-1 rounded-lg sl-btn-primary text-[11px] font-medium disabled:opacity-50"
              >
                {termSaving ? '保存中...' : '确认加入'}
              </button>
            </div>
          </form>
        )}

        {/* Duplicate Annotation Conflict Mini Prompt */}
        {duplicateConflict && (
          <div className="p-3 rounded-xl bg-[var(--status-warn-bg)] border border-[var(--status-warn-border)] space-y-2 animate-fade-in">
            <div className="text-[11.5px] font-medium text-[var(--status-warn-ink)]">
              该选中片段已有批注，要追加到原有批注还是另存一条？
            </div>
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setDuplicateConflict(null)}
                className="px-2.5 py-1 rounded-lg sl-btn-secondary text-[11px]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingAnn}
                onClick={() => executeSave('create')}
                className="px-2.5 py-1 rounded-lg sl-btn-secondary text-[11px] font-medium"
              >
                另存新批注
              </button>
              <button
                type="button"
                disabled={savingAnn}
                onClick={() => executeSave('append')}
                className="px-3 py-1 rounded-lg sl-btn-primary text-[11px] font-medium"
              >
                追加到已有批注
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Card Footer Actions */}
      <div className="px-3.5 py-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2 text-xs safe-pb shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={streaming || !contentMd.trim() || savingAnn}
            onClick={handleClickSaveAnnotation}
            className={`px-3 py-1.5 rounded-xl font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-45 ${
              savedAnnId
                ? 'bg-[var(--status-success-bg)] text-[var(--status-success-ink)] border border-[var(--status-success-border)]'
                : 'sl-btn-primary'
            }`}
          >
            {savedAnnId ? <Check className="w-3.5 h-3.5" /> : <Highlighter className="w-3.5 h-3.5" />}
            <span>{savedAnnId ? '已存批注 · 编辑' : savingAnn ? '保存中...' : '存为批注'}</span>
          </button>

          <button
            type="button"
            disabled={streaming || !contentMd.trim() || continuingRag}
            onClick={handleContinue}
            className="px-2.5 py-1.5 rounded-xl sl-btn-secondary font-medium inline-flex items-center gap-1.5 disabled:opacity-45"
          >
            <MessageSquare className="w-3.5 h-3.5 text-[var(--accent-text)]" />
            <span>{continuingRag ? '转入中...' : '继续追问'}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {webSearchEnabled && !meta?.web_triggered && webMode !== 'force' && !streaming && (
            <button
              type="button"
              onClick={() => setWebMode('force')}
              className="px-2.5 py-1.5 rounded-xl sl-btn-ghost text-[var(--accent-text)] font-medium inline-flex items-center gap-1"
              title="联网检索外部百科与网页补充查证"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>联网查证</span>
            </button>
          )}

          {canShowAddTerm && (
            <button
              type="button"
              disabled={termSaved}
              onClick={() => setShowTermForm((v) => !v)}
              className={`px-2.5 py-1.5 rounded-xl font-medium inline-flex items-center gap-1 transition-colors ${
                termSaved
                  ? 'text-[var(--status-success-ink)] bg-[var(--status-success-bg)]'
                  : 'sl-btn-ghost text-[var(--ink-secondary)]'
              }`}
              title="将该词条加入当前书源术语表"
            >
              {termSaved ? <Check className="w-3.5 h-3.5" /> : <BookMarked className="w-3.5 h-3.5" />}
              <span>{termSaved ? '已入术语表' : '加术语表'}</span>
              {!termSaved && <Plus className="w-3 h-3 -ml-0.5" />}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
