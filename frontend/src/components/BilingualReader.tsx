import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  Edit3,
  ExternalLink,
  FileText,
  Highlighter,
  Languages,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Rows3,
  Send,
  Sparkles,
  Square,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { api, consumeSSE } from '../api/client';
import type { Annotation, BlockItem, Citation, EntryDetailResponse, RagMessage, Tag, User } from '../types';
import { renderLatexToHtml, renderMarkdownRich } from '../utils/render';

type ViewMode = 'side-by-side' | 'interleaved' | 'original' | 'translated';

interface Props {
  entryId: string;
  focusBlockId?: string | null;
  user: User;
  allTags: Tag[];
  onBackToSource: (sourceId: string) => void;
  onOpenEntry: (entryId: string, blockId?: string | null) => void;
  onOpenSettings: () => void;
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

export const BilingualReader: React.FC<Props> = ({
  entryId,
  focusBlockId,
  user,
  allTags,
  onBackToSource,
  onOpenEntry,
  onOpenSettings,
}) => {
  const [data, setData] = useState<EntryDetailResponse | null>(null);
  const [blocks, setBlocks] = useState<BlockItem[]>([]);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>('side-by-side');
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);
  const [pulsedBlockId, setPulsedBlockId] = useState<string | null>(null);

  // Translation streaming state
  const [translating, setTranslating] = useState(false);
  const [streamProgress, setStreamProgress] = useState<{ done: number; total: number } | null>(null);
  const [streamError, setStreamError] = useState('');
  const [streamingBlockId, setStreamingBlockId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Editing block translation
  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');

  // Right drawer
  const [drawerTab, setDrawerTab] = useState<'none' | 'annotations' | 'summary' | 'rag'>('none');
  const [summaryMd, setSummaryMd] = useState<string | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);

  // Entry-scoped RAG chat
  const [ragSessionId, setRagSessionId] = useState<string | null>(null);
  const [ragMessages, setRagMessages] = useState<RagMessage[]>([]);
  const [ragQuestion, setRagQuestion] = useState('');
  const [ragStreaming, setRagStreaming] = useState(false);

  // PDF preview
  const [showPdf, setShowPdf] = useState(false);

  // Highlight selection popover
  const [pendingHl, setPendingHl] = useState<PendingHighlight | null>(null);
  const [hlNote, setHlNote] = useState('');
  const [hlColor, setHlColor] = useState<'yellow' | 'green' | 'blue' | 'pink'>('yellow');

