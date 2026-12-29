import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AlignLeft,
  ArrowLeft,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FileText,
  Highlighter,
  Languages,
  Link2,
  List,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pilcrow,
  RefreshCw,
  RotateCcw,
  Rows3,
  Sparkles,
  SplitSquareVertical,
  Square,
  Star,
  Unlink2,
  X,
} from 'lucide-react';
import { api, consumeSSE } from '../api/client';
import {
  CONTENT_WIDTH_MAP,
  FONT_SIZE_MAP,
  LINE_HEIGHT_MAP,
  type BilingualLayoutKey,
  type ContentWidthKey,
  type FontFamilyKey,
  type FontSizeKey,
  type LineHeightKey,
  type ReaderModeKey,
  type ThemeMode,
  usePreferences,
} from '../hooks/usePreferences';
import type {
  Annotation,
  BlockItem,
  Citation,
  EntryDetailResponse,
  RagMessage,
  RagSession,
  SelectionAnchor,
  Tag,
  User,
  WebSource,
} from '../types';
import { alignBilingualBlock, type AlignedPair } from '../utils/bilingualAlign';
import { renderCodeWithHighlights, renderLatexToHtml, renderMarkdownRich } from '../utils/render';
import { handleClientLinkClick, isModifiedMouseEvent, routeToUrl } from '../utils/router';
import { QuickLookupCard } from './QuickLookupCard';
import { ReaderAnnotationsDrawer } from './ReaderAnnotationsDrawer';
import { ReaderRagDrawer, type ReaderRagScope, type ReaderWebMode } from './ReaderRagDrawer';
import { SelectionToolbar } from './SelectionToolbar';

type DrawerTab = 'none' | 'toc' | 'annotations' | 'summary' | 'rag';

interface Props {
  entryId: string;
  focusBlockId?: string | null;
  user: User;
  allTags: Tag[];
  onBackToLibrary: () => void;
  onBackToSource: (sourceId: string) => void;
  onOpenEntry: (entryId: string, blockId?: string | null) => void;
  onOpenSettings: () => void;
  onEntryLoaded?: (meta: { entryId: string; entryTitle: string; sourceTitle: string }) => void;
  onJobsChanged?: () => void;
}

interface PendingHighlight {
  blockId: string;
  side: 'original' | 'translated';
  quote: string;
  prefix: string;
  suffix: string;
  startOffset: number;
  endOffset: number;
  rect: { top: number; left: number };
}

interface SelectionCapture {
  anchor: SelectionAnchor;
  rect: { top: number; left: number; bottom: number; centerX: number };
}

