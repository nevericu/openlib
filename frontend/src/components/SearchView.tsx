import React, { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { api } from '../api/client';
import type { SearchHit, Source, Tag } from '../types';

interface Props {
  initialQuery?: string;
  sources: Source[];
  tags: Tag[];
  onOpenHit: (entryId: string, blockId?: string | null) => void;
}

export const SearchView: React.FC<Props> = ({ initialQuery = '', sources, tags, onOpenHit }) => {
  const [query, setQuery] = useState(initialQuery);
  const [sourceId, setSourceId] = useState('');
  const [tagId, setTagId] = useState('');
  const [useVector, setUseVector] = useState(true);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);

  const runSearch = async (qStr = query) => {
    if (!qStr.trim()) return;
    setLoading(true);
    try {
      const params = new URLSearchParams({
        q: qStr.trim(),
        use_vector: String(useVector),
        limit: '30',
      });
      if (sourceId) {
        params.set('scope_type', 'source');
        params.set('scope_id', sourceId);
      }
      if (tagId) params.set('tag_id', tagId);
      const res = await api.get<{ hits: SearchHit[] }>(`/api/search?${params.toString()}`);
      setHits(res.hits);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialQuery) {
      setQuery(initialQuery);
      runSearch(initialQuery);
    }
  }, [initialQuery]);

  const badgeLabel = (m: SearchHit['match_source']) => {
    if (m === 'hybrid') return { text: '混合命中', cls: 'bg-indigo-50 text-indigo-700' };
    if (m === 'vector') return { text: '语义命中', cls: 'bg-purple-50 text-purple-700' };
    if (m === 'title') return { text: '目录标题', cls: 'bg-amber-50 text-amber-800' };
    return { text: '全文关键词', cls: 'bg-emerald-50 text-emerald-700' };
  };

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-4xl mx-auto space-y-5">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            runSearch();
          }}
          className="bg-white p-4 rounded-2xl border border-[#e6dfd3] space-y-3"
        >
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#8a8275] absolute left-3.5 top-3" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="检索中英文、文言文或语义概念（支持 FTS5 + sqlite-vec 混合检索）..."
                className="w-full pl-10 pr-4 py-2 text-sm border border-[#dfd8cb] rounded-xl focus:outline-none focus:border-[#3b4cca]"
              />
            </div>
            <button type="submit" className="px-5 py-2 rounded-xl bg-[#2c357a] text-white text-sm font-medium">
              检索
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <select value={sourceId} onChange={(e) => setSourceId(e.target.value)} className="px-2.5 py-1.5 border border-[#dfd8cb] rounded-lg bg-white">
              <option value="">全部可见书源</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>{s.title}</option>
              ))}
            </select>
            <select value={tagId} onChange={(e) => setTagId(e.target.value)} className="px-2.5 py-1.5 border border-[#dfd8cb] rounded-lg bg-white">
              <option value="">不限标签</option>
              {tags.map((t) => (
                <option key={t.id} value={t.id}>#{t.name}</option>
              ))}
            </select>
            <label className="flex items-center gap-1.5 text-[#5c564d]">
              <input type="checkbox" checked={useVector} onChange={(e) => setUseVector(e.target.checked)} />
              启用语义向量融合（已配置 Embedding 模型时生效）
            </label>
          </div>
        </form>

        {loading ? (
          <div className="text-center py-12 text-sm text-[#7c7469]">正在检索...</div>
        ) : hits.length === 0 ? (
          <div className="text-center py-12 text-sm text-[#8a8275]">输入关键词开始搜索</div>
        ) : (
          <div className="space-y-3">
            {hits.map((h, i) => {
              const badge = badgeLabel(h.match_source);
              return (
                <button
                  key={`${h.entry_id}-${h.block_id || i}`}
                  onClick={() => onOpenHit(h.entry_id, h.block_id)}
                  className="w-full text-left bg-white p-4 rounded-xl border border-[#e6dfd3] hover:border-[#3b4cca] transition space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-medium text-[#2c357a]">
                      {h.source_title} <span className="text-[#9a9286]">/</span> {h.entry_title}
                    </div>
                    <span className={`text-[11px] px-2 py-0.5 rounded-full ${badge.cls}`}>{badge.text}</span>
                  </div>
                  <p className="text-sm text-[#26231f] line-clamp-3 font-serif-read">{h.original_text}</p>
                  {h.translated_text && (
                    <p className="text-xs text-[#5c564d] bg-[#faf8f5] p-2 rounded-lg line-clamp-2">{h.translated_text}</p>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