  const [readStatus, setReadStatus] = useState<'unread' | 'reading' | 'done'>('unread');
  const [isBookmarked, setIsBookmarked] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const scrollToBlock = (bid: string) => {
    setTimeout(() => {
      const el = document.getElementById(`block-${bid}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setPulsedBlockId(bid);
        setTimeout(() => setPulsedBlockId(null), 2000);
      }
    }, 120);
  };

  const startStreamingTranslation = (targetEntryId: string, force = false) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setTranslating(true);
    setStreamError('');
    setStreamProgress(null);

    consumeSSE(
      `/api/entries/${targetEntryId}/translate/stream?force=${force ? 'true' : 'false'}`,
      { method: 'GET' },
      {
        signal: ctrl.signal,
        onEvent: (ev, payload) => {
          if (ev === 'start') {
            setStreamProgress({ done: 0, total: payload.total });
          } else if (ev === 'block_start') {
            setStreamingBlockId(payload.block_id);
            setBlocks((prev) =>
              prev.map((b) =>
                b.id === payload.block_id ? { ...b, effective_translation: '', shared_translation: '' } : b
              )
            );
          } else if (ev === 'block_delta') {
            setBlocks((prev) =>
              prev.map((b) =>
                b.id === payload.block_id
                  ? {
                      ...b,
                      effective_translation: (b.effective_translation || '') + payload.delta,
                    }
                  : b
              )
            );
          } else if (ev === 'block_done') {
            setStreamProgress({ done: payload.done, total: payload.total });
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
          } else if (ev === 'error') {
            setStreamError(payload.message || '翻译出错');
            setTranslating(false);
            setStreamingBlockId(null);
          } else if (ev === 'done') {
            setTranslating(false);
            setStreamingBlockId(null);
          }
        },
        onError: (err) => {
          setStreamError(err.message);
          setTranslating(false);
          setStreamingBlockId(null);
        },
      }
    );
  };

  const loadEntry = async (autoSync = true) => {
    abortRef.current?.abort();
    setLoading(true);
    setStreamError('');
    setRagSessionId(null);
    setRagMessages([]);
    setShowPdf(false);
    try {
      const res = await api.get<EntryDetailResponse>(`/api/entries/${entryId}?auto_sync=${autoSync}`);
      setData(res);
      setBlocks(res.blocks);
      setAnnotations(res.annotations);
      setSummaryMd(res.entry.summary_md);
      setReadStatus(res.progress.status);
      setIsBookmarked(res.is_bookmarked);

      if (focusBlockId) {
        scrollToBlock(focusBlockId);
      } else if (res.progress.last_block_id) {
        scrollToBlock(res.progress.last_block_id);
      }

      // Auto-trigger on-demand streaming translation if any translatable block lacks fresh cache
      const needsAuto = res.blocks.some(
        (b) => b.needs_translation && (!b.effective_translation || b.is_stale_translation)
      );
      if (needsAuto) {
        startStreamingTranslation(entryId, false);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadEntry(true);
    return () => {
      abortRef.current?.abort();
    };
  }, [entryId]);

  useEffect(() => {
    if (focusBlockId && !loading) {
      scrollToBlock(focusBlockId);
    }
  }, [focusBlockId]);

  const handleForceRefresh = async () => {
    setRefreshing(true);
    try {
      await api.post(`/api/entries/${entryId}/refresh`);
      await loadEntry(false);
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

  const handleMouseUpOnContent = (e: React.MouseEvent, block: BlockItem, side: 'original' | 'translated') => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      return;
    }
    const quote = sel.toString().trim();
    if (quote.length < 2) return;
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const fullText = side === 'original' ? block.raw_text : block.effective_translation || '';
    const idx = fullText.indexOf(quote);
    const startOffset = idx >= 0 ? idx : 0;
    const endOffset = idx >= 0 ? idx + quote.length : quote.length;
    const prefix = idx >= 0 ? fullText.slice(Math.max(0, idx - 32), idx) : '';
    const suffix = idx >= 0 ? fullText.slice(endOffset, endOffset + 32) : '';

    setPendingHl({
      blockId: block.id,
      side,
      quote,
      prefix,
      suffix,
      startOffset,
      endOffset,
      rect: { top: Math.max(64, rect.top - 52), left: Math.min(window.innerWidth - 320, Math.max(16, rect.left)) },
    });
    setHlNote('');
  };

  const saveHighlight = async () => {
    if (!pendingHl) return;
    const res = await api.post<{ annotation: Annotation }>('/api/annotations', {
      entry_id: entryId,
      block_id: pendingHl.blockId,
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

  const handleAskEntryRag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ragQuestion.trim() || ragStreaming || !data) return;
    let sid = ragSessionId;
    if (!sid) {
      const created = await api.post<{ session: { id: string } }>('/api/rag/sessions', {
        title: `条目问答：${data.entry.title.slice(0, 40)}`,
        scope_type: 'entry',
        scope_id: entryId,
      });
      sid = created.session.id;
      setRagSessionId(sid);
    }
    const q = ragQuestion.trim();
    setRagQuestion('');
    const tempUserMsg: RagMessage = { id: `u-${Date.now()}`, role: 'user', content_md: q, citations: [], created_at: new Date().toISOString() };
    const tempAsstId = `a-${Date.now()}`;
    const tempAsstMsg: RagMessage = { id: tempAsstId, role: 'assistant', content_md: '', citations: [], created_at: new Date().toISOString() };
    setRagMessages((prev) => [...prev, tempUserMsg, tempAsstMsg]);
    setRagStreaming(true);

    let cites: Citation[] = [];
    await consumeSSE(
      `/api/rag/sessions/${sid}/ask`,
      { method: 'POST', body: JSON.stringify({ question: q }) },
      {
        onEvent: (ev, payload) => {
          if (ev === 'citations') {
            cites = payload.citations || [];
            setRagMessages((prev) => prev.map((m) => (m.id === tempAsstId ? { ...m, citations: cites } : m)));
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

  const renderBlockBody = (block: BlockItem, side: 'original' | 'translated') => {
    const text = side === 'original' ? block.raw_text : block.effective_translation || '';
    const blockAnns = annotations.filter((a) => a.block_id === block.id && a.side === side && !a.is_orphaned);

    if (block.block_type === 'hr') {
      return <hr className="border-[#e6dfd3] my-2" />;
    }
    if (block.block_type === 'code') {
      return (
        <pre className="bg-[#1e1e24] text-[#ebe9e1] text-xs p-3.5 rounded-lg overflow-x-auto font-mono leading-relaxed">
          <code>{block.raw_text}</code>
        </pre>
      );
    }
    if (block.block_type === 'math') {
      return (
        <div
          className="py-2 overflow-x-auto text-center"
          dangerouslySetInnerHTML={{ __html: renderLatexToHtml(block.raw_text, true) }}
        />
      );
    }
    if (block.block_type === 'image') {
      const imgSrc = block.blob_sha256 ? `/api/blobs/${block.blob_sha256}` : block.meta?.src;
      return (
        <figure className="my-1">
          {imgSrc && <img src={imgSrc} alt={block.meta?.alt || block.raw_text} className="max-w-full rounded-lg border border-[#e6dfd3]" />}
          {block.meta?.alt && <figcaption className="text-xs text-[#7c7469] mt-1">{block.meta.alt}</figcaption>}
        </figure>
      );
    }

    if (side === 'translated' && !text) {
      if (!block.needs_translation) {
        return <div className="text-xs text-[#a39b8f] italic select-none">（现代汉语 / 无需翻译）</div>;
      }
      return (
        <div className="text-xs text-[#8a8275] italic flex items-center gap-1.5">
          {streamingBlockId === block.id ? '正在流式翻译...' : '等待翻译...'}
        </div>
      );
    }

    const html = renderMarkdownRich(text, blockAnns);
    const headingCls =
      block.block_type === 'heading'
        ? block.level <= 1
          ? 'text-2xl font-bold text-[#1f1d1a] mt-2'
          : block.level === 2
          ? 'text-lg font-semibold text-[#1f1d1a] mt-1'
          : 'text-base font-semibold text-[#2d2924]'
        : block.block_type === 'blockquote'
        ? 'border-l-3 border-[#c9bfa9] pl-3.5 text-[#4f4940] italic'
        : 'text-[15.5px] text-[#26231f]';

    return (
      <div
        onMouseUp={(e) => handleMouseUpOnContent(e, block, side)}
        onClick={handleRichClick}
        className={`prose-block font-serif-read ${headingCls}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  };

  if (loading || !data) {
    return (
      <div className="h-full flex items-center justify-center text-sm text-[#6d665c]">
        <RefreshCw className="w-4 h-4 animate-spin mr-2" /> 正在加载条目（如为按需线上页面将自动同步最新正文）...
      </div>
    );
  }

  const orphanedAnns = annotations.filter((a) => Boolean(a.is_orphaned));
  const activeAnns = annotations.filter((a) => !a.is_orphaned);

  return (
    <div className="h-full flex flex-col overflow-hidden bg-[#faf8f5]">
      {/* Reader Header */}
      <header className="px-4 py-2.5 bg-white border-b border-[#e6dfd3] flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button
            onClick={() => onBackToSource(data.source.id)}
            className="p-1.5 rounded-lg hover:bg-[#f3efe8] text-[#5c564d]"
            title="返回书源目录"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="text-[11px] text-[#7c7469] truncate">
              {data.source.title}
              {data.entry.detected_language && ` · ${data.entry.detected_language}`}
            </div>
            <h1 className="text-sm font-semibold text-[#1f1d1a] truncate">{data.entry.title}</h1>
          </div>
        </div>

        {/* Center 4-Mode View Switcher */}
        <div className="flex items-center bg-[#f3efe8] p-0.5 rounded-lg text-xs">
          {[
            { id: 'side-by-side', label: '左右对照', icon: Columns2 },
            { id: 'interleaved', label: '上下交错', icon: Rows3 },
            { id: 'original', label: '纯原文', icon: FileText },
            { id: 'translated', label: '纯译文', icon: Languages },
          ].map((m) => {
            const Icon = m.icon;
            return (
              <button
                key={m.id}
                onClick={() => setViewMode(m.id as ViewMode)}
                className={`px-2.5 py-1 rounded-md flex items-center gap-1 font-medium transition ${
                  viewMode === m.id ? 'bg-white text-[#1f1d1a] shadow-xs' : 'text-[#6d665c] hover:text-[#1f1d1a]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{m.label}</span>
              </button>
            );
          })}
        </div>

        {/* Right Actions */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {translating ? (
            <button
              onClick={() => {
                abortRef.current?.abort();
                setTranslating(false);
              }}
              className="px-2.5 py-1.5 rounded-lg bg-amber-100 text-amber-900 text-xs font-medium flex items-center gap-1"
            >
              <Square className="w-3 h-3 fill-amber-700" />
              {streamProgress ? `翻译中 ${streamProgress.done}/${streamProgress.total}` : '翻译中...'}
            </button>
          ) : (
            <button
              onClick={() => startStreamingTranslation(entryId, true)}
              className="px-2.5 py-1.5 rounded-lg border border-[#dfd8cb] hover:bg-[#f3efe8] text-xs flex items-center gap-1"
              title="重新翻译全部需要翻译的块"
            >
              <Languages className="w-3.5 h-3.5 text-[#3b4cca]" /> 翻译
            </button>
          )}

          {data.source.source_type === 'online' && (
            <button
              onClick={handleForceRefresh}
              disabled={refreshing}
              className="px-2.5 py-1.5 rounded-lg border border-[#dfd8cb] hover:bg-[#f3efe8] text-xs flex items-center gap-1"
              title="强制从源站抓取最新内容"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} /> 刷新
            </button>
          )}

          {data.entry.raw_blob_sha256 && (
            <button
              onClick={() => setShowPdf((v) => !v)}
              className={`px-2.5 py-1.5 rounded-lg border text-xs ${
                showPdf ? 'bg-[#2c357a] text-white border-[#2c357a]' : 'border-[#dfd8cb] hover:bg-[#f3efe8]'
              }`}
            >
              {showPdf ? '关闭原 PDF' : '查看原 PDF'}
            </button>
          )}

          <select
            value={readStatus}
            onChange={(e) => updateProgress(null, 0, e.target.value as any)}
            className="px-2 py-1.5 rounded-lg border border-[#dfd8cb] bg-white text-xs"
          >
            <option value="unread">未读</option>
            <option value="reading">在读</option>
            <option value="done">已读</option>
          </select>

          <button
            onClick={handleToggleBookmark}
            className="p-1.5 rounded-lg border border-[#dfd8cb] hover:bg-[#f3efe8]"
            title="收藏条目"
          >
            <Star className={`w-3.5 h-3.5 ${isBookmarked ? 'fill-amber-500 text-amber-500' : 'text-[#6d665c]'}`} />
          </button>

          <a
            href={`/api/transfer/export/markdown/entry/${entryId}?mode=bilingual`}
            className="p-1.5 rounded-lg border border-[#dfd8cb] hover:bg-[#f3efe8] text-[#5c564d]"
            title="导出双语 Markdown"
          >
            <Download className="w-3.5 h-3.5" />
          </a>

          <div className="flex items-center border border-[#dfd8cb] rounded-lg overflow-hidden">
            {[
              { id: 'annotations', icon: Highlighter, title: `批注 (${annotations.length})` },
              { id: 'summary', icon: Sparkles, title: 'AI 摘要' },
              { id: 'rag', icon: MessageSquare, title: '条目 AI 问答' },
            ].map((d) => {
              const Icon = d.icon;
              return (
                <button
                  key={d.id}
                  onClick={() => setDrawerTab(drawerTab === d.id ? 'none' : (d.id as any))}
                  title={d.title}
                  className={`p-1.5 transition ${
                    drawerTab === d.id ? 'bg-[#2c357a] text-white' : 'bg-white text-[#5c564d] hover:bg-[#f3efe8]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Banners */}
      {data.entry.status === 'archived_offline' && (
        <div className="px-5 py-2 bg-stone-100 border-b border-stone-300 text-xs text-stone-700 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          源站页面已下线（404/410），当前为<strong>下线归档只读副本</strong>，所有本地正文与批注均已完整保留。
        </div>
      )}
      {data.sync_error && (
        <div className="px-5 py-2 bg-amber-50 border-b border-amber-200 text-xs text-amber-900">
          按需更新源站时遇到网络异常（已展示本地缓存）：{data.sync_error}
        </div>
      )}
      {streamError && (
        <div className="px-5 py-2 bg-red-50 border-b border-red-200 text-xs text-red-700 flex items-center justify-between">
          <span>{streamError}</span>
          <button onClick={onOpenSettings} className="underline font-medium ml-3">
            前往模型设置
          </button>
        </div>
      )}

      {/* Main Split Area */}
      <div className="flex-1 flex overflow-hidden">
        {/* Optional Original PDF pane */}
        {showPdf && data.entry.raw_blob_sha256 && (
          <div className="w-1/2 border-r border-[#e6dfd3] bg-stone-800 flex flex-col">
            <div className="px-3 py-1.5 bg-stone-900 text-stone-200 text-xs flex justify-between items-center">
              <span>
                原始 PDF 文档
                {data.entry.meta?.page_start ? `（第 ${data.entry.meta.page_start}-${data.entry.meta.page_end} 页）` : ''}
              </span>
              <a
                href={`/api/blobs/${data.entry.raw_blob_sha256}`}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 hover:underline"
              >
                新窗口打开 <ExternalLink className="w-3 h-3" />
              </a>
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

        {/* Bilingual Document Canvas */}
        <div className="flex-1 overflow-y-auto px-4 md:px-8 py-6">
          <div className={viewMode === 'side-by-side' ? 'max-w-6xl mx-auto' : 'max-w-3xl mx-auto'}>
            {viewMode === 'side-by-side' && (
              <div className="grid grid-cols-2 gap-6 pb-2 mb-4 border-b border-[#e6dfd3] text-xs font-medium text-[#7c7469]">
                <div>原文（Original）</div>
                <div>现代汉语白话译文（Translated）</div>
              </div>
            )}

            <div className="space-y-3">
              {blocks.map((block) => {
                const isHovered = hoveredBlockId === block.id;
                const isPulsed = pulsedBlockId === block.id;
                const isNonText = ['code', 'math', 'image', 'hr'].includes(block.block_type);
                const isEditing = editingBlockId === block.id;

                return (
                  <div
                    key={block.id}
                    id={`block-${block.id}`}
                    onMouseEnter={() => setHoveredBlockId(block.id)}
                    onMouseLeave={() => setHoveredBlockId(null)}
                    onClick={() => updateProgress(block.id, block.block_index)}
                    className={`group rounded-xl transition px-3 py-2.5 ${
                      isPulsed
                        ? 'block-focus-pulse'
                        : isHovered
                        ? 'bg-[#f4f0e8]/80'
                        : 'bg-transparent'
                    }`}
                  >
                    {viewMode === 'side-by-side' ? (
                      isNonText ? (
                        <div>{renderBlockBody(block, 'original')}</div>
                      ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
                          <div className="min-w-0">{renderBlockBody(block, 'original')}</div>
                          <div className="min-w-0 relative">
                            {isEditing ? (
                              <div className="space-y-2">
                                <textarea
                                  rows={4}
                                  value={editText}
                                  onChange={(e) => setEditText(e.target.value)}
                                  className="w-full p-2.5 text-sm bg-white border border-[#3b4cca] rounded-lg focus:outline-none"
                                />
                                <div className="flex items-center justify-between text-xs">
                                  <span className="text-[#7c7469]">
                                    {data.source.scope === 'public' && user.role !== 'admin'
                                      ? '将保存为个人译文覆盖（不影响全站共享译文）'
                                      : '将保存为共享译文'}
                                  </span>
                                  <div className="flex gap-1.5">
                                    <button
                                      onClick={() => setEditingBlockId(null)}
                                      className="px-2.5 py-1 rounded border border-[#dfd8cb]"
                                    >
                                      取消
                                    </button>
                                    <button
                                      onClick={() => handleSaveManualTranslation(block.id)}
                                      className="px-3 py-1 rounded bg-[#2c357a] text-white"
                                    >
                                      保存
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <>
                                {renderBlockBody(block, 'translated')}
                                {block.personal_override && (
                                  <div className="mt-1 flex items-center gap-2 text-[11px] text-indigo-700">
                                    <span>个人修订译文</span>
                                    <button
                                      onClick={() => handleClearPersonalOverride(block.id)}
                                      className="underline hover:text-indigo-900"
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
                    ) : viewMode === 'interleaved' ? (
                      <div className="space-y-2">
                        {renderBlockBody(block, 'original')}
                        {!isNonText && block.needs_translation ? (
                          <div className="pl-3.5 border-l-2 border-[#c7cff5] bg-[#f8f9fe]/70 py-1.5 pr-2 rounded-r-lg">
                            {renderBlockBody(block, 'translated')}
                          </div>
                        ) : null}
                      </div>
                    ) : viewMode === 'original' ? (
                      renderBlockBody(block, 'original')
                    ) : isNonText || !block.needs_translation ? (
                      renderBlockBody(block, 'original')
                    ) : (
                      renderBlockBody(block, 'translated')
                    )}

                    {/* Subtle inline block actions on hover */}
                    {!isNonText && block.needs_translation && !isEditing && (
                      <div className="flex items-center justify-end gap-2 mt-1 opacity-0 group-hover:opacity-100 transition text-[11px] text-[#7c7469]">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRetranslateBlock(block.id);
                          }}
                          className="hover:text-[#2c357a] flex items-center gap-1"
                        >
                          <RotateCcw className="w-3 h-3" /> 重译此块
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingBlockId(block.id);
                            setEditText(block.effective_translation || '');
                          }}
                          className="hover:text-[#2c357a] flex items-center gap-1"
                        >
                          <Edit3 className="w-3 h-3" /> 修订译文
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Entry footer prev/next */}
            <div className="mt-10 pt-5 border-t border-[#e6dfd3] flex items-center justify-between text-xs">
              {data.prev_entry ? (
                <button
                  onClick={() => onOpenEntry(data.prev_entry!.id)}
                  className="flex items-center gap-1 text-[#3b4cca] hover:underline"
                >
                  <ChevronLeft className="w-4 h-4" /> 上一篇：{data.prev_entry.title}
                </button>
              ) : (
                <span />
              )}
              {data.next_entry && (
                <button
                  onClick={() => onOpenEntry(data.next_entry!.id)}
                  className="flex items-center gap-1 text-[#3b4cca] hover:underline"
                >
                  下一篇：{data.next_entry.title} <ChevronRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right Drawer: Annotations / Summary / Scoped RAG */}
        {drawerTab !== 'none' && (
          <aside className="w-80 lg:w-96 border-l border-[#e6dfd3] bg-white flex flex-col shrink-0">
            <div className="px-4 py-3 border-b border-[#eee8dc] flex items-center justify-between">
              <span className="text-xs font-semibold text-[#1f1d1a]">
                {drawerTab === 'annotations' ? `划线批注 (${annotations.length})` : drawerTab === 'summary' ? '条目 AI 摘要' : '条目上下文 AI 问答'}
              </span>
              <button onClick={() => setDrawerTab('none')} className="p-1 hover:bg-[#f3efe8] rounded">
                <X className="w-4 h-4 text-[#6d665c]" />
              </button>
            </div>

            {drawerTab === 'annotations' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
                <p className="text-[#7c7469]">在原文或译文侧选中任意文本即可创建多色高亮与 Markdown 笔记。</p>

                {orphanedAnns.length > 0 && (
                  <div className="space-y-2">
                    <div className="font-semibold text-amber-800 flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5" /> 原文已变更 · 悬空批注 ({orphanedAnns.length})
                    </div>
                    {orphanedAnns.map((ann) => (
                      <div key={ann.id} className="p-3 rounded-xl bg-amber-50/80 border border-amber-200 space-y-1.5">
                        <div className="text-[11px] text-amber-800 font-medium">原摘录（{ann.side === 'original' ? '原文侧' : '译文侧'}）</div>
                        <blockquote className="border-l-2 border-amber-400 pl-2 text-[#3a352e]">{ann.quote_text}</blockquote>
                        {ann.note_md && <p className="text-[#1f1d1a] whitespace-pre-wrap">{ann.note_md}</p>}
                        <div className="flex justify-end">
                          <button onClick={() => deleteAnnotation(ann.id)} className="text-red-600 hover:underline">
                            删除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {activeAnns.length === 0 && orphanedAnns.length === 0 ? (
                  <div className="text-center py-8 text-[#9a9286]">暂无批注</div>
                ) : (
                  <div className="space-y-2.5">
                    {activeAnns.map((ann) => (
                      <div
                        key={ann.id}
                        className="p-3 rounded-xl border border-[#e6dfd3] hover:border-[#c9bfa9] transition space-y-1.5 cursor-pointer"
                        onClick={() => ann.block_id && scrollToBlock(ann.block_id)}
                      >
                        <div className="flex items-center justify-between">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] hl-${ann.color}`}>
                            {ann.side === 'original' ? '原文侧' : '译文侧'}
                          </span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteAnnotation(ann.id);
                            }}
                            className="text-[#9a9286] hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <blockquote className="border-l-2 border-[#c9bfa9] pl-2 text-[#4b463e] line-clamp-3">
                          {ann.quote_text}
                        </blockquote>
                        {ann.note_md && <div className="text-[#1f1d1a] whitespace-pre-wrap pt-1">{ann.note_md}</div>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {drawerTab === 'summary' && (
              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-sm">
                <div className="flex justify-between items-center">
                  <span className="text-xs text-[#7c7469]">摘要按需生成并持久缓存于 SQLite</span>
                  <button
                    onClick={() => handleGenerateSummary(Boolean(summaryMd))}
                    disabled={summaryLoading}
                    className="px-3 py-1.5 rounded-lg bg-[#2c357a] text-white text-xs font-medium disabled:opacity-50"
                  >
                    {summaryLoading ? '生成中...' : summaryMd ? '重新生成' : '生成摘要'}
                  </button>
                </div>
                {summaryMd ? (
                  <div
                    className="prose-block text-sm leading-relaxed"
                    dangerouslySetInnerHTML={{ __html: renderMarkdownRich(summaryMd) }}
                  />
                ) : (
                  <div className="text-center py-10 text-xs text-[#8a8275]">点击上方按钮为当前条目生成结构化中文摘要</div>
                )}
              </div>
            )}

            {drawerTab === 'rag' && (
              <div className="flex-1 flex flex-col overflow-hidden">
                <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
                  {ragMessages.length === 0 && (
                    <div className="text-center py-8 text-[#8a8275]">针对当前条目提问，回答将附带内容块级可点击引用。</div>
                  )}
                  {ragMessages.map((m) => (
                    <div
                      key={m.id}
                      className={`p-3 rounded-xl ${
                        m.role === 'user' ? 'bg-[#eef0fb] text-[#1f1d1a] ml-6' : 'bg-[#f8f5ef] border border-[#e6dfd3]'
                      }`}
                    >
                      <div
                        className="prose-block text-xs leading-relaxed"
                        dangerouslySetInnerHTML={{ __html: renderMarkdownRich(m.content_md || '...') }}
                      />
                      {m.citations && m.citations.length > 0 && (
                        <div className="mt-2 pt-2 border-t border-[#e6dfd3] flex flex-wrap gap-1">
                          {m.citations.map((c) => (
                            <button
                              key={`${c.block_id}-${c.index}`}
                              onClick={() => scrollToBlock(c.block_id)}
                              className="px-1.5 py-0.5 rounded bg-white border border-[#cfd5f6] text-[#2c357a] hover:bg-[#eef0fb] text-[11px]"
                              title={c.excerpt}
                            >
                              [{c.index}] 块 #{c.block_index}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <form onSubmit={handleAskEntryRag} className="p-3 border-t border-[#eee8dc] flex gap-2">
                  <input
                    value={ragQuestion}
                    onChange={(e) => setRagQuestion(e.target.value)}
                    placeholder="向本条目提问..."
                    className="flex-1 px-3 py-2 text-xs border border-[#dfd8cb] rounded-lg focus:outline-none focus:border-[#3b4cca]"
                  />
                  <button
                    type="submit"
                    disabled={ragStreaming}
                    className="px-3 py-2 rounded-lg bg-[#2c357a] text-white disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" />
                  </button>
                </form>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* Text-selection Highlight Popover */}
      {pendingHl && (
        <div
          style={{ top: pendingHl.rect.top, left: pendingHl.rect.left }}
          className="fixed z-50 w-72 bg-white border border-[#d6ccbc] rounded-xl shadow-xl p-3 space-y-2 text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="font-medium text-[#1f1d1a]">
              添加划线批注（{pendingHl.side === 'original' ? '原文' : '译文'}）
            </span>
            <button onClick={() => setPendingHl(null)} className="text-[#8a8275]">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex items-center gap-2">
            {(['yellow', 'green', 'blue', 'pink'] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setHlColor(c)}
                className={`w-5 h-5 rounded-full hl-${c} border-2 ${hlColor === c ? 'border-[#1f1d1a]' : 'border-transparent'}`}
              />
            ))}
          </div>
          <textarea
            rows={2}
            value={hlNote}
            onChange={(e) => setHlNote(e.target.value)}
            placeholder="写下你的批注笔记（可选，支持 Markdown）..."
            className="w-full p-2 border border-[#dfd8cb] rounded-lg text-xs"
          />
          <div className="flex justify-end gap-1.5">
            <button onClick={() => setPendingHl(null)} className="px-2.5 py-1 rounded border border-[#dfd8cb]">
              取消
            </button>
            <button onClick={saveHighlight} className="px-3 py-1 rounded bg-[#2c357a] text-white font-medium">
              保存划线
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
