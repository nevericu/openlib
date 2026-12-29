import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight, Search, Sparkles, X } from 'lucide-react';
import { api } from '../api/client';
import type { SearchHit, Source, Tag } from '../types';
import { handleClientLinkClick, routeToUrl } from '../utils/router';

interface Props {
  initialQuery?: string;
  initialTagId?: string;
  initialSourceId?: string;
  sources: Source[];
  tags: Tag[];
  onParamsChange?: (next: { query?: string; tagId?: string; sourceId?: string }) => void;
  onOpenHit: (entryId: string, blockId?: string | null) => void;
}

export const SearchView: React.FC<Props> = ({
  initialQuery = '',
  initialTagId = '',
  initialSourceId = '',
  sources,
  tags,
  onParamsChange,
  onOpenHit,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const [sourceId, setSourceId] = useState(initialSourceId);
  const [tagId, setTagId] = useState(initialTagId);
  const [useVector, setUseVector] = useState(true);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const lastExecutedKeyRef = useRef<string | null>(null);

  const runSearch = async (
    qStr = query,
    nextTagId = tagId,
    nextSourceId = sourceId,
    syncUrl = true
  ) => {
    const trimmed = qStr.trim();
    if (!trimmed) return;
    const key = `${trimmed}|${nextTagId}|${nextSourceId}`;
    lastExecutedKeyRef.current = key;
    if (syncUrl) {
      onParamsChange?.({
        query: trimmed,
        tagId: nextTagId || undefined,
        sourceId: nextSourceId || undefined,
      });
    }
    setLoading(true);
    setSearched(true);
    try {
      const params = new URLSearchParams({
        q: trimmed,
        use_vector: String(useVector),
        limit: '30',
      });
      if (nextSourceId) {
        params.set('scope_type', 'source');
        params.set('scope_id', nextSourceId);
      }
      if (nextTagId) params.set('tag_id', nextTagId);
      const res = await api.get<{ hits: SearchHit[] }>(`/api/search?${params.toString()}`);
      setHits(res.hits);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const nextQ = initialQuery || '';
    const nextTag = initialTagId || '';
    const nextSource = initialSourceId || '';
    setQuery(nextQ);
    setTagId(nextTag);
    setSourceId(nextSource);
    const key = `${nextQ.trim()}|${nextTag}|${nextSource}`;
    if (nextQ.trim() && lastExecutedKeyRef.current !== key) {
      runSearch(nextQ, nextTag, nextSource, false);
    } else if (!nextQ.trim()) {
      lastExecutedKeyRef.current = null;
      setHits([]);
      setSearched(false);
    }
  }, [initialQuery, initialTagId, initialSourceId]);

  const badgeLabel = (m: SearchHit['match_source']) => {
    if (m === 'hybrid')
      return {
        text: '混合命中',
        cls: 'bg-[var(--accent-soft)] text-[var(--accent-text)] border-[var(--accent-border)]',
      };
    if (m === 'vector')
      return {
        text: '语义命中',
        cls: 'bg-purple-500/10 text-purple-600 dark:text-purple-300 border-purple-500/25',
      };
    if (m === 'title')
      return {
        text: '目录标题',
        cls: 'bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] border-[var(--status-warn-border)]',
      };
    return {
      text: '全文关键词',
      cls: 'bg-[var(--status-success-bg)] text-[var(--status-success-ink)] border-[var(--status-success-border)]',
    };
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--ink-primary)]">混合检索</h1>
          <p className="text-sm text-[var(--ink-secondary)]">
            融合 SQLite FTS5 全文匹配与 sqlite-vec 语义向量检索，直达双语段落。
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            runSearch();
          }}
          className="sl-card p-4 sm:p-5 rounded-2xl space-y-3.5"
        >
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="检索中英文、文言文或语义概念..."
                className="w-full pl-10 pr-9 py-2.5 text-base sm:text-sm rounded-xl sl-input"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="p-1 rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)] absolute right-2.5 top-1/2 -translate-y-1/2"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={loading || !query.trim()}
              className="px-6 py-2.5 rounded-xl sl-btn-primary text-sm font-medium disabled:opacity-50 shrink-0"
            >
              {loading ? '检索中...' : '开始检索'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-wrap items-center gap-2.5 text-xs">
            <select
              value={sourceId}
              onChange={(e) => setSourceId(e.target.value)}
              className="px-3 py-2 text-base sm:text-xs rounded-xl sl-input lg:max-w-[220px]"
            >
              <option value="">全部可见书源</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>

            <select
              value={tagId}
              onChange={(e) => setTagId(e.target.value)}
              className="px-3 py-2 text-base sm:text-xs rounded-xl sl-input lg:max-w-[180px]"
            >
              <option value="">不限标签</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>
                  #{t.name}
                </option>
              ))}
            </select>

            <label className="sm:col-span-2 lg:col-span-1 flex items-center gap-2 text-[var(--ink-secondary)] cursor-pointer py-1">
              <input
                type="checkbox"
                checked={useVector}
                onChange={(e) => setUseVector(e.target.checked)}
                className="rounded accent-indigo-600"
              />
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
              <span>启用语义向量融合</span>
            </label>
          </div>
        </form>

        {loading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="sl-card rounded-2xl p-5 space-y-2.5">
                <div className="h-4 w-48 rounded bg-[var(--bg-subtle)] animate-pulse" />
                <div className="h-4 w-full rounded bg-[var(--bg-subtle)] animate-pulse" />
                <div className="h-4 w-3/4 rounded bg-[var(--bg-subtle)] animate-pulse" />
              </div>
            ))}
          </div>
        ) : hits.length === 0 ? (
          <div className="sl-card rounded-2xl py-14 px-6 text-center space-y-2">
            <Search className="w-8 h-8 text-[var(--ink-faint)] mx-auto" />
            <div className="text-sm font-medium text-[var(--ink-primary)]">
              {searched ? '未找到匹配片段' : '输入关键词或概念开始检索'}
            </div>
            <p className="text-xs text-[var(--ink-muted)]">
              {searched ? '可以尝试更换关键词、放宽书源筛选，或检查是否已拉取正文。' : '支持同时命中原文与现代汉语译文。'}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="text-xs text-[var(--ink-muted)] px-1 tabular-nums">共找到 {hits.length} 条相关结果</div>
            {hits.map((h, i) => {
              const badge = badgeLabel(h.match_source);
              return (
                <a
                  key={`${h.entry_id}-${h.block_id || i}`}
                  href={routeToUrl({ view: 'reader', entryId: h.entry_id, blockId: h.block_id })}
                  onClick={(e) => handleClientLinkClick(e, () => onOpenHit(h.entry_id, h.block_id))}
                  className="block w-full text-left sl-card-interactive p-4 sm:p-5 rounded-2xl space-y-2.5 group"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-medium text-[var(--accent-text)] flex items-center gap-1 flex-wrap min-w-0">
                      <span className="truncate">{h.source_title}</span>
                      <ChevronRight className="w-3 h-3 text-[var(--ink-faint)] shrink-0" />
                      <span className="text-[var(--ink-primary)] font-semibold">{h.entry_title}</span>
                    </div>
                    <span className={`text-[11px] font-medium px-2.5 py-0.5 rounded-full border shrink-0 ${badge.cls}`}>
                      {badge.text}
                    </span>
                  </div>
                  <p className="text-[15px] leading-relaxed text-[var(--ink-reading)] line-clamp-3 font-serif-read">
                    {h.original_text}
                  </p>
                  {h.translated_text && (
                    <p className="text-[13.5px] leading-relaxed text-[var(--ink-secondary)] bg-[var(--translation-bg)] border-l-2 border-[var(--translation-bar)] px-3 py-2 rounded-r-xl line-clamp-2">
                      {h.translated_text}
                    </p>
                  )}
                </a>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