export const BilingualReader: React.FC<Props> = ({
  entryId,
  focusBlockId,
  user,
  onBackToLibrary,
  onBackToSource,
  onOpenEntry,
  onOpenSettings,
  onEntryLoaded,
  onJobsChanged,
}) => {
  const { prefs, updatePrefs } = usePreferences();

  const [data, setData] = useState<EntryDetailResponse | null>(null);
  const [blocks, setBlocks] = useState<BlockItem[]>([]);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const [activeBlockId, setActiveBlockId] = useState<string | null>(null);
  const [activeSentenceKey, setActiveSentenceKey] = useState<string | null>(null);
  const [peekedBlocks, setPeekedBlocks] = useState<Record<string, boolean>>({});
  const [pulsedBlockId, setPulsedBlockId] = useState<string | null>(null);

  // Mobile vertical split-screen state & sync refs
  const splitTopRef = useRef<HTMLDivElement | null>(null);
  const splitBottomRef = useRef<HTMLDivElement | null>(null);
  const splitDriverRef = useRef<'top' | 'bottom' | null>(null);
  const splitDriverTimerRef = useRef<number | null>(null);
  const splitProgTargetRef = useRef<{ pane: 'top' | 'bottom'; top: number; ts: number } | null>(null);
  const lastSyncedUnitRef = useRef<string | null>(null);
  const [syncedUnitId, setSyncedUnitId] = useState<string | null>(null);
  const [splitSyncLocked, setSplitSyncLocked] = useState(true);
  const [splitRatio, setSplitRatio] = useState<'50' | '40' | '60'>('50');

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 767px)');
    const onChange = (e: MediaQueryListEvent) => setIsMobileViewport(e.matches);
    setIsMobileViewport(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const readerMode: ReaderModeKey = prefs.readerMode;
  const isBilingual = readerMode === 'sentence' || readerMode === 'paragraph';
  const activeLayout: BilingualLayoutKey = isMobileViewport ? prefs.mobileLayout : prefs.desktopLayout;

  const setReaderMode = (mode: ReaderModeKey) => updatePrefs({ readerMode: mode });
  const setBilingualLayout = (layout: BilingualLayoutKey) => {
    if (isMobileViewport) {
      updatePrefs({ mobileLayout: layout });
    } else {
      updatePrefs({ desktopLayout: layout === 'split-vertical' ? 'side-by-side' : layout });
    }
  };
  const cycleMobileLayout = () => {
    const order: BilingualLayoutKey[] = ['interleaved', 'side-by-side', 'split-vertical'];
    const next = order[(order.indexOf(prefs.mobileLayout) + 1) % order.length];
    updatePrefs({ mobileLayout: next });
  };

  // Reading scroll progress
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollProgress, setScrollProgress] = useState(0);

  // Popovers
  const [showAppearance, setShowAppearance] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);

  // Translation streaming state (server-side persistent background task + live SSE subscriber)
  const [translating, setTranslating] = useState(false);
  const [translationPaused, setTranslationPaused] = useState(false);
  const [streamProgress, setStreamProgress] = useState<{
    done: number;
    total: number;
    entryDone: number;
    entryTotal: number;
    cachedCount: number;
    incremental: boolean;
    force: boolean;
    resumed: boolean;
  } | null>(null);
  const [streamNotice, setStreamNotice] = useState('');
  const [streamError, setStreamError] = useState('');
  const [streamingBlockId, setStreamingBlockId] = useState<string | null>(null);
  const [streamingDrafts, setStreamingDrafts] = useState<Record<string, string>>({});
  const [blockErrors, setBlockErrors] = useState<Record<string, string>>({});
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);

  // Editing block translation
  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');

  // Right drawer
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('none');
  const [summaryMd, setSummaryMd] = useState<string | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);

  // Entry-scoped RAG chat
  const [ragSessionId, setRagSessionId] = useState<string | null>(null);
  const [ragMessages, setRagMessages] = useState<RagMessage[]>([]);
  const [ragStreaming, setRagStreaming] = useState(false);
  const [ragScope, setRagScope] = useState<ReaderRagScope>('entry');
  const [ragWebMode, setRagWebMode] = useState<ReaderWebMode>('off');
  const [ragAnchor, setRagAnchor] = useState<SelectionAnchor | null>(null);

  // PDF preview
  const [showPdf, setShowPdf] = useState(false);

  // Selection toolbar, ephemeral Quick Lookup card, and Highlight popover
  const [selectionToolbar, setSelectionToolbar] = useState<SelectionCapture | null>(null);
  const [quickLookup, setQuickLookup] = useState<SelectionCapture | null>(null);
  const [pendingHl, setPendingHl] = useState<PendingHighlight | null>(null);
  const [hlNote, setHlNote] = useState('');
  const [hlColor, setHlColor] = useState<'yellow' | 'green' | 'blue' | 'pink'>('yellow');
  const [focusEditAnnId, setFocusEditAnnId] = useState<string | null>(null);

  const [readStatus, setReadStatus] = useState<'unread' | 'reading' | 'done'>('unread');
  const [isBookmarked, setIsBookmarked] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const headings = useMemo(
    () => blocks.filter((b) => b.block_type === 'heading' && b.raw_text.trim().length > 0),
    [blocks]
  );

  const translationStats = useMemo(() => {
    const translatable = blocks.filter((b) => b.needs_translation);
    const translated = translatable.filter(
      (b) => Boolean(b.effective_translation && b.effective_translation.trim()) && !b.is_stale_translation
    );
    return {
      total: translatable.length,
      done: translated.length,
      remaining: Math.max(0, translatable.length - translated.length),
    };
  }, [blocks]);

  // Precompute smart sentence-level / list-item alignments for long bilingual paragraphs
  const alignedBlocksMap = useMemo(() => {
    const map = new Map<string, AlignedPair[]>();
    if (readerMode !== 'sentence') return map;
    for (const b of blocks) {
      if (!b.needs_translation || !b.effective_translation || b.id === streamingBlockId) continue;
      const pairs = alignBilingualBlock(b.raw_text, b.effective_translation, b.block_type);
      if (pairs && pairs.length > 1) {
        map.set(b.id, pairs);
      }
    }
    return map;
  }, [blocks, streamingBlockId, readerMode]);

  const getRelativeTop = (el: HTMLElement, container: HTMLElement): number => {
    const elRect = el.getBoundingClientRect();
    const cRect = container.getBoundingClientRect();
    return elRect.top - cRect.top + container.scrollTop;
  };

  const markSplitDriver = (pane: 'top' | 'bottom') => {
    splitDriverRef.current = pane;
    if (splitDriverTimerRef.current) window.clearTimeout(splitDriverTimerRef.current);
    splitDriverTimerRef.current = window.setTimeout(() => {
      splitDriverRef.current = null;
    }, 600);
  };

  const scrollToBlock = (bid: string) => {
    setTimeout(() => {
      if (isBilingual && activeLayout === 'split-vertical') {
        const topPane = splitTopRef.current;
        const botPane = splitBottomRef.current;
        const topEl = topPane?.querySelector<HTMLElement>(`[data-split-block="${bid}"]`);
        const botEl = botPane?.querySelector<HTMLElement>(`[data-split-block="${bid}"]`);
        if (topPane && topEl) {
          const t = Math.max(0, getRelativeTop(topEl, topPane) - 16);
          splitProgTargetRef.current = { pane: 'top', top: t, ts: performance.now() };
          topPane.scrollTo({ top: t, behavior: 'smooth' });
        }
        if (botPane && botEl) {
          const t = Math.max(0, getRelativeTop(botEl, botPane) - 16);
          splitProgTargetRef.current = { pane: 'bottom', top: t, ts: performance.now() };
          botPane.scrollTo({ top: t, behavior: 'smooth' });
        }
        setActiveBlockId(bid);
        setPulsedBlockId(bid);
        setTimeout(() => setPulsedBlockId(null), 2000);
        return;
      }
      const el = document.getElementById(`block-${bid}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setPulsedBlockId(bid);
        setTimeout(() => setPulsedBlockId(null), 2000);
      }
    }, 100);
  };

  const handleSplitScroll = (from: 'top' | 'bottom') => {
    const src = from === 'top' ? splitTopRef.current : splitBottomRef.current;
    const dst = from === 'top' ? splitBottomRef.current : splitTopRef.current;
    if (!src) return;

    // Ignore echo scroll events triggered by our own programmatic scrollTop assignment
    const prog = splitProgTargetRef.current;
    if (prog && prog.pane === from && performance.now() - prog.ts < 220 && Math.abs(src.scrollTop - prog.top) <= 4) {
      return;
    }

    // If the user is actively driving the opposite pane, never fight back
    if (splitDriverRef.current && splitDriverRef.current !== from) {
      return;
    }

    // Keep extending driver lock during long touch momentum deceleration
    markSplitDriver(from);

    const max = src.scrollHeight - src.clientHeight;
    if (max > 0) {
      setScrollProgress(Math.min(100, Math.max(0, (src.scrollTop / max) * 100)));
    }

    if (!splitSyncLocked || !dst) return;
    const opposite: 'top' | 'bottom' = from === 'top' ? 'bottom' : 'top';
    const anchorOffset = 20;

    // At the very top of the pane, snap opposite pane to top
    if (src.scrollTop <= 2) {
      splitProgTargetRef.current = { pane: opposite, top: 0, ts: performance.now() };
      dst.scrollTop = 0;
      if (lastSyncedUnitRef.current !== null) {
        lastSyncedUnitRef.current = null;
        setSyncedUnitId(null);
      }
      return;
    }

    const items = src.querySelectorAll<HTMLElement>('[data-split-unit]');
    if (items.length === 0) return;

    const anchorY = src.scrollTop + anchorOffset;
    let matchedId: string | null = null;
    let frac = 0;

    for (let i = 0; i < items.length; i++) {
      const el = items[i];
      const top = getRelativeTop(el, src);
      const height = Math.max(1, el.offsetHeight);

      if (anchorY < top) {
        if (i === 0) {
          // Scrolling through header before first unit: interpolate smoothly from 0 to dst first unit
          const firstId = el.getAttribute('data-split-unit');
          if (!firstId) return;
          const dstFirst = dst.querySelector<HTMLElement>(`[data-split-unit="${firstId}"]`);
          if (!dstFirst) return;
          const srcRange = Math.max(1, top - anchorOffset);
          const dstRange = Math.max(0, getRelativeTop(dstFirst, dst) - anchorOffset);
          const ratio = Math.min(1, Math.max(0, src.scrollTop / srcRange));
          const nextTop = ratio * dstRange;
          splitProgTargetRef.current = { pane: opposite, top: nextTop, ts: performance.now() };
          dst.scrollTop = nextTop;
          return;
        }
        // In small inter-unit gap between item i-1 and item i: anchor cleanly to item i at frac=0
        matchedId = el.getAttribute('data-split-unit');
        frac = 0;
        break;
      }

      if (top + height >= anchorY) {
        matchedId = el.getAttribute('data-split-unit');
        frac = Math.min(1, Math.max(0, (anchorY - top) / height));
        break;
      }
    }

    if (!matchedId) {
      const last = items[items.length - 1];
      matchedId = last.getAttribute('data-split-unit');
      frac = 1;
    }
    if (!matchedId) return;

    const targetEl = dst.querySelector<HTMLElement>(`[data-split-unit="${matchedId}"]`);
    if (!targetEl) return;

    const targetTop = getRelativeTop(targetEl, dst);
    const targetHeight = Math.max(1, targetEl.offsetHeight);
    const nextTop = Math.max(0, targetTop + frac * targetHeight - anchorOffset);

    splitProgTargetRef.current = { pane: opposite, top: nextTop, ts: performance.now() };
    dst.scrollTop = nextTop;

    if (lastSyncedUnitRef.current !== matchedId) {
      lastSyncedUnitRef.current = matchedId;
      setSyncedUnitId(matchedId);
    }
  };

  const handleSplitUnitTap = (block: BlockItem, tappedPane: 'top' | 'bottom', unitId: string) => {
    markSplitDriver(tappedPane);
    setActiveBlockId(block.id);
    setActiveSentenceKey(unitId.includes(':') ? unitId : null);
    lastSyncedUnitRef.current = unitId;
    setSyncedUnitId(unitId);
    updateProgress(block.id, block.block_index);

    const dst = tappedPane === 'top' ? splitBottomRef.current : splitTopRef.current;
    if (!dst) return;
    const opposite: 'top' | 'bottom' = tappedPane === 'top' ? 'bottom' : 'top';
    const targetEl = dst.querySelector<HTMLElement>(`[data-split-unit="${unitId}"]`);
    if (!targetEl) return;

    const nextTop = Math.max(0, getRelativeTop(targetEl, dst) - 20);
    splitProgTargetRef.current = { pane: opposite, top: nextTop, ts: performance.now() };
    dst.scrollTo({ top: nextTop, behavior: 'smooth' });
  };

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    if (max <= 0) {
      setScrollProgress(0);
      return;
    }
    setScrollProgress(Math.min(100, Math.max(0, (el.scrollTop / max) * 100)));
  };

  const startStreamingTranslation = (
    targetEntryId: string,
    force = false,
    options?: { since?: string; attachOnly?: boolean }
  ) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setTranslating(true);
    setTranslationPaused(false);
    setStreamError('');
    setStreamingDrafts({});
    if (force) {
      setBlockErrors({});
      setStreamNotice('');
    }

    const params = new URLSearchParams({ force: force ? 'true' : 'false' });
    if (options?.since) params.set('since', options.since);
    if (options?.attachOnly) params.set('attach_only', 'true');

    consumeSSE(
      `/api/entries/${targetEntryId}/translate/stream?${params.toString()}`,
      { method: 'GET' },
      {
        signal: ctrl.signal,
        onEvent: (ev, payload) => {
          if (!mountedRef.current || ctrl.signal.aborted) return;
          if (ev === 'start') {
            setStreamProgress({
              done: payload.done ?? 0,
              total: payload.total ?? 0,
              entryDone: payload.entry_done ?? payload.done ?? 0,
              entryTotal: payload.entry_total ?? payload.total ?? 0,
              cachedCount: payload.cached_count ?? 0,
              incremental: Boolean(payload.incremental),
              force: Boolean(payload.force),
              resumed: Boolean(payload.resumed),
            });
            onJobsChanged?.();
          } else if (ev === 'block_start') {
            setStreamingBlockId(payload.block_id);
            setStreamingDrafts((prev) => ({ ...prev, [payload.block_id]: '' }));
            setBlockErrors((prev) => {
              if (!(payload.block_id in prev)) return prev;
              const next = { ...prev };
              delete next[payload.block_id];
              return next;
            });
          } else if (ev === 'block_delta') {
            setStreamingDrafts((prev) => ({
              ...prev,
              [payload.block_id]: (prev[payload.block_id] || '') + payload.delta,
            }));
          } else if (ev === 'block_done') {
            setStreamProgress((prev) => ({
              done: payload.done ?? (prev ? prev.done + 1 : 1),
              total: payload.total ?? prev?.total ?? 0,
              entryDone: payload.entry_done ?? payload.done ?? (prev ? prev.entryDone + 1 : 1),
              entryTotal: payload.entry_total ?? payload.total ?? prev?.entryTotal ?? 0,
              cachedCount: payload.cached_count ?? prev?.cachedCount ?? 0,
              incremental: prev?.incremental ?? false,
              force: prev?.force ?? force,
              resumed: prev?.resumed ?? false,
            }));
            setStreamingDrafts((prev) => {
              if (!(payload.block_id in prev)) return prev;
              const next = { ...prev };
              delete next[payload.block_id];
              return next;
            });
            setBlockErrors((prev) => {
              if (!(payload.block_id in prev)) return prev;
              const next = { ...prev };
              delete next[payload.block_id];
              return next;
            });
            setBlocks((prev) =>
              prev.map((b) =>
                b.id === payload.block_id
                  ? {
                      ...b,
                      shared_translation: payload.translated_text,
                      effective_translation: b.personal_override || payload.translated_text,
                      is_stale_translation: false,
                    }
                  : b
              )
            );
          } else if (ev === 'block_error') {
            setStreamingDrafts((prev) => {
              if (!(payload.block_id in prev)) return prev;
              const next = { ...prev };
              delete next[payload.block_id];
              return next;
            });
            setBlockErrors((prev) => ({
              ...prev,
              [payload.block_id]: payload.message || '该段落翻译失败',
            }));
          } else if (ev === 'cancelled') {
            setTranslating(false);
            setTranslationPaused(true);
            setStreamingBlockId(null);
            setStreamingDrafts({});
            setStreamProgress(null);
            if (payload.message) setStreamNotice(payload.message);
            onJobsChanged?.();
          } else if (ev === 'error') {
            setStreamError(payload.message || '翻译出错');
            setTranslating(false);
            setStreamingBlockId(null);
            setStreamingDrafts({});
            onJobsChanged?.();
          } else if (ev === 'done') {
            setTranslating(false);
            setStreamingBlockId(null);
            setStreamingDrafts({});
            setStreamProgress(null);
            if (payload.failed_count > 0) {
              setStreamError(`有 ${payload.failed_count} 段翻译失败，可在对应段落点击「重试」或稍后继续增量翻译。`);
            }
            onJobsChanged?.();
          }
        },
        onError: (err) => {
          if (!mountedRef.current || ctrl.signal.aborted) return;
          setStreamError(err.message);
          setTranslating(false);
          setStreamingBlockId(null);
          setStreamingDrafts({});
        },
      }
    );
  };

  const handleStopTranslation = async () => {
    abortRef.current?.abort();
    setTranslating(false);
    setTranslationPaused(true);
    setStreamingBlockId(null);
    setStreamingDrafts({});
    setStreamProgress(null);
    try {
      const res = await api.post<{ entry_done?: number; entry_total?: number }>(`/api/entries/${entryId}/translate/cancel`);
      if (res.entry_total) {
        setStreamNotice(`已手动停止翻译，已保存 ${res.entry_done ?? 0}/${res.entry_total} 段译文缓存，随时可增量继续。`);
      } else {
        setStreamNotice('已手动停止翻译，已完成段落已保留缓存。');
      }
      onJobsChanged?.();
    } catch (err: any) {
      setStreamError(err.message || '停止翻译失败');
    }
  };

  const loadEntry = async (autoSync = true, customNotice = '') => {
    const seq = ++loadSeqRef.current;
    abortRef.current?.abort();
    setLoading(true);
    setLoadError('');
    setData(null);
    setTranslating(false);
    setTranslationPaused(false);
    setStreamProgress(null);
    setStreamError('');
    setStreamNotice(customNotice);
    setStreamingBlockId(null);
    setStreamingDrafts({});
    setBlockErrors({});
    setRagSessionId(null);
    setRagMessages([]);
    setRagScope('entry');
    setRagAnchor(null);
    setSelectionToolbar(null);
    setQuickLookup(null);
    setPendingHl(null);
    setShowPdf(false);
    setScrollProgress(0);
    setActiveBlockId(null);
    setActiveSentenceKey(null);
    setPeekedBlocks({});
    try {
      const res = await api.get<EntryDetailResponse>(`/api/entries/${entryId}?auto_sync=${autoSync}`);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setData(res);
      onEntryLoaded?.({
        entryId: res.entry.id,
        entryTitle: res.entry.title,
        sourceTitle: res.source.title,
      });
      setBlocks(res.blocks);
      setAnnotations(res.annotations);
      setSummaryMd(res.entry.summary_md);
      setReadStatus(res.progress.status);
      setIsBookmarked(res.is_bookmarked);

      // Privacy default (ADR 0007): Public Library defaults to auto web grounding; Personal Space defaults to offline
      const webEnabled = Boolean(res.web_search_enabled);
      setRagWebMode(webEnabled && res.source.scope === 'public' ? 'auto' : 'off');

      // Auto-resume the latest entry-scoped RAG session for this entry
      api
        .get<{ sessions: RagSession[] }>(
          `/api/rag/sessions?scope_type=entry&scope_id=${encodeURIComponent(entryId)}&limit=1`
        )
        .then(async (sRes) => {
          if (!mountedRef.current || seq !== loadSeqRef.current) return;
          if (sRes.sessions && sRes.sessions.length > 0) {
            const latest = sRes.sessions[0];
            const detail = await api.get<{ session: RagSession; messages: RagMessage[] }>(
              `/api/rag/sessions/${latest.id}`
            );
            if (!mountedRef.current || seq !== loadSeqRef.current) return;
            setRagSessionId(latest.id);
            setRagMessages(detail.messages || []);
          }
        })
        .catch(() => {
          // silent fallback
        });

      if (focusBlockId) {
        scrollToBlock(focusBlockId);
      } else if (res.progress.last_block_id) {
        scrollToBlock(res.progress.last_block_id);
      }

      const ts = res.translation_status;
      if (res.sync_info?.changed && (res.sync_info.preserved_blocks || 0) > 0) {
        setStreamNotice(
          `检测到源站更新：已保留 ${res.sync_info.preserved_blocks} 段译文缓存，仅增量翻译 ${res.sync_info.changed_blocks} 段更新内容。`
        );
      }

      if (ts) {
        if (ts.is_running) {
          // Seamlessly re-attach to the already-running server background translation task
          startStreamingTranslation(entryId, false, { since: ts.snapshot_at });
        } else if (ts.remaining_count === 0) {
          // Everything is already cached and up to date -> do NOT trigger any translation!
          setTranslationPaused(false);
        } else if (ts.status === 'paused') {
          // User explicitly stopped translation for this unchanged entry -> wait for manual resume
          setTranslationPaused(true);
        } else {
          // Translate ONLY missing or updated blocks in the server-side background task
          startStreamingTranslation(entryId, false, { since: ts.snapshot_at });
        }
      } else {
        const needsAuto = res.blocks.some(
          (b) => b.needs_translation && (!b.effective_translation?.trim() || b.is_stale_translation)
        );
        if (needsAuto) {
          startStreamingTranslation(entryId, false);
        }
      }
    } catch (err: any) {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoadError(err?.message || '无法加载该条目，可能已被删除或无权访问');
      }
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    loadEntry(true);
    return () => {
      mountedRef.current = false;
      // Disconnect SSE subscriber only; server-side background translation continues uninterrupted!
      abortRef.current?.abort();
    };
  }, [entryId]);

  useEffect(() => {
    if (focusBlockId && !loading) {
      scrollToBlock(focusBlockId);
    }
  }, [focusBlockId]);

  useEffect(() => {
    if (!selectionToolbar) return;
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || !sel.toString().trim()) {
        setSelectionToolbar(null);
      }
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, [selectionToolbar]);

  const handleForceRefresh = async () => {
    setRefreshing(true);
    setShowMoreMenu(false);
    setStreamError('');
    try {
      const res = await api.post<{
        ok: boolean;
        sync_info?: { changed?: boolean; preserved_blocks?: number; changed_blocks?: number; status?: string };
      }>(`/api/entries/${entryId}/refresh`);
      const info = res.sync_info;
      if (info && info.changed === false) {
        setStreamNotice(
          info.status === 'archived_offline'
            ? '源站页面已下线，已保留本地归档内容与全部译文。'
            : '源站内容无变化，已保留全部缓存译文（未触发重新翻译）。'
        );
        return;
      }
      const msg =
        info && (info.preserved_blocks || 0) > 0
          ? `源站内容已更新：保留 ${info.preserved_blocks} 段未变译文，仅增量翻译 ${info.changed_blocks ?? 0} 段更新内容。`
          : '';
      await loadEntry(false, msg);
    } catch (err: any) {
      setStreamError(err.message || '刷新失败');
    } finally {
      setRefreshing(false);
    }
  };

  const updateProgress = async (blockId: string | null, blockIndex: number, status?: 'unread' | 'reading' | 'done') => {
    const nextStatus = status || (readStatus === 'unread' ? 'reading' : readStatus);
    setReadStatus(nextStatus);
    try {
      await api.put(`/api/entries/${entryId}/progress`, {
        last_block_id: blockId,
        last_block_index: blockIndex,
        status: nextStatus,
      });
    } catch {
      // silent progress sync
    }
  };

  const handleToggleBookmark = async () => {
    const res = await api.post<{ bookmarked: boolean }>('/api/bookmarks/toggle', {
      target_type: 'entry',
      target_id: entryId,
    });
    setIsBookmarked(res.bookmarked);
  };

  const handleRetranslateBlock = async (blockId: string) => {
    setStreamingBlockId(blockId);
    setBlockErrors((prev) => {
      if (!(blockId in prev)) return prev;
      const next = { ...prev };
      delete next[blockId];
      return next;
    });
    try {
      const res = await api.post<{ translated_text: string }>(`/api/blocks/${blockId}/retranslate`);
      setBlocks((prev) =>
        prev.map((b) =>
          b.id === blockId
            ? {
                ...b,
                shared_translation: res.translated_text,
                effective_translation: b.personal_override || res.translated_text,
                is_stale_translation: false,
              }
            : b
        )
      );
    } catch (err: any) {
      setBlockErrors((prev) => ({ ...prev, [blockId]: err.message || '重译失败' }));
      setStreamError(err.message);
    } finally {
      setStreamingBlockId(null);
    }
  };

  const handleSaveManualTranslation = async (blockId: string) => {
    if (!editText.trim()) return;
    const res = await api.put<{ mode: string; translated_text: string }>(`/api/blocks/${blockId}/translation`, {
      translated_text: editText.trim(),
    });
    setBlocks((prev) =>
      prev.map((b) =>
        b.id === blockId
          ? {
              ...b,
              effective_translation: res.translated_text,
              personal_override: res.mode === 'personal_override' ? res.translated_text : b.personal_override,
              shared_translation: res.mode === 'shared' ? res.translated_text : b.shared_translation,
            }
          : b
      )
    );
    setEditingBlockId(null);
  };

  const handleClearPersonalOverride = async (blockId: string) => {
    await api.delete(`/api/blocks/${blockId}/translation/override`);
    setBlocks((prev) =>
      prev.map((b) =>
        b.id === blockId ? { ...b, personal_override: null, effective_translation: b.shared_translation } : b
      )
    );
  };

  const handleSelectionCapture = (block: BlockItem, side: 'original' | 'translated') => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const quote = sel.toString().trim();
    if (!quote) return;
    const hasCjk = /[\u4e00-\u9fff\u3400-\u4dbf]/.test(quote);
    if (hasCjk ? quote.length < 1 : quote.length < 2) return;

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    const fullText = side === 'original' ? block.raw_text : block.effective_translation || '';
    const idx = fullText.indexOf(quote);
    const startOffset = idx >= 0 ? idx : 0;
    const endOffset = idx >= 0 ? idx + quote.length : quote.length;
    const prefix = idx >= 0 ? fullText.slice(Math.max(0, idx - 32), idx) : '';
    const suffix = idx >= 0 ? fullText.slice(endOffset, endOffset + 32) : '';

    setPendingHl(null);
    setQuickLookup(null);
    setSelectionToolbar({
      anchor: {
        entry_id: entryId,
        block_id: block.id,
        side,
        quote_text: quote,
        prefix_context: prefix,
        suffix_context: suffix,
        start_offset: startOffset,
        end_offset: endOffset,
      },
      rect: {
        top: rect.top,
        left: rect.left,
        bottom: rect.bottom,
        centerX: rect.left + rect.width / 2,
      },
    });
  };

  const openManualAnnotationForm = (capture: SelectionCapture) => {
    const popoverW = 304;
    const popoverH = 210;
    const top =
      capture.rect.top > popoverH + 24
        ? capture.rect.top - popoverH - 12
        : Math.min(window.innerHeight - popoverH - 16, capture.rect.bottom + 12);
    const left = Math.min(window.innerWidth - popoverW - 12, Math.max(12, capture.rect.left));

    setSelectionToolbar(null);
    setQuickLookup(null);
    setPendingHl({
      blockId: capture.anchor.block_id || '',
      side: capture.anchor.side,
      quote: capture.anchor.quote_text,
      prefix: capture.anchor.prefix_context,
      suffix: capture.anchor.suffix_context,
      startOffset: capture.anchor.start_offset,
      endOffset: capture.anchor.end_offset,
      rect: { top, left },
    });
    setHlNote('');
  };

  const saveHighlight = async () => {
    if (!pendingHl) return;
    const res = await api.post<{ annotation: Annotation }>('/api/annotations', {
      entry_id: entryId,
      block_id: pendingHl.blockId || null,
      side: pendingHl.side,
      quote_text: pendingHl.quote,
      prefix_context: pendingHl.prefix,
      suffix_context: pendingHl.suffix,
      start_offset: pendingHl.startOffset,
      end_offset: pendingHl.endOffset,
      color: hlColor,
      note_md: hlNote.trim(),
    });
    setAnnotations((prev) => [...prev, res.annotation]);
    setPendingHl(null);
    window.getSelection()?.removeAllRanges();
    setDrawerTab('annotations');
  };

  const saveAiAnnotation = async (params: {
    anchor: SelectionAnchor;
    mode: 'create' | 'append';
    existingId?: string;
    noteMd: string;
  }): Promise<Annotation | null> => {
    if (params.mode === 'append' && params.existingId) {
      const existing = annotations.find((a) => a.id === params.existingId);
      const mergedNote = existing?.note_md
        ? `${existing.note_md.trim()}\n\n---\n\n${params.noteMd.trim()}`
        : params.noteMd.trim();
      const res = await api.put<{ annotation: Annotation }>(`/api/annotations/${params.existingId}`, {
        note_md: mergedNote,
      });
      setAnnotations((prev) =>
        prev.map((a) => (a.id === params.existingId ? { ...a, ...res.annotation } : a))
      );
      window.getSelection()?.removeAllRanges();
      return res.annotation;
    }

    const res = await api.post<{ annotation: Annotation }>('/api/annotations', {
      entry_id: entryId,
      block_id: params.anchor.block_id,
      side: params.anchor.side,
      quote_text: params.anchor.quote_text,
      prefix_context: params.anchor.prefix_context || '',
      suffix_context: params.anchor.suffix_context || '',
      start_offset: params.anchor.start_offset || 0,
      end_offset: params.anchor.end_offset || 0,
      color: 'blue',
      note_md: params.noteMd.trim(),
    });
    setAnnotations((prev) => [...prev, res.annotation]);
    window.getSelection()?.removeAllRanges();
    return res.annotation;
  };

  const updateAnnotation = async (
    aid: string,
    patch: { color: Annotation['color']; note_md: string }
  ) => {
    const res = await api.put<{ annotation: Annotation }>(`/api/annotations/${aid}`, patch);
    setAnnotations((prev) => prev.map((a) => (a.id === aid ? { ...a, ...res.annotation } : a)));
  };

  const openEditSavedAnnotation = (aid: string) => {
    setQuickLookup(null);
    setSelectionToolbar(null);
    setDrawerTab('annotations');
    setFocusEditAnnId(aid);
  };

  const deleteAnnotation = async (aid: string) => {
    await api.delete(`/api/annotations/${aid}`);
    setAnnotations((prev) => prev.filter((a) => a.id !== aid));
  };

  const handleGenerateSummary = async (force = false) => {
    setSummaryLoading(true);
    try {
      const res = await api.post<{ summary_md: string }>(`/api/entries/${entryId}/summary?force=${force}`);
      setSummaryMd(res.summary_md);
    } catch (err: any) {
      setStreamError(err.message);
    } finally {
      setSummaryLoading(false);
    }
  };

  const ensureEntryRagSession = async (): Promise<string> => {
    if (ragSessionId) return ragSessionId;
    const created = await api.post<{ session: { id: string } }>('/api/rag/sessions', {
      title: `条目问答：${(data?.entry.title || '阅读问答').slice(0, 40)}`,
      scope_type: 'entry',
      scope_id: entryId,
    });
    setRagSessionId(created.session.id);
    return created.session.id;
  };

  const handleNewRagSession = async () => {
    if (!data) return;
    const created = await api.post<{ session: { id: string } }>('/api/rag/sessions', {
      title: `条目问答：${data.entry.title.slice(0, 40)}`,
      scope_type: 'entry',
      scope_id: entryId,
    });
    setRagSessionId(created.session.id);
    setRagMessages([]);
  };

  const handleContinueFromLookup = async (payload: {
    promptLabel: string;
    answerMd: string;
    citations: Citation[];
    webSources: WebSource[];
    anchor: SelectionAnchor;
  }) => {
    const sid = await ensureEntryRagSession();
    const res = await api.post<{ messages: RagMessage[] }>(`/api/rag/sessions/${sid}/import-lookup`, {
      prompt_label: payload.promptLabel,
      answer_md: payload.answerMd,
      selection: payload.anchor,
      citations: payload.citations,
      web_sources: payload.webSources,
    });
    setRagMessages((prev) => [...prev, ...(res.messages || [])]);
    setRagAnchor(payload.anchor);
    setQuickLookup(null);
    setSelectionToolbar(null);
    setDrawerTab('rag');
  };

  const handleAskEntryRag = async (rawQuestion: string) => {
    const q = rawQuestion.trim();
    if (!q || ragStreaming || !data) return;
    const sid = await ensureEntryRagSession();
    const currentAnchor = ragAnchor;

    const tempUserMsg: RagMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content_md: q,
      citations: [],
      selection: currentAnchor,
      created_at: new Date().toISOString(),
    };
    const tempAsstId = `a-${Date.now()}`;
    const tempAsstMsg: RagMessage = {
      id: tempAsstId,
      role: 'assistant',
      content_md: '',
      citations: [],
      web_sources: [],
      selection: currentAnchor,
      created_at: new Date().toISOString(),
    };
    setRagMessages((prev) => [...prev, tempUserMsg, tempAsstMsg]);
    setRagStreaming(true);

    const retrievalScopeId =
      ragScope === 'entry' ? entryId : ragScope === 'source' ? data.source.id : null;

    await consumeSSE(
      `/api/rag/sessions/${sid}/ask`,
      {
        method: 'POST',
        body: JSON.stringify({
          question: q,
          selection: currentAnchor,
          retrieval_scope_type: ragScope,
          retrieval_scope_id: retrievalScopeId,
          web_mode: ragWebMode,
        }),
      },
      {
        onEvent: (ev, payload) => {
          if (ev === 'citations') {
            const cites: Citation[] = payload.citations || [];
            setRagMessages((prev) => prev.map((m) => (m.id === tempAsstId ? { ...m, citations: cites } : m)));
          } else if (ev === 'web_sources') {
            const wsrcs: WebSource[] = payload.sources || [];
            const warn: string | null = payload.warning || null;
            setRagMessages((prev) =>
              prev.map((m) =>
                m.id === tempAsstId
                  ? { ...m, web_sources: wsrcs, meta: { ...(m.meta || {}), web_warning: warn } }
                  : m
              )
            );
          } else if (ev === 'delta') {
            setRagMessages((prev) =>
              prev.map((m) => (m.id === tempAsstId ? { ...m, content_md: m.content_md + payload.content } : m))
            );
          } else if (ev === 'error') {
            setRagMessages((prev) =>
              prev.map((m) => (m.id === tempAsstId ? { ...m, content_md: `⚠️ ${payload.message}` } : m))
            );
            setRagStreaming(false);
          } else if (ev === 'done') {
            setRagStreaming(false);
          }
        },
        onError: (err) => {
          setRagMessages((prev) =>
            prev.map((m) => (m.id === tempAsstId ? { ...m, content_md: `⚠️ ${err.message}` } : m))
          );
          setRagStreaming(false);
        },
      }
    );
  };

  const handleRichClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    const link = target.closest('a[data-internal-entry]') as HTMLElement | null;
    if (link) {
      if (isModifiedMouseEvent(e)) return;
      e.preventDefault();
      const targetId = link.getAttribute('data-internal-entry');
      if (targetId) onOpenEntry(targetId);
      return;
    }
    const mark = target.closest('mark[data-ann-id]') as HTMLElement | null;
    if (mark) {
      setDrawerTab('annotations');
    }
  };

  const fontClass = prefs.fontFamily === 'serif' ? 'font-serif-read' : 'font-sans-read';
  const proseStyle = {
    '--reader-font-size': FONT_SIZE_MAP[prefs.fontSize].px,
    '--reader-line-height': LINE_HEIGHT_MAP[prefs.lineHeight].value,
  } as React.CSSProperties;

  const renderBlockBody = (block: BlockItem, side: 'original' | 'translated') => {
    const liveDraft = side === 'translated' && !block.personal_override ? streamingDrafts[block.id] : undefined;
    const text =
      side === 'original'
        ? block.raw_text
        : liveDraft !== undefined
        ? liveDraft
        : block.effective_translation || '';
    const blockAnns = annotations.filter((a) => a.block_id === block.id && a.side === side && !a.is_orphaned);

    if (block.block_type === 'hr') {
      return <hr className="border-[var(--border-default)] my-4" />;
    }
    if (block.block_type === 'code') {
      const codeAnns = annotations.filter(
        (a) => a.block_id === block.id && a.side === 'original' && !a.is_orphaned
      );
      return (
        <div className="rounded-xl overflow-hidden border border-[var(--border-subtle)] bg-[var(--code-bg)] my-1">
          {block.meta?.lang && (
            <div className="px-3.5 py-1.5 text-[11px] font-mono text-zinc-400 border-b border-white/10 uppercase tracking-wider">
              {block.meta.lang}
            </div>
          )}
          <pre
            onMouseUp={() => handleSelectionCapture(block, 'original')}
            onTouchEnd={() => setTimeout(() => handleSelectionCapture(block, 'original'), 80)}
            onClick={handleRichClick}
            className="text-[var(--code-ink)] text-[13px] p-4 overflow-x-auto font-mono leading-relaxed"
          >
            <code dangerouslySetInnerHTML={{ __html: renderCodeWithHighlights(block.raw_text, codeAnns) }} />
          </pre>
        </div>
      );
    }
    if (block.block_type === 'math') {
      return (
        <div
          className="py-3 px-2 overflow-x-auto text-center rounded-xl bg-[var(--bg-subtle)]/50"
          dangerouslySetInnerHTML={{ __html: renderLatexToHtml(block.raw_text, true) }}
        />
      );
    }
    if (block.block_type === 'image') {
      const imgSrc = block.blob_sha256 ? `/api/blobs/${block.blob_sha256}` : block.meta?.src;
      return (
        <figure className="my-2">
          {imgSrc && (
            <img
              src={imgSrc}
              alt={block.meta?.alt || block.raw_text}
              className="max-w-full mx-auto rounded-xl border border-[var(--border-subtle)] shadow-xs"
              loading="lazy"
            />
          )}
          {block.meta?.alt && (
            <figcaption className="text-xs text-[var(--ink-muted)] mt-2 text-center">{block.meta.alt}</figcaption>
          )}
        </figure>
      );
    }

    if (side === 'translated' && !text) {
      if (!block.needs_translation) {
        return <div className="text-xs text-[var(--ink-faint)] italic select-none py-0.5">现代汉语 · 无需翻译</div>;
      }
      const blkErr = blockErrors[block.id];
      if (blkErr) {
        return (
          <div className="text-xs text-[var(--status-danger-ink)] flex flex-wrap items-center gap-2 py-1">
            <span>翻译失败：{blkErr}</span>
            <button
              onClick={(e) => {
                e.stopPropagation();
                handleRetranslateBlock(block.id);
              }}
              className="px-2 py-0.5 rounded-md bg-[var(--status-danger-bg)] border border-[var(--status-danger-border)] font-medium hover:opacity-85"
            >
              重试此段
            </button>
          </div>
        );
      }
      return (
        <div className="text-xs text-[var(--ink-muted)] italic flex items-center gap-2 py-1">
          {streamingBlockId === block.id ? (
            <>
              <span className="inline-block w-2 h-2 rounded-full bg-[var(--accent)] animate-pulse" />
              <span>正在流式翻译...</span>
            </>
          ) : translationPaused ? (
            <span>翻译已暂停（点击顶部继续增量翻译）</span>
          ) : (
            <span>等待翻译...</span>
          )}
        </div>
      );
    }

    const html = renderMarkdownRich(text, blockAnns);
    const headingCls =
      block.block_type === 'heading'
        ? block.level <= 1
          ? 'text-[1.48em] font-bold text-[var(--ink-primary)] tracking-tight leading-[1.35] pt-3'
          : block.level === 2
          ? 'text-[1.24em] font-semibold text-[var(--ink-primary)] tracking-tight leading-[1.4] pt-2'
          : 'text-[1.06em] font-semibold text-[var(--ink-primary)] leading-[1.45] pt-1'
        : block.block_type === 'blockquote'
        ? 'border-l-[3px] border-[var(--border-strong)] pl-4 py-1 text-[var(--ink-secondary)] italic bg-[var(--bg-subtle)]/45 rounded-r-xl'
        : '';

    return (
      <div
        onMouseUp={() => handleSelectionCapture(block, side)}
        onTouchEnd={() => setTimeout(() => handleSelectionCapture(block, side), 80)}
        onClick={handleRichClick}
        className={`prose-block reader-prose ${fontClass} ${headingCls}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  };

  const renderEditArea = (block: BlockItem) => (
    <div className="space-y-2.5 p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--accent-border)] shadow-sm">
      <textarea
        rows={4}
        value={editText}
        onChange={(e) => setEditText(e.target.value)}
        className="w-full p-3 text-base sm:text-sm rounded-xl sl-input resize-y"
        autoFocus
      />
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
        <span className="text-[var(--ink-muted)]">
          {data?.source.scope === 'public' && user.role !== 'admin'
            ? '保存为个人译文覆盖（不影响全站共享译文）'
            : '保存为共享译文'}
        </span>
        <div className="flex items-center justify-end gap-2">
          <button
            onClick={(e) => {
              e.stopPropagation();
              setEditingBlockId(null);
            }}
            className="px-3 py-1.5 rounded-lg sl-btn-secondary font-medium"
          >
            取消
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              handleSaveManualTranslation(block.id);
            }}
            className="px-3.5 py-1.5 rounded-lg sl-btn-primary font-medium"
          >
            保存译文
          </button>
        </div>
      </div>
    </div>
  );

  if (loading) {
    return (
      <div className="h-full flex flex-col bg-[var(--bg-reading)]">
        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0 safe-pt">
          <div className="h-14 px-4 flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-[var(--bg-subtle)] animate-pulse" />
            <div className="h-4 w-48 rounded-md bg-[var(--bg-subtle)] animate-pulse" />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-5 sm:px-8 py-10">
          <div className="max-w-3xl mx-auto space-y-6">
            <div className="space-y-3">
              <div className="h-4 w-28 rounded-full bg-[var(--bg-subtle)] animate-pulse" />
              <div className="h-8 w-3/4 rounded-xl bg-[var(--bg-subtle)] animate-pulse" />
            </div>
            <div className="space-y-3 pt-4">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="space-y-2 py-2">
                  <div className="h-4 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                  <div className="h-4 w-11/12 rounded bg-[var(--bg-subtle)] animate-pulse" />
                  <div className="h-4 w-4/5 rounded bg-[var(--bg-subtle)] animate-pulse" />
                </div>
              ))}
            </div>
            <div className="flex items-center justify-center gap-2 text-xs text-[var(--ink-muted)] pt-4">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              <span>正在加载正文（按需线上页面将自动同步最新内容）...</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (loadError || !data) {
    return (
      <div className="h-full flex flex-col bg-[var(--bg-reading)]">
        <header className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0 safe-pt">
          <div className="h-14 px-3 sm:px-4 flex items-center gap-2">
            <a
              href={routeToUrl({ view: 'library' })}
              onClick={(e) => handleClientLinkClick(e, onBackToLibrary)}
              className="w-9 h-9 rounded-xl sl-btn-ghost flex items-center justify-center shrink-0"
              title="返回书库"
            >
              <ArrowLeft className="w-[18px] h-[18px]" />
            </a>
            <span className="text-sm font-semibold text-[var(--ink-primary)]">无法加载文章</span>
          </div>
        </header>
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-12">
          <div className="max-w-xl mx-auto sl-card rounded-3xl p-8 text-center space-y-4">
            <FileText className="w-10 h-10 text-[var(--ink-faint)] mx-auto" />
            <div className="space-y-1.5">
              <h2 className="text-base font-semibold text-[var(--ink-primary)]">无法加载该条目</h2>
              <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
                {loadError || '该条目可能已被删除，或你当前没有访问权限。'}
              </p>
            </div>
            <div className="flex items-center justify-center gap-2.5 pt-2">
              <button
                onClick={() => loadEntry(true)}
                className="px-4 py-2 rounded-xl sl-btn-secondary text-xs font-medium inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>重试</span>
              </button>
              <a
                href={routeToUrl({ view: 'library' })}
                onClick={(e) => handleClientLinkClick(e, onBackToLibrary)}
                className="px-4 py-2 rounded-xl sl-btn-primary text-xs font-medium inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>返回书库</span>
              </a>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const canvasWidthCls =
    isBilingual && activeLayout === 'side-by-side'
      ? CONTENT_WIDTH_MAP[prefs.contentWidth].dual
      : CONTENT_WIDTH_MAP[prefs.contentWidth].single;

  const primaryModes: { id: ReaderModeKey; label: string; title: string; icon: React.ComponentType<any> }[] = [
    { id: 'sentence', label: '逐句', title: '逐句对照双语模式', icon: AlignLeft },
    { id: 'paragraph', label: '逐段', title: '逐段对照双语模式', icon: Pilcrow },
    { id: 'original', label: '原文', title: '纯原文模式（可点按速览译文）', icon: FileText },
    { id: 'translated', label: '译文', title: '纯译文模式（可点按速览原文）', icon: Languages },
  ];

  const desktopLayouts: { id: 'side-by-side' | 'interleaved'; label: string; shortLabel: string; icon: React.ComponentType<any> }[] = [
    { id: 'side-by-side', label: '左右对照', shortLabel: '左右', icon: Columns2 },
    { id: 'interleaved', label: '上下交错', shortLabel: '上下', icon: Rows3 },
  ];

  const mobileLayoutMeta: Record<BilingualLayoutKey, { label: string; fullLabel: string; icon: React.ComponentType<any> }> = {
    interleaved: { label: '上下', fullLabel: '上下交错', icon: Rows3 },
    'side-by-side': { label: '左右', fullLabel: '左右对照', icon: Columns2 },
    'split-vertical': { label: '分屏', fullLabel: '上下分屏', icon: SplitSquareVertical },
  };
  const MobileLayoutIcon = mobileLayoutMeta[prefs.mobileLayout].icon;

  const drawerButtons: { id: Exclude<DrawerTab, 'none'>; label: string; icon: React.ComponentType<any>; badge?: number }[] = [
    { id: 'toc', label: '目录', icon: List, badge: headings.length > 0 ? headings.length : undefined },
    { id: 'annotations', label: '批注', icon: Highlighter, badge: annotations.length > 0 ? annotations.length : undefined },
    { id: 'summary', label: '摘要', icon: Sparkles },
    { id: 'rag', label: '问答', icon: MessageSquare },
  ];

  return (
    <div className="h-full flex flex-col overflow-hidden bg-[var(--bg-reading)] text-[var(--ink-primary)] relative">
      {/* Sticky Minimal Reader Header */}
      <header className="relative z-30 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] shrink-0 safe-pt">
        <div className="px-3 sm:px-4 h-13 sm:h-14 flex items-center justify-between gap-2">
          {/* Left: Back + Sidebar toggle + Title */}
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
            <a
              href={routeToUrl({ view: 'source', sourceId: data.source.id })}
              onClick={(e) => handleClientLinkClick(e, () => onBackToSource(data.source.id))}
              className="w-9 h-9 rounded-xl sl-btn-ghost flex items-center justify-center shrink-0"
              title="返回书源目录"
              aria-label={`返回 ${data.source.title}`}
            >
              <ArrowLeft className="w-[18px] h-[18px]" />
            </a>

            <button
              onClick={() => updatePrefs({ sidebarCollapsed: !prefs.sidebarCollapsed })}
              className="hidden lg:flex w-9 h-9 rounded-xl sl-btn-ghost items-center justify-center shrink-0"
              title={prefs.sidebarCollapsed ? '展开左侧边栏' : '收起侧边栏（专注阅读）'}
            >
              {prefs.sidebarCollapsed ? (
                <PanelLeftOpen className="w-[18px] h-[18px]" />
              ) : (
                <PanelLeftClose className="w-[18px] h-[18px]" />
              )}
            </button>

            <div className="min-w-0 pr-1">
              <div className="text-[11px] text-[var(--ink-muted)] truncate leading-tight hidden sm:block">
                {data.source.title}
              </div>
              <div className="text-[14px] font-semibold text-[var(--ink-primary)] truncate leading-tight">
                {data.entry.title}
              </div>
            </div>
          </div>

          {/* Center: Desktop Primary Mode (逐句 / 逐段 / 原文 / 译文) + Orthogonal Layout Switcher (左右 / 上下) */}
          <div className="hidden md:flex items-center gap-2 shrink-0">
            <div className="flex items-center bg-[var(--bg-subtle)] p-1 rounded-xl border border-[var(--border-subtle)]">
              {primaryModes.map((m) => {
                const Icon = m.icon;
                const active = readerMode === m.id;
                return (
                  <button
                    key={m.id}
                    onClick={() => setReaderMode(m.id)}
                    title={m.title}
                    className={`px-2.5 py-1.5 rounded-lg flex items-center gap-1.5 text-xs font-medium transition-all ${
                      active
                        ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                        : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{m.label}</span>
                  </button>
                );
              })}
            </div>

            {isBilingual && (
              <div className="flex items-center bg-[var(--bg-subtle)] p-1 rounded-xl border border-[var(--border-subtle)]">
                {desktopLayouts.map((l) => {
                  const Icon = l.icon;
                  const active = prefs.desktopLayout === l.id;
                  return (
                    <button
                      key={l.id}
                      onClick={() => setBilingualLayout(l.id)}
                      title={l.label}
                      className={`px-2.5 py-1.5 rounded-lg flex items-center gap-1.5 text-xs font-medium transition-all ${
                        active
                          ? 'bg-[var(--bg-surface)] text-[var(--accent-text)] shadow-xs'
                          : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span className="hidden xl:inline">{l.label}</span>
                      <span className="xl:hidden">{l.shortLabel}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: Compact Controls */}
          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            {/* Mobile Quick Layout Switcher Pill (only when in 逐句 / 逐段 bilingual mode) */}
            {isBilingual && (
              <button
                onClick={cycleMobileLayout}
                className="md:hidden h-8 px-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] text-xs font-medium flex items-center gap-1 active:scale-95 transition-transform"
                title={`当前：${mobileLayoutMeta[prefs.mobileLayout].fullLabel}，点击切换排版`}
              >
                <MobileLayoutIcon className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                <span>{mobileLayoutMeta[prefs.mobileLayout].label}</span>
              </button>
            )}

            {/* Active Background Translation Progress Pill */}
            {translating && (
              <button
                onClick={handleStopTranslation}
                className="h-9 px-2.5 rounded-xl bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] border border-[var(--status-warn-border)] text-xs font-medium flex items-center gap-1.5"
                title={
                  streamProgress?.incremental
                    ? `后台增量翻译中：仅译 ${streamProgress.total} 段更新/未译内容（${streamProgress.cachedCount} 段已命中缓存），离开页面后后台继续；点击停止`
                    : '后台翻译进行中，离开页面不会中断；点击手动停止'
                }
              >
                <Square className="w-3 h-3 fill-current shrink-0" />
                <span className="tabular-nums whitespace-nowrap">
                  {streamProgress
                    ? `${streamProgress.incremental ? '增量 ' : ''}${streamProgress.entryDone}/${streamProgress.entryTotal}`
                    : '翻译中'}
                </span>
              </button>
            )}

            {/* Aa Typography & Theme Button */}
            <button
              onClick={() => {
                setShowAppearance((v) => !v);
                setShowMoreMenu(false);
              }}
              className={`h-9 px-2.5 rounded-xl text-[13px] font-serif-read font-semibold transition-colors flex items-center justify-center border ${
                showAppearance
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] border-[var(--accent-border)]'
                  : 'border-transparent sl-btn-ghost'
              }`}
              title="阅读排版与主题设置"
            >
              Aa
            </button>

            {/* Desktop Bookmark Quick Toggle */}
            <button
              onClick={handleToggleBookmark}
              className="hidden sm:flex w-9 h-9 rounded-xl sl-btn-ghost items-center justify-center"
              title={isBookmarked ? '取消收藏' : '收藏条目'}
            >
              <Star
                className={`w-[17px] h-[17px] ${
                  isBookmarked ? 'fill-amber-400 text-amber-400' : 'text-[var(--ink-secondary)]'
                }`}
              />
            </button>

            {/* Desktop Drawer Tool Group */}
            <div className="hidden md:flex items-center bg-[var(--bg-subtle)] p-1 rounded-xl border border-[var(--border-subtle)]">
              {drawerButtons.map((d) => {
                const Icon = d.icon;
                const active = drawerTab === d.id;
                return (
                  <button
                    key={d.id}
                    onClick={() => setDrawerTab(active ? 'none' : d.id)}
                    title={d.label}
                    className={`relative px-2 py-1.5 rounded-lg transition-all flex items-center gap-1 text-xs font-medium ${
                      active
                        ? 'bg-[var(--accent)] text-white shadow-xs'
                        : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {d.badge !== undefined && (
                      <span
                        className={`text-[10px] tabular-nums ${
                          active ? 'text-white/90' : 'text-[var(--ink-muted)]'
                        }`}
                      >
                        {d.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* More Actions Menu Button */}
            <button
              onClick={() => {
                setShowMoreMenu((v) => !v);
                setShowAppearance(false);
              }}
              className={`w-9 h-9 rounded-xl flex items-center justify-center transition-colors ${
                showMoreMenu ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]' : 'sl-btn-ghost'
              }`}
              title="更多操作"
            >
              <MoreHorizontal className="w-[18px] h-[18px]" />
            </button>
          </div>
        </div>

        {/* Razor-thin Top Reading Progress Bar */}
        <div className="h-[2px] w-full bg-transparent overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-indigo-500 to-violet-500 transition-[width] duration-150 ease-out"
            style={{ width: `${scrollProgress}%` }}
          />
        </div>
      </header>

      {/* Backdrop for Appearance / More popovers */}
      {(showAppearance || showMoreMenu) && (
        <div
          className="fixed inset-0 z-30"
          onClick={() => {
            setShowAppearance(false);
            setShowMoreMenu(false);
          }}
        />
      )}

      {/* Typography & Theme Popover ("Aa") */}
      {showAppearance && (
        <div className="fixed top-[calc(env(safe-area-inset-top,0px)+3.75rem)] right-3 sm:right-4 z-40 w-[calc(100vw-24px)] max-w-[320px] sl-popover rounded-2xl p-4 space-y-4 animate-slide-up">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--ink-primary)] tracking-wide">阅读外观与排版</span>
            <button onClick={() => setShowAppearance(false)} className="p-1 rounded-lg sl-btn-ghost">
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Theme Swatches */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[var(--ink-muted)]">主题配色</div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'light', label: '简白', bg: '#FCFCFA', fg: '#18181B', ring: '#D4D4D8' },
                  { id: 'sepia', label: '暖纸', bg: '#FAF6ED', fg: '#2A241C', ring: '#D5C7AE' },
                  { id: 'dark', label: '深色', bg: '#11141B', fg: '#F1F3F7', ring: '#334155' },
                ] as { id: ThemeMode; label: string; bg: string; fg: string; ring: string }[]
              ).map((t) => {
                const active = prefs.theme === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => updatePrefs({ theme: t.id })}
                    style={{ backgroundColor: t.bg, color: t.fg, borderColor: active ? 'var(--accent)' : t.ring }}
                    className={`py-2 px-2 rounded-xl border-2 text-xs font-medium flex items-center justify-center gap-1 transition-all ${
                      active ? 'ring-2 ring-[var(--accent-soft)]' : ''
                    }`}
                  >
                    {active && <Check className="w-3 h-3" />}
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Font Family */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[var(--ink-muted)]">正文字体</div>
            <div className="grid grid-cols-2 gap-1.5 bg-[var(--bg-subtle)] p-1 rounded-xl">
              {(
                [
                  { id: 'serif', label: '衬线书卷', cls: 'font-serif-read' },
                  { id: 'sans', label: '现代无衬线', cls: 'font-sans-read' },
                ] as { id: FontFamilyKey; label: string; cls: string }[]
              ).map((f) => (
                <button
                  key={f.id}
                  onClick={() => updatePrefs({ fontFamily: f.id })}
                  className={`py-1.5 rounded-lg text-xs font-medium transition-all ${f.cls} ${
                    prefs.fontFamily === f.id
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Font Size */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-[var(--ink-muted)]">字号大小</span>
              <span className="text-[var(--ink-secondary)] tabular-nums">{FONT_SIZE_MAP[prefs.fontSize].px}</span>
            </div>
            <div className="grid grid-cols-4 gap-1 bg-[var(--bg-subtle)] p-1 rounded-xl">
              {(['sm', 'md', 'lg', 'xl'] as FontSizeKey[]).map((sz) => (
                <button
                  key={sz}
                  onClick={() => updatePrefs({ fontSize: sz })}
                  className={`py-1.5 rounded-lg text-xs font-medium transition-all ${
                    prefs.fontSize === sz
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {FONT_SIZE_MAP[sz].label}
                </button>
              ))}
            </div>
          </div>

          {/* Line Height */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[var(--ink-muted)]">行距呼吸感</div>
            <div className="grid grid-cols-3 gap-1 bg-[var(--bg-subtle)] p-1 rounded-xl">
              {(['normal', 'relaxed', 'loose'] as LineHeightKey[]).map((lh) => (
                <button
                  key={lh}
                  onClick={() => updatePrefs({ lineHeight: lh })}
                  className={`py-1.5 rounded-lg text-xs font-medium transition-all ${
                    prefs.lineHeight === lh
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {LINE_HEIGHT_MAP[lh].label}
                </button>
              ))}
            </div>
          </div>

          {/* Bilingual Layout Selector (applies to both 逐句 & 逐段) */}
          {isBilingual && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-[var(--ink-muted)]">
                双语排版方式（{readerMode === 'sentence' ? '逐句' : '逐段'}）
              </div>
              <div className={`grid gap-1 bg-[var(--bg-subtle)] p-1 rounded-xl ${isMobileViewport ? 'grid-cols-3' : 'grid-cols-2'}`}>
                {(isMobileViewport
                  ? (['interleaved', 'side-by-side', 'split-vertical'] as BilingualLayoutKey[])
                  : (['side-by-side', 'interleaved'] as BilingualLayoutKey[])
                ).map((lay) => {
                  const meta = mobileLayoutMeta[lay];
                  const Icon = meta.icon;
                  const active = activeLayout === lay;
                  return (
                    <button
                      key={lay}
                      onClick={() => setBilingualLayout(lay)}
                      className={`py-1.5 px-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-all ${
                        active
                          ? 'bg-[var(--bg-surface)] text-[var(--accent-text)] shadow-xs'
                          : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      <Icon className="w-3 h-3 shrink-0" />
                      <span>{meta.fullLabel}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Content Width (Desktop) */}
          <div className="hidden md:block space-y-1.5">
            <div className="text-[11px] font-medium text-[var(--ink-muted)]">版面栏宽</div>
            <div className="grid grid-cols-3 gap-1 bg-[var(--bg-subtle)] p-1 rounded-xl">
              {(['narrow', 'standard', 'wide'] as ContentWidthKey[]).map((cw) => (
                <button
                  key={cw}
                  onClick={() => updatePrefs({ contentWidth: cw })}
                  className={`py-1.5 rounded-lg text-xs font-medium transition-all ${
                    prefs.contentWidth === cw
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {CONTENT_WIDTH_MAP[cw].label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* More Actions Popover */}
      {showMoreMenu && (
        <div className="fixed top-[calc(env(safe-area-inset-top,0px)+3.75rem)] right-3 sm:right-4 z-40 w-64 sl-popover rounded-2xl p-2 space-y-1 text-[13px] animate-slide-up">
          {/* Read Status Selector */}
          <div className="px-2.5 py-2 space-y-1.5">
            <div className="text-[11px] font-medium text-[var(--ink-muted)]">阅读进度</div>
            <div className="grid grid-cols-3 gap-1 bg-[var(--bg-subtle)] p-0.5 rounded-lg text-xs">
              {(
                [
                  { id: 'unread', label: '未读' },
                  { id: 'reading', label: '在读' },
                  { id: 'done', label: '已读' },
                ] as const
              ).map((st) => (
                <button
                  key={st.id}
                  onClick={() => updateProgress(null, 0, st.id)}
                  className={`py-1 rounded-md font-medium transition-colors ${
                    readStatus === st.id
                      ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                      : 'text-[var(--ink-secondary)]'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>
          </div>

          <div className="h-px bg-[var(--border-subtle)] my-1" />

          <button
            onClick={() => {
              handleToggleBookmark();
              setShowMoreMenu(false);
            }}
            className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2.5 text-left"
          >
            <Star className={`w-4 h-4 ${isBookmarked ? 'fill-amber-400 text-amber-400' : ''}`} />
            <span>{isBookmarked ? '取消收藏条目' : '收藏此条目'}</span>
          </button>

          {!translating && translationStats.remaining > 0 && (
            <button
              onClick={() => {
                startStreamingTranslation(entryId, false);
                setShowMoreMenu(false);
              }}
              className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2.5 text-left"
            >
              <Languages className="w-4 h-4 text-[var(--accent-text)]" />
              <span>增量翻译未译内容 ({translationStats.remaining} 段)</span>
            </button>
          )}

          {!translating && translationStats.total > 0 && (
            <button
              onClick={() => {
                setShowMoreMenu(false);
                if (
                  translationStats.done === 0 ||
                  confirm(`确定强制重译全部 ${translationStats.total} 段内容吗？默认情况下系统已自动跳过未变更段落，仅增量翻译更新内容。`)
                ) {
                  startStreamingTranslation(entryId, true);
                }
              }}
              className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2.5 text-left"
            >
              <RotateCcw className="w-4 h-4 text-[var(--ink-secondary)]" />
              <span>强制重译全部内容</span>
            </button>
          )}

          {data.source.source_type === 'online' && (
            <button
              onClick={handleForceRefresh}
              disabled={refreshing}
              className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2.5 text-left disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{refreshing ? '正在抓取最新内容...' : '刷新源站最新正文'}</span>
            </button>
          )}

          {data.entry.raw_blob_sha256 && (
            <button
              onClick={() => {
                setShowPdf((v) => !v);
                setShowMoreMenu(false);
              }}
              className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2.5 text-left"
            >
              <BookOpen className="w-4 h-4" />
              <span>{showPdf ? '关闭原始 PDF' : '查看原始 PDF'}</span>
            </button>
          )}

          {data.entry.source_url && (
            <a
              href={data.entry.source_url}
              target="_blank"
              rel="noreferrer"
              onClick={() => setShowMoreMenu(false)}
              className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2.5 text-left"
            >
              <ExternalLink className="w-4 h-4" />
              <span>访问原文网页</span>
            </a>
          )}

          <a
            href={`/api/transfer/export/markdown/entry/${entryId}?mode=bilingual`}
            onClick={() => setShowMoreMenu(false)}
            className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2.5 text-left"
          >
            <Download className="w-4 h-4" />
            <span>导出双语 Markdown</span>
          </a>
        </div>
      )}

      {/* Status Banners */}
      {data.entry.status === 'archived_offline' && (
        <div className="px-4 sm:px-6 py-2.5 bg-[var(--status-warn-bg)] border-b border-[var(--status-warn-border)] text-xs text-[var(--status-warn-ink)] flex items-center gap-2 shrink-0">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>源站页面已下线（404/410），当前为下线归档只读副本，本地正文与批注已完整保留。</span>
        </div>
      )}
      {data.sync_error && (
        <div className="px-4 sm:px-6 py-2 bg-[var(--status-warn-bg)] border-b border-[var(--status-warn-border)] text-xs text-[var(--status-warn-ink)] shrink-0">
          按需更新源站时遇到网络异常（已展示本地缓存）：{data.sync_error}
        </div>
      )}
      {streamNotice && (
        <div className="px-4 sm:px-6 py-2 bg-[var(--accent-soft)] border-b border-[var(--accent-border)] text-xs text-[var(--accent-text)] flex items-center justify-between gap-3 shrink-0">
          <span className="min-w-0 break-words">{streamNotice}</span>
          <button onClick={() => setStreamNotice('')} className="p-0.5 rounded hover:bg-black/5 shrink-0" aria-label="关闭提示">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {streamError && (
        <div className="px-4 sm:px-6 py-2.5 bg-[var(--status-danger-bg)] border-b border-[var(--status-danger-border)] text-xs text-[var(--status-danger-ink)] flex items-center justify-between gap-3 shrink-0">
          <span className="min-w-0 break-words">{streamError}</span>
          <button onClick={onOpenSettings} className="underline font-semibold shrink-0">
            前往模型设置
          </button>
        </div>
      )}

      {/* Main Reader Split Body */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Optional Original PDF Pane: Full-width on mobile, 50% split on lg+ */}
        {showPdf && data.entry.raw_blob_sha256 && (
          <div className="w-full lg:w-1/2 border-r border-[var(--border-subtle)] bg-zinc-900 flex flex-col shrink-0">
            <div className="px-4 py-2 bg-zinc-950 text-zinc-200 text-xs flex justify-between items-center gap-2">
              <span className="truncate">
                原始 PDF
                {data.entry.meta?.page_start ? ` · 第 ${data.entry.meta.page_start}-${data.entry.meta.page_end} 页` : ''}
              </span>
              <div className="flex items-center gap-3 shrink-0">
                <a
                  href={`/api/blobs/${data.entry.raw_blob_sha256}`}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1 hover:underline text-indigo-300"
                >
                  新窗口 <ExternalLink className="w-3 h-3" />
                </a>
                <button
                  onClick={() => setShowPdf(false)}
                  className="px-2 py-1 rounded bg-white/10 hover:bg-white/20 text-white"
                >
                  返回正文
                </button>
              </div>
            </div>
            <iframe
              src={`/api/blobs/${data.entry.raw_blob_sha256}${
                data.entry.meta?.page_start ? `#page=${data.entry.meta.page_start}` : ''
              }`}
              className="flex-1 w-full bg-white"
              title="Original PDF"
            />
          </div>
        )}

        {/* Bilingual Document Canvas OR Mobile Vertical Split-Screen Reader */}
        {isBilingual && activeLayout === 'split-vertical' ? (
          <div className={`flex-1 flex flex-col overflow-hidden ${showPdf ? 'hidden lg:flex' : 'flex'}`} style={proseStyle}>
            {/* Top Pane: Original Text */}
            <div
              ref={splitTopRef}
              onPointerDown={() => markSplitDriver('top')}
              onTouchStart={() => markSplitDriver('top')}
              onWheel={() => markSplitDriver('top')}
              onScroll={() => handleSplitScroll('top')}
              style={{ flexBasis: `${splitRatio}%` }}
              className="relative min-h-0 overflow-y-auto px-4 py-4 bg-[var(--bg-reading)]"
            >
              <div className="max-w-3xl mx-auto space-y-2.5 pb-[45vh]">
                <div className="pb-3 mb-2 border-b border-[var(--border-subtle)] space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                    <span className="px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium">
                      {data.source.title}
                    </span>
                    <span>· 滚动或点按{readerMode === 'sentence' ? '句子' : '段落'}自动对齐</span>
                  </div>
                  <h1 className={`text-xl font-bold tracking-tight text-[var(--ink-primary)] leading-snug ${fontClass}`}>
                    {data.entry.title}
                  </h1>
                </div>

                {blocks.map((block) => {
                  const isPulsed = pulsedBlockId === block.id;
                  const pairs = readerMode === 'sentence' ? alignedBlocksMap.get(block.id) || null : null;

                  if (pairs && pairs.length > 1) {
                    const origAnns = annotations.filter(
                      (a) => a.block_id === block.id && a.side === 'original' && !a.is_orphaned
                    );
                    return (
                      <div key={block.id} data-split-block={block.id} className="space-y-1.5 py-1">
                        {pairs.map((pair, pIdx) => {
                          const unitId = `${block.id}:${pIdx}`;
                          const isUnitSelected = activeSentenceKey === unitId;
                          const isUnitSynced = syncedUnitId === unitId;
                          return (
                            <div
                              key={unitId}
                              data-split-unit={unitId}
                              onClick={() => handleSplitUnitTap(block, 'top', unitId)}
                              className={`rounded-xl px-2.5 py-1.5 -mx-2.5 transition-colors border-l-2 ${
                                isUnitSelected
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/55 ring-1 ring-[var(--accent-border)]'
                                  : isUnitSynced
                                  ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)]/25'
                                  : 'border-transparent'
                              }`}
                            >
                              <div
                                onMouseUp={() => handleSelectionCapture(block, 'original')}
                                onTouchEnd={() => setTimeout(() => handleSelectionCapture(block, 'original'), 80)}
                                onClick={handleRichClick}
                                className={`prose-block reader-prose ${fontClass}`}
                                dangerouslySetInnerHTML={{ __html: renderMarkdownRich(pair.original, origAnns) }}
                              />
                            </div>
                          );
                        })}
                      </div>
                    );
                  }

                  const isUnitSelected = activeBlockId === block.id && !activeSentenceKey;
                  const isUnitSynced = syncedUnitId === block.id;
                  return (
                    <div
                      key={block.id}
                      data-split-block={block.id}
                      data-split-unit={block.id}
                      onClick={() => handleSplitUnitTap(block, 'top', block.id)}
                      className={`rounded-xl px-2.5 py-2 -mx-2.5 transition-colors border-l-2 ${
                        isPulsed
                          ? 'block-focus-pulse border-[var(--accent)]'
                          : isUnitSelected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50 ring-1 ring-[var(--accent-border)]'
                          : isUnitSynced
                          ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)]/25'
                          : 'border-transparent'
                      }`}
                    >
                      {renderBlockBody(block, 'original')}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Slim Synchronized Split Control Bar */}
            <div className="h-9 px-3 bg-[var(--bg-surface)] border-y border-[var(--border-default)] flex items-center justify-between gap-2 text-[11px] shrink-0 select-none z-10 shadow-2xs">
              <span className="font-semibold text-[var(--ink-muted)]">↑ 原文</span>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setSplitSyncLocked((v) => !v)}
                  className={`px-2 py-1 rounded-lg font-medium flex items-center gap-1 transition-colors ${
                    splitSyncLocked
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)]'
                  }`}
                >
                  {splitSyncLocked ? <Link2 className="w-3 h-3" /> : <Unlink2 className="w-3 h-3" />}
                  <span>{splitSyncLocked ? '同步联动' : '自由滚动'}</span>
                </button>
                <button
                  onClick={() => setSplitRatio((r) => (r === '50' ? '40' : r === '40' ? '60' : '50'))}
                  className="px-2 py-1 rounded-lg bg-[var(--bg-subtle)] text-[var(--ink-secondary)] font-medium flex items-center gap-1 tabular-nums"
                  title="切换上下分屏比例"
                >
                  <SplitSquareVertical className="w-3 h-3" />
                  <span>{splitRatio}:{100 - Number(splitRatio)}</span>
                </button>
              </div>
              <span className="font-semibold text-[var(--accent-text)]">译文 ↓</span>
            </div>

            {/* Bottom Pane: Translation Text */}
            <div
              ref={splitBottomRef}
              onPointerDown={() => markSplitDriver('bottom')}
              onTouchStart={() => markSplitDriver('bottom')}
              onWheel={() => markSplitDriver('bottom')}
              onScroll={() => handleSplitScroll('bottom')}
              style={{ flexBasis: `${100 - Number(splitRatio)}%` }}
              className="relative min-h-0 overflow-y-auto px-4 py-4 bg-[var(--bg-canvas)]"
            >
              <div className="max-w-3xl mx-auto space-y-2.5 pb-[45vh]">
                <div className="pb-2.5 mb-2 border-b border-[var(--border-subtle)] flex items-center justify-between text-xs text-[var(--ink-muted)]">
                  <span className="font-medium text-[var(--accent-text)]">现代汉语译文</span>
                  <span className="text-[11px]">{readerMode === 'sentence' ? '逐句同步对齐' : '逐段同步对齐'}</span>
                </div>

                {blocks.map((block) => {
                  const isPulsed = pulsedBlockId === block.id;
                  const isNonText = ['code', 'math', 'image', 'hr'].includes(block.block_type);
                  const pairs = readerMode === 'sentence' ? alignedBlocksMap.get(block.id) || null : null;

                  if (pairs && pairs.length > 1) {
                    const transAnns = annotations.filter(
                      (a) => a.block_id === block.id && a.side === 'translated' && !a.is_orphaned
                    );
                    return (
                      <div key={block.id} data-split-block={block.id} className="space-y-1.5 py-1">
                        {pairs.map((pair, pIdx) => {
                          const unitId = `${block.id}:${pIdx}`;
                          const isUnitSelected = activeSentenceKey === unitId;
                          const isUnitSynced = syncedUnitId === unitId;
                          return (
                            <div
                              key={unitId}
                              data-split-unit={unitId}
                              onClick={() => handleSplitUnitTap(block, 'bottom', unitId)}
                              className={`rounded-xl px-2.5 py-1.5 -mx-2.5 transition-colors border-l-2 ${
                                isUnitSelected
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/55 ring-1 ring-[var(--accent-border)]'
                                  : isUnitSynced
                                  ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)]/25'
                                  : 'border-transparent'
                              }`}
                            >
                              <div
                                onMouseUp={() => handleSelectionCapture(block, 'translated')}
                                onTouchEnd={() => setTimeout(() => handleSelectionCapture(block, 'translated'), 80)}
                                onClick={handleRichClick}
                                className={`prose-block reader-prose ${fontClass}`}
                                dangerouslySetInnerHTML={{ __html: renderMarkdownRich(pair.translated, transAnns) }}
                              />
                            </div>
                          );
                        })}
                      </div>
                    );
                  }

                  const isUnitSelected = activeBlockId === block.id && !activeSentenceKey;
                  const isUnitSynced = syncedUnitId === block.id;
                  return (
                    <div
                      key={block.id}
                      data-split-block={block.id}
                      data-split-unit={block.id}
                      onClick={() => handleSplitUnitTap(block, 'bottom', block.id)}
                      className={`rounded-xl px-2.5 py-2 -mx-2.5 transition-colors border-l-2 ${
                        isPulsed
                          ? 'block-focus-pulse border-[var(--accent)]'
                          : isUnitSelected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]/55 ring-1 ring-[var(--accent-border)]'
                          : isUnitSynced
                          ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)]/25'
                          : 'border-transparent'
                      }`}
                    >
                      {isNonText || !block.needs_translation
                        ? renderBlockBody(block, 'original')
                        : renderBlockBody(block, 'translated')}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className={`flex-1 overflow-y-auto px-3 sm:px-7 md:px-10 py-6 sm:py-10 ${
            showPdf ? 'hidden lg:block' : 'block'
          }`}
        >
          <article className={`${canvasWidthCls} mx-auto transition-[max-width] duration-200`} style={proseStyle}>
            {/* Editorial Article Hero Header */}
            <header className="pb-6 sm:pb-8 mb-6 sm:mb-8 border-b border-[var(--border-subtle)] space-y-3.5">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <a
                  href={routeToUrl({ view: 'source', sourceId: data.source.id })}
                  onClick={(e) => handleClientLinkClick(e, () => onBackToSource(data.source.id))}
                  className="px-2.5 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium hover:opacity-85 transition-opacity"
                >
                  {data.source.title}
                </a>
                {data.entry.detected_language && (
                  <span className="px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                    {data.entry.detected_language}
                  </span>
                )}
                <span
                  className={`px-2.5 py-0.5 rounded-full tabular-nums ${
                    translationStats.total > 0 && translationStats.remaining === 0
                      ? 'bg-[var(--status-success-bg)] text-[var(--status-success-ink)] font-medium'
                      : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)]'
                  }`}
                >
                  {blocks.length} 段
                  {translationStats.total > 0 &&
                    (translationStats.remaining === 0
                      ? ` · 已译完 ${translationStats.done}/${translationStats.total}`
                      : ` · 已译 ${translationStats.done}/${translationStats.total}`)}
                </span>
                {translating && (
                  <span className="px-2.5 py-0.5 rounded-full bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] font-medium">
                    {streamProgress?.incremental
                      ? `后台增量翻译中（仅 ${streamProgress.total} 段更新，离开不中断）`
                      : '后台持续翻译中（离开页面不中断）'}
                  </span>
                )}
              </div>

              <h1
                className={`text-2xl sm:text-[30px] font-bold tracking-tight text-[var(--ink-primary)] leading-[1.3] ${fontClass}`}
              >
                {data.entry.title}
              </h1>

              <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs">
                {data.entry.raw_blob_sha256 && (
                  <button
                    onClick={() => setShowPdf((v) => !v)}
                    className="px-3 py-1.5 rounded-xl sl-btn-secondary flex items-center gap-1.5 font-medium"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>{showPdf ? '隐藏原 PDF' : '对照原 PDF'}</span>
                  </button>
                )}
                {!translating && translationStats.remaining > 0 && (
                  <button
                    onClick={() => startStreamingTranslation(entryId, false)}
                    className="px-3 py-1.5 rounded-xl sl-btn-primary flex items-center gap-1.5 font-medium"
                  >
                    <Languages className="w-3.5 h-3.5" />
                    <span>
                      {translationStats.done > 0
                        ? `继续增量翻译（剩余 ${translationStats.remaining} 段）`
                        : `开始后台翻译（${translationStats.remaining} 段）`}
                    </span>
                  </button>
                )}
                {data.entry.source_url && (
                  <a
                    href={data.entry.source_url}
                    target="_blank"
                    rel="noreferrer"
                    className="px-3 py-1.5 rounded-xl sl-btn-ghost flex items-center gap-1 text-[var(--ink-muted)] hover:text-[var(--accent-text)]"
                  >
                    <span>源站原文</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </header>

            {/* Sticky Side-by-Side Column Header */}
            {isBilingual && activeLayout === 'side-by-side' && (
              <div className="grid grid-cols-2 gap-3 sm:gap-6 md:gap-10 pb-2.5 mb-4 border-b border-[var(--border-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                <div>原文 · Original</div>
                <div className="pl-3 sm:pl-5 md:pl-8">现代汉语译文 · Translation</div>
              </div>
            )}

            {/* Blocks Stream */}
            <div className="space-y-2.5 sm:space-y-3">
              {blocks.map((block) => {
                const isActive = activeBlockId === block.id;
                const isPulsed = pulsedBlockId === block.id;
                const isNonText = ['code', 'math', 'image', 'hr'].includes(block.block_type);
                const isEditing = editingBlockId === block.id;
                const alignedPairs =
                  isBilingual && readerMode === 'sentence' && !isNonText && block.needs_translation && !isEditing
                    ? alignedBlocksMap.get(block.id) || null
                    : null;

                return (
                  <section
                    key={block.id}
                    id={`block-${block.id}`}
                    onClick={() => {
                      setActiveBlockId(block.id);
                      updateProgress(block.id, block.block_index);
                    }}
                    className={`group relative transition-colors px-2.5 sm:px-4 py-2 sm:py-2.5 -mx-2.5 sm:-mx-4 ${
                      isBilingual && (activeLayout === 'interleaved' || readerMode === 'sentence') && block.block_type === 'paragraph'
                        ? 'rounded-xl pb-4 border-b border-[var(--border-subtle)]/65'
                        : 'rounded-2xl'
                    } ${
                      isPulsed
                        ? 'block-focus-pulse'
                        : isActive
                        ? 'bg-[var(--block-hover)]'
                        : 'hover:bg-[var(--block-hover)]'
                    }`}
                  >
                    {isBilingual && activeLayout === 'side-by-side' ? (
                      isNonText ? (
                        <div>{renderBlockBody(block, 'original')}</div>
                      ) : alignedPairs && alignedPairs.length > 1 ? (
                        /* 逐句 + 左右对照: every single sentence sits horizontally level with its translation! */
                        (() => {
                          const origAnns = annotations.filter(
                            (a) => a.block_id === block.id && a.side === 'original' && !a.is_orphaned
                          );
                          const transAnns = annotations.filter(
                            (a) => a.block_id === block.id && a.side === 'translated' && !a.is_orphaned
                          );
                          const isQuote = block.block_type === 'blockquote';
                          return (
                            <div
                              className={`space-y-2 ${
                                isQuote
                                  ? 'border-l-[3px] border-[var(--border-strong)] pl-3 py-1 bg-[var(--bg-subtle)]/35 rounded-r-xl italic'
                                  : ''
                              }`}
                            >
                              {alignedPairs.map((pair, pIdx) => {
                                const sentKey = `${block.id}:${pIdx}`;
                                const isSentActive = activeSentenceKey === sentKey;
                                return (
                                  <div
                                    key={sentKey}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setActiveBlockId(block.id);
                                      setActiveSentenceKey((prev) => (prev === sentKey ? null : sentKey));
                                      updateProgress(block.id, block.block_index);
                                    }}
                                    className={`grid grid-cols-2 gap-3 sm:gap-6 md:gap-10 items-start rounded-xl px-2 py-1.5 -mx-2 transition-colors ${
                                      isSentActive
                                        ? 'bg-[var(--accent-soft)]/45 ring-1 ring-[var(--accent-border)]'
                                        : 'hover:bg-[var(--block-hover)]'
                                    }`}
                                  >
                                    <div className="min-w-0">
                                      <div
                                        onMouseUp={() => handleSelectionCapture(block, 'original')}
                                        onTouchEnd={() => setTimeout(() => handleSelectionCapture(block, 'original'), 80)}
                                        onClick={handleRichClick}
                                        className={`prose-block reader-prose ${fontClass} ${isMobileViewport ? '!text-[14.5px] !leading-[1.7]' : ''}`}
                                        dangerouslySetInnerHTML={{
                                          __html: renderMarkdownRich(pair.original, origAnns),
                                        }}
                                      />
                                    </div>
                                    <div className="min-w-0 border-l border-[var(--border-subtle)] pl-3 sm:pl-5 md:pl-8">
                                      <div
                                        onMouseUp={() => handleSelectionCapture(block, 'translated')}
                                        onTouchEnd={() => setTimeout(() => handleSelectionCapture(block, 'translated'), 80)}
                                        onClick={handleRichClick}
                                        className={`prose-block reader-prose ${fontClass} ${isMobileViewport ? '!text-[14.5px] !leading-[1.7]' : ''}`}
                                        dangerouslySetInnerHTML={{
                                          __html: renderMarkdownRich(pair.translated, transAnns),
                                        }}
                                      />
                                    </div>
                                  </div>
                                );
                              })}
                              {block.personal_override && (
                                <div className="pt-1 flex items-center gap-2 text-[11px] text-[var(--accent-text)]">
                                  <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)]">个人修订</span>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleClearPersonalOverride(block.id);
                                    }}
                                    className="underline hover:opacity-80"
                                  >
                                    恢复共享译文
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })()
                      ) : (
                        /* 逐段 + 左右对照 */
                        <div
                          className={`grid grid-cols-2 gap-3 sm:gap-6 md:gap-10 items-start ${
                            isMobileViewport ? 'text-[14.5px]' : ''
                          }`}
                        >
                          <div className="min-w-0">{renderBlockBody(block, 'original')}</div>
                          <div className="min-w-0 border-l border-[var(--border-subtle)] pl-3 sm:pl-5 md:pl-8">
                            {isEditing ? (
                              renderEditArea(block)
                            ) : (
                              <>
                                {renderBlockBody(block, 'translated')}
                                {block.personal_override && (
                                  <div className="mt-2 flex items-center gap-2 text-[11px] text-[var(--accent-text)]">
                                    <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)]">个人修订</span>
                                    <button
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        handleClearPersonalOverride(block.id);
                                      }}
                                      className="underline hover:opacity-80"
                                    >
                                      恢复共享译文
                                    </button>
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      )
                    ) : isBilingual && activeLayout === 'interleaved' ? (
                      alignedPairs && alignedPairs.length > 1 ? (
                        /* 逐句 + 上下交错 */
                        (() => {
                          const origAnns = annotations.filter(
                            (a) => a.block_id === block.id && a.side === 'original' && !a.is_orphaned
                          );
                          const transAnns = annotations.filter(
                            (a) => a.block_id === block.id && a.side === 'translated' && !a.is_orphaned
                          );
                          const isQuote = block.block_type === 'blockquote';

                          return (
                            <div
                              className={`space-y-2.5 ${
                                isQuote
                                  ? 'border-l-[3px] border-[var(--border-strong)] pl-3.5 py-1 bg-[var(--bg-subtle)]/35 rounded-r-xl italic'
                                  : ''
                              }`}
                            >
                              {alignedPairs.map((pair, pIdx) => {
                                const sentKey = `${block.id}:${pIdx}`;
                                const isSentActive = activeSentenceKey === sentKey;
                                return (
                                  <div
                                    key={sentKey}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setActiveBlockId(block.id);
                                      setActiveSentenceKey((prev) => (prev === sentKey ? null : sentKey));
                                      updateProgress(block.id, block.block_index);
                                    }}
                                    className={`rounded-xl transition-colors px-2.5 py-2 -mx-2.5 ${
                                      isSentActive
                                        ? 'bg-[var(--accent-soft)]/45 ring-1 ring-[var(--accent-border)]'
                                        : 'hover:bg-[var(--block-hover)]'
                                    }`}
                                  >
                                    <div
                                      onMouseUp={() => handleSelectionCapture(block, 'original')}
                                      onTouchEnd={() => setTimeout(() => handleSelectionCapture(block, 'original'), 80)}
                                      onClick={handleRichClick}
                                      className={`prose-block reader-prose ${fontClass}`}
                                      dangerouslySetInnerHTML={{
                                        __html: renderMarkdownRich(pair.original, origAnns),
                                      }}
                                    />
                                    <div
                                      onMouseUp={() => handleSelectionCapture(block, 'translated')}
                                      onTouchEnd={() => setTimeout(() => handleSelectionCapture(block, 'translated'), 80)}
                                      onClick={handleRichClick}
                                      className={`prose-block reader-prose ${fontClass} mt-1.5 pl-3 border-l-2 border-[var(--translation-bar)] text-[0.94em] text-[var(--ink-secondary)]`}
                                      dangerouslySetInnerHTML={{
                                        __html: renderMarkdownRich(pair.translated, transAnns),
                                      }}
                                    />
                                  </div>
                                );
                              })}
                              {block.personal_override && (
                                <div className="pt-1 flex items-center gap-2 text-[11px] text-[var(--accent-text)]">
                                  <span>个人修订译文</span>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleClearPersonalOverride(block.id);
                                    }}
                                    className="underline"
                                  >
                                    恢复共享译文
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })()
                      ) : (
                        /* 逐段 + 上下交错 */
                        <div className="space-y-2">
                          {renderBlockBody(block, 'original')}
                          {!isNonText && Boolean(block.needs_translation) && (
                            <div className="pl-3 sm:pl-3.5 py-2 pr-2.5 rounded-r-xl border-l-2 border-[var(--translation-bar)] bg-[var(--translation-bg)]">
                              {isEditing ? (
                                renderEditArea(block)
                              ) : (
                                <>
                                  {renderBlockBody(block, 'translated')}
                                  {block.personal_override && (
                                    <div className="mt-2 flex items-center gap-2 text-[11px] text-[var(--accent-text)]">
                                      <span>个人修订译文</span>
                                      <button
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleClearPersonalOverride(block.id);
                                        }}
                                        className="underline"
                                      >
                                        恢复共享译文
                                      </button>
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    ) : readerMode === 'original' ? (
                      <div className="space-y-2.5">
                        {renderBlockBody(block, 'original')}
                        {peekedBlocks[block.id] && !isNonText && Boolean(block.needs_translation) && (
                          <div className="pl-3.5 py-2.5 pr-3 rounded-r-xl border-l-2 border-[var(--translation-bar)] bg-[var(--translation-bg)] space-y-1.5 animate-fade-in">
                            <div className="flex items-center justify-between text-[11px] font-medium text-[var(--accent-text)]">
                              <span>对照译文</span>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPeekedBlocks((prev) => ({ ...prev, [block.id]: false }));
                                }}
                                className="p-0.5 rounded hover:bg-[var(--bg-hover)]"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            {renderBlockBody(block, 'translated')}
                          </div>
                        )}
                      </div>
                    ) : isNonText || !block.needs_translation ? (
                      renderBlockBody(block, 'original')
                    ) : isEditing ? (
                      renderEditArea(block)
                    ) : (
                      <div className="space-y-2.5">
                        {renderBlockBody(block, 'translated')}
                        {peekedBlocks[block.id] && (
                          <div className="pl-3.5 py-2.5 pr-3 rounded-r-xl border-l-2 border-[var(--border-strong)] bg-[var(--bg-subtle)]/55 space-y-1.5 animate-fade-in">
                            <div className="flex items-center justify-between text-[11px] font-medium text-[var(--ink-muted)]">
                              <span>对照原文</span>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPeekedBlocks((prev) => ({ ...prev, [block.id]: false }));
                                }}
                                className="p-0.5 rounded hover:bg-[var(--bg-hover)]"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            {renderBlockBody(block, 'original')}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Desktop Floating Block Actions (perched above top-right border so it never covers text!) */}
                    {!isNonText && Boolean(block.needs_translation) && !isEditing && (
                      <div
                        className={`hidden md:flex items-center gap-1 absolute -top-3.5 right-3 z-20 px-1.5 py-0.5 rounded-lg bg-[var(--bg-surface-elevated)] border border-[var(--border-default)] shadow-sm text-[11px] text-[var(--ink-secondary)] transition-opacity ${
                          isActive
                            ? 'opacity-100 pointer-events-auto'
                            : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto'
                        }`}
                      >
                        {!isBilingual && (
                          <>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setPeekedBlocks((prev) => ({ ...prev, [block.id]: !prev[block.id] }));
                              }}
                              className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] hover:text-[var(--accent-text)] flex items-center gap-1 transition-colors"
                            >
                              <Eye className="w-3 h-3" />
                              <span>{readerMode === 'original' ? '看译文' : '看原文'}</span>
                            </button>
                            <span className="w-px h-3 bg-[var(--border-subtle)]" />
                          </>
                        )}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRetranslateBlock(block.id);
                          }}
                          className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] hover:text-[var(--accent-text)] flex items-center gap-1 transition-colors"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>重译</span>
                        </button>
                        <span className="w-px h-3 bg-[var(--border-subtle)]" />
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingBlockId(block.id);
                            setEditText(block.effective_translation || '');
                          }}
                          className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] hover:text-[var(--accent-text)] flex items-center gap-1 transition-colors"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>修订</span>
                        </button>
                      </div>
                    )}

                    {/* Mobile Tap-to-Reveal Block Actions (only mounts when tapped!) */}
                    {!isNonText && Boolean(block.needs_translation) && !isEditing && isActive && (
                      <div className="md:hidden flex items-center justify-end gap-2 mt-2 text-[11px] text-[var(--ink-muted)] animate-fade-in">
                        {!isBilingual && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setPeekedBlocks((prev) => ({ ...prev, [block.id]: !prev[block.id] }));
                            }}
                            className="px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] border border-[var(--accent-border)] font-medium flex items-center gap-1"
                          >
                            <Eye className="w-3 h-3" />
                            <span>
                              {peekedBlocks[block.id]
                                ? '收起对照'
                                : readerMode === 'original'
                                ? '对照译文'
                                : '对照原文'}
                            </span>
                          </button>
                        )}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRetranslateBlock(block.id);
                          }}
                          className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:text-[var(--accent-text)] flex items-center gap-1"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>重译此段</span>
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingBlockId(block.id);
                            setEditText(block.effective_translation || '');
                          }}
                          className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:text-[var(--accent-text)] flex items-center gap-1"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>修订译文</span>
                        </button>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>

            {/* Editorial Prev / Next Navigation Cards */}
            {(data.prev_entry || data.next_entry) && (
              <nav className="mt-12 pt-8 border-t border-[var(--border-subtle)] grid grid-cols-1 sm:grid-cols-2 gap-3 pb-6">
                {data.prev_entry ? (
                  <a
                    href={routeToUrl({ view: 'reader', entryId: data.prev_entry.id })}
                    onClick={(e) => handleClientLinkClick(e, () => onOpenEntry(data.prev_entry!.id))}
                    className="sl-card-interactive rounded-2xl p-4 text-left flex items-center gap-3 group"
                  >
                    <ChevronLeft className="w-5 h-5 text-[var(--ink-muted)] group-hover:text-[var(--accent-text)] shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-[var(--ink-muted)]">上一篇</div>
                      <div className="text-sm font-semibold text-[var(--ink-primary)] group-hover:text-[var(--accent-text)] truncate mt-0.5">
                        {data.prev_entry.title}
                      </div>
                    </div>
                  </a>
                ) : (
                  <div className="hidden sm:block" />
                )}

                {data.next_entry && (
                  <a
                    href={routeToUrl({ view: 'reader', entryId: data.next_entry.id })}
                    onClick={(e) => handleClientLinkClick(e, () => onOpenEntry(data.next_entry!.id))}
                    className="sl-card-interactive rounded-2xl p-4 text-right flex items-center justify-end gap-3 group"
                  >
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-[var(--ink-muted)]">下一篇</div>
                      <div className="text-sm font-semibold text-[var(--ink-primary)] group-hover:text-[var(--accent-text)] truncate mt-0.5">
                        {data.next_entry.title}
                      </div>
                    </div>
                    <ChevronRight className="w-5 h-5 text-[var(--ink-muted)] group-hover:text-[var(--accent-text)] shrink-0" />
                  </a>
                )}
              </nav>
            )}
          </article>
        </div>
        )}

        {/* Responsive Right Drawer (Overlay Sheet on <xl, Docked Panel on xl+) */}
        {drawerTab !== 'none' && (
          <>
            <div
              className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px] xl:hidden animate-fade-in"
              onClick={() => setDrawerTab('none')}
            />
            <aside className="fixed inset-y-0 right-0 z-50 w-full max-w-[380px] xl:static xl:z-auto xl:w-96 border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col shrink-0 shadow-2xl xl:shadow-none animate-slide-in-right xl:animate-none">
              <div className="border-b border-[var(--border-subtle)] shrink-0 safe-pt xl:pt-0">
                <div className="px-4 py-3.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-semibold text-[var(--ink-primary)] truncate">
                      {drawerTab === 'toc'
                        ? `文章目录 (${headings.length})`
                        : drawerTab === 'annotations'
                        ? `划线批注 (${annotations.length})`
                        : drawerTab === 'summary'
                        ? '条目 AI 摘要'
                        : '条目 AI 问答'}
                    </span>
                  </div>
                  <button onClick={() => setDrawerTab('none')} className="p-1.5 rounded-lg sl-btn-ghost">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Drawer Inner Tabs for Quick Switching on Mobile */}
              <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] grid grid-cols-4 gap-1 xl:hidden">
                {drawerButtons.map((d) => {
                  const Icon = d.icon;
                  const active = drawerTab === d.id;
                  return (
                    <button
                      key={d.id}
                      onClick={() => setDrawerTab(d.id)}
                      className={`py-1.5 rounded-lg text-xs font-medium flex items-center justify-center gap-1 transition-colors ${
                        active
                          ? 'bg-[var(--bg-surface)] text-[var(--accent-text)] shadow-xs'
                          : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span>{d.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* TOC Panel */}
              {drawerTab === 'toc' && (
                <div className="flex-1 overflow-y-auto p-3 space-y-1">
                  {headings.length === 0 ? (
                    <div className="text-center py-12 text-xs text-[var(--ink-muted)]">当前条目未检测到章节标题</div>
                  ) : (
                    headings.map((h) => {
                      const indent = Math.max(0, Math.min(3, (h.level || 1) - 1)) * 14;
                      return (
                        <button
                          key={h.id}
                          onClick={() => {
                            scrollToBlock(h.id);
                            if (window.innerWidth < 1280) setDrawerTab('none');
                          }}
                          style={{ paddingLeft: `${12 + indent}px` }}
                          className="w-full text-left pr-3 py-2 rounded-xl hover:bg-[var(--bg-hover)] transition-colors space-y-0.5"
                        >
                          <div className="text-[13px] font-medium text-[var(--ink-primary)] line-clamp-2 leading-snug">
                            {readerMode === 'translated' && h.effective_translation
                              ? h.effective_translation
                              : h.raw_text}
                          </div>
                          {isBilingual &&
                            h.effective_translation &&
                            h.effective_translation !== h.raw_text && (
                              <div className="text-xs text-[var(--ink-muted)] line-clamp-1">
                                {h.effective_translation}
                              </div>
                            )}
                        </button>
                      );
                    })
                  )}
                </div>
              )}

              {/* Annotations Panel */}
              {drawerTab === 'annotations' && (
                <ReaderAnnotationsDrawer
                  annotations={annotations}
                  focusEditId={focusEditAnnId}
                  onClearFocusEdit={() => setFocusEditAnnId(null)}
                  onJumpToBlock={(bid) => {
                    scrollToBlock(bid);
                    if (window.innerWidth < 1280) setDrawerTab('none');
                  }}
                  onOpenEntry={(eid, bid) => {
                    onOpenEntry(eid, bid);
                    if (window.innerWidth < 1280) setDrawerTab('none');
                  }}
                  onUpdateAnnotation={updateAnnotation}
                  onDeleteAnnotation={deleteAnnotation}
                />
              )}

              {/* Summary Panel */}
              {drawerTab === 'summary' && (
                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border-subtle)]">
                    <span className="text-xs text-[var(--ink-muted)]">结构化中文摘要 · 自动持久化缓存</span>
                    <button
                      onClick={() => handleGenerateSummary(Boolean(summaryMd))}
                      disabled={summaryLoading}
                      className="px-3.5 py-1.5 rounded-xl sl-btn-primary text-xs font-medium disabled:opacity-50 shrink-0"
                    >
                      {summaryLoading ? '生成中...' : summaryMd ? '重新生成' : '生成摘要'}
                    </button>
                  </div>
                  {summaryMd ? (
                    <div
                      className="prose-block text-[14.5px] leading-[1.8] text-[var(--ink-reading)]"
                      dangerouslySetInnerHTML={{ __html: renderMarkdownRich(summaryMd) }}
                    />
                  ) : (
                    <div className="text-center py-12 space-y-2">
                      <Sparkles className="w-8 h-8 text-[var(--ink-faint)] mx-auto" />
                      <div className="text-xs text-[var(--ink-muted)]">点击右上角按钮为当前条目生成结构化中文摘要</div>
                    </div>
                  )}
                </div>
              )}

              {/* Scoped Entry RAG Chat Panel */}
              {drawerTab === 'rag' && (
                <ReaderRagDrawer
                  entryId={entryId}
                  sourceScope={data.source.scope}
                  webSearchEnabled={Boolean(data.web_search_enabled)}
                  blocks={blocks}
                  messages={ragMessages}
                  streaming={ragStreaming}
                  scope={ragScope}
                  webMode={ragWebMode}
                  activeAnchor={ragAnchor}
                  existingAnnotations={annotations}
                  onScopeChange={setRagScope}
                  onWebModeChange={setRagWebMode}
                  onClearAnchor={() => setRagAnchor(null)}
                  onNewSession={handleNewRagSession}
                  onAsk={handleAskEntryRag}
                  onScrollToBlock={(bid) => {
                    scrollToBlock(bid);
                    if (window.innerWidth < 1280) setDrawerTab('none');
                  }}
                  onOpenEntry={(eid, bid) => {
                    onOpenEntry(eid, bid);
                    if (window.innerWidth < 1280) setDrawerTab('none');
                  }}
                  onSaveMessageAsAnnotation={saveAiAnnotation}
                  onEditSavedAnnotation={openEditSavedAnnotation}
                />
              )}
            </aside>
          </>
        )}
      </div>

      {/* Mobile Compact Bottom Reader Action Bar */}
      <footer className="md:hidden bg-[var(--bg-surface)] border-t border-[var(--border-subtle)] px-2.5 pt-2 safe-pb flex items-center justify-between gap-1.5 shrink-0 z-30">
        {/* Primary 4-Mode Switcher: 逐句 / 逐段 / 原文 / 译文 */}
        <div className="flex items-center bg-[var(--bg-subtle)] p-0.5 rounded-xl border border-[var(--border-subtle)]">
          {primaryModes.map((m) => {
            const Icon = m.icon;
            return (
              <button
                key={m.id}
                onClick={() => setReaderMode(m.id)}
                className={`px-2.5 py-1 rounded-lg flex flex-col items-center justify-center gap-0.5 text-[10px] leading-none font-medium transition-all ${
                  readerMode === m.id
                    ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                    : 'text-[var(--ink-secondary)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{m.label}</span>
              </button>
            );
          })}
        </div>

        {/* Drawer Icon Triggers */}
        <div className="flex items-center gap-0.5">
          {drawerButtons.map((d) => {
            const Icon = d.icon;
            const active = drawerTab === d.id;
            return (
              <button
                key={d.id}
                onClick={() => setDrawerTab(active ? 'none' : d.id)}
                className={`relative w-9 h-9 rounded-xl flex items-center justify-center transition-colors ${
                  active ? 'bg-[var(--accent)] text-white' : 'sl-btn-ghost'
                }`}
                aria-label={d.label}
              >
                <Icon className="w-[17px] h-[17px]" />
                {d.badge !== undefined && !active && (
                  <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
                )}
              </button>
            );
          })}
        </div>
      </footer>

      {/* Compact Floating Selection Toolbar (Stage 1: 速查 · 提问 · 批注 · 复制) */}
      {selectionToolbar && (
        <SelectionToolbar
          quote={selectionToolbar.anchor.quote_text}
          rect={selectionToolbar.rect}
          onQuickLookup={() => {
            setQuickLookup(selectionToolbar);
            setSelectionToolbar(null);
          }}
          onAskAi={() => {
            setRagAnchor(selectionToolbar.anchor);
            setSelectionToolbar(null);
            setQuickLookup(null);
            setDrawerTab('rag');
          }}
          onAnnotate={() => openManualAnnotationForm(selectionToolbar)}
          onClose={() => setSelectionToolbar(null)}
        />
      )}

      {/* Ephemeral Quick Lookup Floating Card (Stage 2A: 划词速查) */}
      {quickLookup && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/25 sm:bg-transparent animate-fade-in"
            onClick={() => setQuickLookup(null)}
          />
          <QuickLookupCard
            entryId={entryId}
            sourceId={data.source.id}
            sourceScope={data.source.scope}
            canManageSource={Boolean(
              data.can_manage_source ??
                (data.source.scope === 'public' ? user.role === 'admin' : data.source.owner_id === user.id)
            )}
            webSearchEnabled={Boolean(data.web_search_enabled)}
            anchor={quickLookup.anchor}
            rect={quickLookup.rect}
            existingAnnotations={annotations}
            onClose={() => setQuickLookup(null)}
            onOpenEntry={onOpenEntry}
            onScrollToBlock={scrollToBlock}
            onSaveAnnotation={(p) => saveAiAnnotation({ anchor: quickLookup.anchor, ...p })}
            onEditSavedAnnotation={openEditSavedAnnotation}
            onContinueInRag={handleContinueFromLookup}
            onOpenSettings={() => {
              setQuickLookup(null);
              onOpenSettings();
            }}
          />
        </>
      )}

      {/* Text-selection Highlight Popover (Stage 2B: Manual 批注 form) */}
      {pendingHl && (
        <div
          style={
            typeof window !== 'undefined' && window.innerWidth >= 640
              ? { top: pendingHl.rect.top, left: pendingHl.rect.left }
              : undefined
          }
          className="fixed z-50 bottom-16 left-3 right-3 sm:bottom-auto sm:right-auto sm:w-[304px] sl-popover rounded-2xl p-4 space-y-3 text-xs animate-slide-up"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[var(--ink-primary)]">
              添加划线批注（{pendingHl.side === 'original' ? '原文' : '译文'}）
            </span>
            <button onClick={() => setPendingHl(null)} className="p-1 rounded-lg sl-btn-ghost">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="text-[11px] text-[var(--ink-muted)] line-clamp-2 border-l-2 border-[var(--border-strong)] pl-2">
            {pendingHl.quote}
          </div>
          <div className="flex items-center gap-2.5">
            {(['yellow', 'green', 'blue', 'pink'] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setHlColor(c)}
                className={`w-6 h-6 rounded-full swatch-${c} border-2 transition-transform ${
                  hlColor === c ? 'border-[var(--ink-primary)] scale-110' : 'border-transparent'
                }`}
                aria-label={`选择高亮颜色 ${c}`}
              />
            ))}
          </div>
          <textarea
            rows={2}
            value={hlNote}
            onChange={(e) => setHlNote(e.target.value)}
            placeholder="写下你的批注笔记（可选，支持 Markdown）..."
            className="w-full p-2.5 text-base sm:text-xs rounded-xl sl-input resize-none"
          />
          <div className="flex justify-end gap-2">
            <button onClick={() => setPendingHl(null)} className="px-3 py-1.5 rounded-xl sl-btn-secondary font-medium">
              取消
            </button>
            <button onClick={saveHighlight} className="px-3.5 py-1.5 rounded-xl sl-btn-primary font-medium">
              保存划线
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
