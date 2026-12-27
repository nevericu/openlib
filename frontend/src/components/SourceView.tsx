import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Globe,
  Languages,
  MessageSquare,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../api/client';
import type { EntryListItem, Shelf, Source, Tag, TermItem } from '../types';

interface Props {
  sourceId: string;
  shelves: Shelf[];
  allTags: Tag[];
  onOpenEntry: (entryId: string) => void;
  onAskSourceRag: (source: Source) => void;
  onSourceDeleted: () => void;
  onJobsChanged: () => void;
  onRefreshSidebar: () => void;
}

export const SourceView: React.FC<Props> = ({
  sourceId,
  shelves,
  allTags,
  onOpenEntry,
  onAskSourceRag,
  onSourceDeleted,
  onJobsChanged,
  onRefreshSidebar,
}) => {
  const [source, setSource] = useState<Source | null>(null);
  const [canManage, setCanManage] = useState(false);
  const [isBookmarked, setIsBookmarked] = useState(false);
  const [entries, setEntries] = useState<EntryListItem[]>([]);
  const [terms, setTerms] = useState<TermItem[]>([]);
  const [sourceTags, setSourceTags] = useState<Tag[]>([]);
  const [tab, setTab] = useState<'entries' | 'terminology' | 'settings'>('entries');
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');

  // Terminology form
  const [srcTerm, setSrcTerm] = useState('');
  const [tgtTerm, setTgtTerm] = useState('');
  const [termNote, setTermNote] = useState('');

  // Settings form
  const [editTitle, setEditTitle] = useState('');
  const [editShelfId, setEditShelfId] = useState('');
  const [editSyncMode, setEditSyncMode] = useState<'on_demand' | 'full'>('on_demand');
  const [editInterval, setEditInterval] = useState('');
  const [editTtl, setEditTtl] = useState(168);
  const [editLang, setEditLang] = useState<'auto' | 'en' | 'classical_zh' | 'modern_zh'>('auto');
  const [editStyle, setEditStyle] = useState<'academic' | 'technical' | 'classical' | 'custom'>('academic');
  const [editPrompt, setEditPrompt] = useState('');
  const [editKeepTerms, setEditKeepTerms] = useState(true);
  const [editPlaywright, setEditPlaywright] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await api.get<{
        source: Source;
        can_manage: boolean;
        is_bookmarked: boolean;
        terminology: TermItem[];
        tags: Tag[];
        entries: EntryListItem[];
      }>(`/api/sources/${sourceId}`);
      setSource(res.source);
      setCanManage(res.can_manage);
      setIsBookmarked(res.is_bookmarked);
      setTerms(res.terminology);
      setSourceTags(res.tags);
      setEntries(res.entries);

      setEditTitle(res.source.title);
      setEditShelfId(res.source.shelf_id || '');
      setEditSyncMode(res.source.sync_mode);
      setEditInterval(res.source.sync_interval_hours ? String(res.source.sync_interval_hours) : '');
      setEditTtl(res.source.ttl_hours);
      setEditLang(res.source.language_mode);
      setEditStyle(res.source.translation_style);
      setEditPrompt(res.source.custom_prompt || '');
      setEditKeepTerms(Boolean(res.source.keep_original_terms));
      setEditPlaywright(Boolean(res.source.use_playwright));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [sourceId]);

  const showToast = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(''), 4000);
  };

  const toggleBookmark = async () => {
    const res = await api.post<{ bookmarked: boolean }>('/api/bookmarks/toggle', {
      target_type: 'source',
      target_id: sourceId,
    });
    setIsBookmarked(res.bookmarked);
  };

  const triggerSync = async (mode: 'catalog' | 'full') => {
    try {
      const res = await api.post<any>(`/api/sources/${sourceId}/sync?mode=${mode}`);
      if (res.mode === 'catalog') {
        showToast(`目录更新完成：发现 ${res.result.discovered} 篇，新增 ${res.result.added} 篇`);
        await load();
      } else {
        showToast('已启动后台全量同步任务，可在左侧任务面板查看进度');
        onJobsChanged();
      }
    } catch (err: any) {
      showToast(`同步失败：${err.message}`);
    }
  };

  const triggerBatch = async (kind: 'batch-translate' | 'batch-summary' | 'rebuild-embeddings', label: string) => {
    try {
      await api.post(`/api/sources/${sourceId}/${kind}`);
      showToast(`已启动「${label}」后台任务`);
      onJobsChanged();
    } catch (err: any) {
      showToast(`启动失败：${err.message}`);
    }
  };

  const handleReupload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const fd = new FormData();
    fd.append('file', f);
    try {
      const res = await api.post<any>(`/api/sources/${sourceId}/reupload`, fd);
      showToast(`覆盖更新完成：保留未变内容块 ${res.preserved_blocks} 个，更新 ${res.changed_blocks} 个`);
      await load();
    } catch (err: any) {
      showToast(`重新上传失败：${err.message}`);
    } finally {
      e.target.value = '';
    }
  };

  const handleAddTerm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!srcTerm.trim() || !tgtTerm.trim()) return;
    await api.post(`/api/sources/${sourceId}/terminology`, {
      source_term: srcTerm.trim(),
      target_term: tgtTerm.trim(),
      note: termNote.trim(),
    });
    setSrcTerm('');
    setTgtTerm('');
    setTermNote('');
    await load();
  };

  const handleDeleteTerm = async (tid: string) => {
    await api.delete(`/api/sources/${sourceId}/terminology/${tid}`);
    await load();
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.put(`/api/sources/${sourceId}`, {
      title: editTitle,
      shelf_id: editShelfId || null,
      sync_mode: editSyncMode,
      sync_interval_hours: editInterval ? Number(editInterval) : null,
      ttl_hours: Number(editTtl),
      language_mode: editLang,
      translation_style: editStyle,
      custom_prompt: editPrompt,
      keep_original_terms: editKeepTerms,
      use_playwright: editPlaywright,
    });
    showToast('书源设置已保存');
    onRefreshSidebar();
    await load();
  };

  const handleDeleteSource = async () => {
    if (!confirm(`确定永久删除书源「${source?.title}」及其下所有条目与译文吗？`)) return;
    await api.delete(`/api/sources/${sourceId}`);
    onRefreshSidebar();
    onSourceDeleted();
  };

  const toggleSourceTag = async (tag: Tag) => {
    const linked = sourceTags.some((t) => t.id === tag.id);
    await api.post(linked ? '/api/tags/unlink' : '/api/tags/link', {
      tag_id: tag.id,
      target_type: 'source',
      target_id: sourceId,
    });
    await load();
  };

  if (loading || !source) {
    return <div className="p-8 text-sm text-[#6d665c]">正在加载书源...</div>;
  }

  const filteredEntries = entries.filter(
    (e) =>
      !filter.trim() ||
      e.title.toLowerCase().includes(filter.toLowerCase()) ||
      e.path.toLowerCase().includes(filter.toLowerCase())
  );

  const sameScopeShelves = shelves.filter((s) => s.scope === source.scope);

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="px-6 py-5 bg-white border-b border-[#e6dfd3]">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1.5 flex-wrap">
              <span className="text-[11px] px-2 py-0.5 rounded-full font-medium bg-[#eef0fb] text-[#2c357a]">
                {source.scope === 'public' ? '公共书库' : '个人空间'}
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#f3efe8] text-[#5c564d]">
                {source.source_type === 'online' ? `线上 · ${source.adapter_type}` : `线下 · ${source.adapter_type}`}
              </span>
              {source.source_type === 'online' && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">
                  {source.sync_mode === 'full' ? '全量更新模式' : `按需增量更新 (TTL ${source.ttl_hours}h)`}
                </span>
              )}
              {source.sync_interval_hours && (
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 flex items-center gap-1">
                  <Clock className="w-3 h-3" /> 每 {source.sync_interval_hours}h 自动更新
                </span>
              )}
            </div>
            <h1 className="text-xl font-semibold text-[#1f1d1a]">{source.title}</h1>
            {source.root_url && (
              <a
                href={source.root_url}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-[#3b4cca] hover:underline flex items-center gap-1 mt-1"
              >
                <Globe className="w-3.5 h-3.5" /> {source.root_url}
              </a>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
            <button
              onClick={toggleBookmark}
              className={`px-3 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 transition ${
                isBookmarked
                  ? 'bg-amber-50 border-amber-300 text-amber-800'
                  : 'border-[#dfd8cb] text-[#5c564d] hover:bg-[#f3efe8]'
              }`}
            >
              <Star className={`w-3.5 h-3.5 ${isBookmarked ? 'fill-amber-500 text-amber-500' : ''}`} />
              {isBookmarked ? '已收藏' : '收藏'}
            </button>
            <button
              onClick={() => onAskSourceRag(source)}
              className="px-3 py-1.5 rounded-lg bg-[#2c357a] hover:bg-[#232b64] text-white text-xs font-medium flex items-center gap-1.5"
            >
              <MessageSquare className="w-3.5 h-3.5" /> 问答此书源
            </button>
          </div>
        </div>

        {/* Action Toolbar */}
        <div className="flex flex-wrap items-center gap-2 mt-4">
          {canManage && source.source_type === 'online' && (
            <>
              <button
                onClick={() => triggerSync('catalog')}
                className="px-2.5 py-1.5 rounded-lg border border-[#dfd8cb] hover:bg-[#f3efe8] text-xs flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" /> 刷新目录索引
              </button>
              <button
                onClick={() => triggerSync('full')}
                className="px-2.5 py-1.5 rounded-lg border border-[#dfd8cb] hover:bg-[#f3efe8] text-xs flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#3b4cca]" /> 立即全量更新
              </button>
            </>
          )}
          {canManage && source.source_type === 'offline' && (
            <label className="px-2.5 py-1.5 rounded-lg border border-[#dfd8cb] hover:bg-[#f3efe8] text-xs flex items-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5" /> 重新上传增量更新
              <input type="file" className="hidden" accept=".pdf,.md,.markdown,.txt,.zip,.tar.gz,.tgz" onChange={handleReupload} />
            </label>
          )}
          {canManage && (
            <>
              <button
                onClick={() => triggerBatch('batch-translate', '批量预翻译')}
                className="px-2.5 py-1.5 rounded-lg border border-[#dfd8cb] hover:bg-[#f3efe8] text-xs flex items-center gap-1.5"
              >
                <Languages className="w-3.5 h-3.5" /> 批量预翻译
              </button>
              <button
                onClick={() => triggerBatch('batch-summary', '批量生成摘要')}
                className="px-2.5 py-1.5 rounded-lg border border-[#dfd8cb] hover:bg-[#f3efe8] text-xs flex items-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" /> 批量摘要
              </button>
              <button
                onClick={() => triggerBatch('rebuild-embeddings', '重建向量索引')}
                className="px-2.5 py-1.5 rounded-lg border border-[#dfd8cb] hover:bg-[#f3efe8] text-xs"
              >
                重建向量索引
              </button>
            </>
          )}
          <a
            href={`/api/transfer/export/markdown/source/${sourceId}?mode=bilingual`}
            className="px-2.5 py-1.5 rounded-lg border border-[#dfd8cb] hover:bg-[#f3efe8] text-xs flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" /> 导出双语 MD
          </a>
          <a
            href={`/api/transfer/export/archive?export_scope=source&source_id=${sourceId}`}
            className="px-2.5 py-1.5 rounded-lg border border-[#dfd8cb] hover:bg-[#f3efe8] text-xs flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" /> 导出归档包
          </a>
        </div>

        {/* Tags strip */}
        {allTags.length > 0 && (
          <div className="flex items-center gap-1.5 mt-3 flex-wrap">
            <span className="text-[11px] text-[#7c7469]">标签：</span>
            {allTags.map((t) => {
              const active = sourceTags.some((st) => st.id === t.id);
              return (
                <button
                  key={t.id}
                  onClick={() => toggleSourceTag(t)}
                  className={`text-[11px] px-2 py-0.5 rounded-full border transition ${
                    active ? 'bg-[#2c357a] text-white border-[#2c357a]' : 'bg-white border-[#dfd8cb] text-[#5c564d] hover:bg-[#f3efe8]'
                  }`}
                >
                  #{t.name}
                </button>
              );
            })}
          </div>
        )}

        {notice && (
          <div className="mt-3 text-xs px-3 py-2 rounded-lg bg-[#eef0fb] text-[#2c357a] border border-[#cfd5f6]">
            {notice}
          </div>
        )}
        {source.sync_error && (
          <div className="mt-3 text-xs px-3 py-2 rounded-lg bg-red-50 text-red-700 border border-red-200">
            最近同步提示：{source.sync_error}
          </div>
        )}

        <div className="flex gap-5 mt-4 -mb-5 border-t border-[#f3efe8] pt-2">
          {[
            { id: 'entries', label: `条目目录 (${entries.length})`, icon: BookOpen },
            { id: 'terminology', label: `术语表 (${terms.length})`, icon: Languages },
            ...(canManage ? [{ id: 'settings', label: '书源设置', icon: Settings }] : []),
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id as any)}
                className={`pb-2.5 text-xs font-medium border-b-2 flex items-center gap-1.5 transition ${
                  tab === t.id ? 'border-[#2c357a] text-[#2c357a]' : 'border-transparent text-[#6d665c] hover:text-[#1f1d1a]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" /> {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab content */}
      <div className="flex-1 overflow-y-auto p-6">
        {tab === 'entries' && (
          <div className="max-w-4xl">
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="过滤条目名称或路径..."
              className="w-full mb-4 px-3.5 py-2 text-sm bg-white border border-[#dfd8cb] rounded-xl focus:outline-none focus:border-[#3b4cca]"
            />
            {filteredEntries.length === 0 ? (
              <div className="text-center py-12 text-sm text-[#7c7469] bg-white rounded-xl border border-[#e6dfd3]">
                暂无匹配条目。线上书源可点击上方「刷新目录索引」发现页面。
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-[#e6dfd3] divide-y divide-[#f0eae0]">
                {filteredEntries.map((ent) => (
                  <button
                    key={ent.id}
                    onClick={() => onOpenEntry(ent.id)}
                    className="w-full text-left px-4 py-3 hover:bg-[#faf7f1] transition flex items-center justify-between gap-4"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <FileText className="w-4 h-4 text-[#7c7469] shrink-0" />
                        <span className="font-medium text-sm text-[#1f1d1a] truncate">{ent.title}</span>
                        {ent.read_status === 'done' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                        {Boolean(ent.is_bookmarked) && <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500 shrink-0" />}
                      </div>
                      <div className="text-[11px] text-[#8a8275] mt-0.5 truncate pl-6">{ent.path}</div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 text-[11px]">
                      {ent.status === 'indexed' && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
                          待按需抓取
                        </span>
                      )}
                      {ent.status === 'archived_offline' && (
                        <span className="px-2 py-0.5 rounded-full bg-stone-100 text-stone-600 border border-stone-300">
                          下线归档
                        </span>
                      )}
                      {ent.status === 'fetched' && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700">
                          已拉取 · {ent.block_count} 块
                          {ent.translated_block_count > 0 ? ` · 已译 ${ent.translated_block_count}` : ''}
                        </span>
                      )}
                      {Boolean(ent.has_summary) && (
                        <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700">摘要</span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'terminology' && (
          <div className="max-w-3xl space-y-4">
            <p className="text-xs text-[#6d665c]">
              术语表会在翻译该书源下所有条目时自动注入提示词，确保整套书的哲学、技术或古籍术语译法一致。
            </p>
            {canManage && (
              <form onSubmit={handleAddTerm} className="bg-white p-4 rounded-xl border border-[#e6dfd3] grid grid-cols-12 gap-2">
                <input
                  value={srcTerm}
                  onChange={(e) => setSrcTerm(e.target.value)}
                  placeholder="原文术语（如 transcendental）"
                  className="col-span-4 px-3 py-1.5 text-sm border border-[#dfd8cb] rounded-lg"
                />
                <input
                  value={tgtTerm}
                  onChange={(e) => setTgtTerm(e.target.value)}
                  placeholder="标准译法（如 先验）"
                  className="col-span-4 px-3 py-1.5 text-sm border border-[#dfd8cb] rounded-lg"
                />
                <input
                  value={termNote}
                  onChange={(e) => setTermNote(e.target.value)}
                  placeholder="备注（选填）"
                  className="col-span-3 px-3 py-1.5 text-sm border border-[#dfd8cb] rounded-lg"
                />
                <button
                  type="submit"
                  className="col-span-1 bg-[#2c357a] text-white rounded-lg flex items-center justify-center hover:bg-[#232b64]"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </form>
            )}
            <div className="bg-white rounded-xl border border-[#e6dfd3] divide-y divide-[#f0eae0]">
              {terms.length === 0 ? (
                <div className="p-6 text-center text-xs text-[#7c7469]">暂无术语条目</div>
              ) : (
                terms.map((t) => (
                  <div key={t.id} className="px-4 py-2.5 flex items-center justify-between text-sm">
                    <div>
                      <span className="font-medium text-[#1f1d1a]">{t.source_term}</span>
                      <span className="mx-2 text-[#9a9286]">→</span>
                      <span className="text-[#2c357a] font-medium">{t.target_term}</span>
                      {t.note && <span className="ml-2 text-xs text-[#7c7469]">({t.note})</span>}
                    </div>
                    {canManage && (
                      <button onClick={() => handleDeleteTerm(t.id)} className="text-[#9a9286] hover:text-red-600 p-1">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === 'settings' && canManage && (
          <form onSubmit={handleSaveSettings} className="max-w-2xl bg-white p-6 rounded-xl border border-[#e6dfd3] space-y-4 text-sm">
            <div>
              <label className="block text-xs font-medium text-[#5c564d] mb-1">书源标题</label>
              <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className="w-full px-3 py-2 border border-[#dfd8cb] rounded-lg" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#5c564d] mb-1">所属书架</label>
                <select value={editShelfId} onChange={(e) => setEditShelfId(e.target.value)} className="w-full px-3 py-2 border border-[#dfd8cb] rounded-lg bg-white">
                  {sameScopeShelves.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#5c564d] mb-1">语种策略</label>
                <select value={editLang} onChange={(e) => setEditLang(e.target.value as any)} className="w-full px-3 py-2 border border-[#dfd8cb] rounded-lg bg-white">
                  <option value="auto">自动检测</option>
                  <option value="en">强制英文</option>
                  <option value="classical_zh">强制文言文</option>
                  <option value="modern_zh">仅现代中文（不译）</option>
                </select>
              </div>
            </div>

            {source.source_type === 'online' && (
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#5c564d] mb-1">更新方式</label>
                  <select value={editSyncMode} onChange={(e) => setEditSyncMode(e.target.value as any)} className="w-full px-3 py-2 border border-[#dfd8cb] rounded-lg bg-white">
                    <option value="on_demand">按需增量更新</option>
                    <option value="full">全量更新</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5c564d] mb-1">按需 TTL（小时）</label>
                  <input type="number" min={0} value={editTtl} onChange={(e) => setEditTtl(Number(e.target.value))} className="w-full px-3 py-2 border border-[#dfd8cb] rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5c564d] mb-1">定时更新周期（小时）</label>
                  <input type="number" min={1} value={editInterval} onChange={(e) => setEditInterval(e.target.value)} placeholder="留空仅手动" className="w-full px-3 py-2 border border-[#dfd8cb] rounded-lg" />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#5c564d] mb-1">翻译风格</label>
                <select value={editStyle} onChange={(e) => setEditStyle(e.target.value as any)} className="w-full px-3 py-2 border border-[#dfd8cb] rounded-lg bg-white">
                  <option value="academic">学术哲学</option>
                  <option value="technical">技术文档</option>
                  <option value="classical">古籍白话</option>
                  <option value="custom">自定义</option>
                </select>
              </div>
              <div className="flex flex-col justify-end gap-2 pb-1">
                <label className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={editKeepTerms} onChange={(e) => setEditKeepTerms(e.target.checked)} />
                  括号保留原词术语
                </label>
                {source.source_type === 'online' && (
                  <label className="flex items-center gap-2 text-xs">
                    <input type="checkbox" checked={editPlaywright} onChange={(e) => setEditPlaywright(e.target.checked)} />
                    启用 Playwright 渲染
                  </label>
                )}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#5c564d] mb-1">自定义附加 Prompt</label>
              <textarea rows={2} value={editPrompt} onChange={(e) => setEditPrompt(e.target.value)} className="w-full px-3 py-2 border border-[#dfd8cb] rounded-lg" />
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-[#f0eae0]">
              <button
                type="button"
                onClick={handleDeleteSource}
                className="px-3.5 py-2 rounded-lg text-xs text-red-600 border border-red-200 hover:bg-red-50 flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" /> 删除此书源
              </button>
              <button type="submit" className="px-5 py-2 rounded-lg bg-[#2c357a] hover:bg-[#232b64] text-white text-xs font-medium">
                保存修改
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
