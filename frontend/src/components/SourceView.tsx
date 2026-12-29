import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Clock,
  Download,
  FileText,
  Globe,
  HardDrive,
  Languages,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import { api } from '../api/client';
import type { EntryListItem, Shelf, Source, Tag, TermItem } from '../types';
import { type SourceTab, handleClientLinkClick, routeToUrl } from '../utils/router';

interface Props {
  sourceId: string;
  activeTab?: SourceTab;
  onTabChange?: (tab: SourceTab) => void;
  shelves: Shelf[];
  allTags: Tag[];
  onBackToLibrary: () => void;
  onOpenEntry: (entryId: string) => void;
  onAskSourceRag: (source: Source) => void;
  onSourceDeleted: () => void;
  onJobsChanged: () => void;
  onRefreshSidebar: () => void;
}

type EntryStatusFilter = 'all' | 'fetched' | 'indexed' | 'done';

export const SourceView: React.FC<Props> = ({
  sourceId,
  activeTab = 'entries',
  onTabChange,
  shelves,
  allTags,
  onBackToLibrary,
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
  const [localTab, setLocalTab] = useState<SourceTab>(activeTab);
  const [filter, setFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<EntryStatusFilter>('all');
  const [showActionsMenu, setShowActionsMenu] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setLocalTab(activeTab);
  }, [activeTab]);

  const rawTab = onTabChange ? activeTab : localTab;
  const tab: SourceTab = rawTab === 'settings' && !canManage ? 'entries' : rawTab;
  const setTab = (next: SourceTab) => {
    setLocalTab(next);
    onTabChange?.(next);
  };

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

  const load = async (silent = false) => {
    if (!silent) {
      setLoading(true);
      setLoadError('');
      setSource(null);
    }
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

      if (!silent) {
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
      }
    } catch (err: any) {
      if (!silent) {
        setLoadError(err?.message || '无法加载该书源，可能已被删除或无权访问');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    load(false);
  }, [sourceId]);

  const hasTranslatingEntries = useMemo(() => entries.some((e) => Boolean(e.is_translating)), [entries]);

  useEffect(() => {
    if (!hasTranslatingEntries) return;
    const timer = window.setInterval(() => {
      load(true);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [hasTranslatingEntries, sourceId]);

  const showToast = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(''), 4500);
  };

  const toggleBookmark = async () => {
    const res = await api.post<{ bookmarked: boolean }>('/api/bookmarks/toggle', {
      target_type: 'source',
      target_id: sourceId,
    });
    setIsBookmarked(res.bookmarked);
  };

  const triggerSync = async (mode: 'catalog' | 'full') => {
    setShowActionsMenu(false);
    try {
      const res = await api.post<any>(`/api/sources/${sourceId}/sync?mode=${mode}`);
      if (res.mode === 'catalog') {
        showToast(`目录更新完成：发现 ${res.result.discovered} 篇，新增 ${res.result.added} 篇`);
        await load();
      } else {
        showToast('已启动后台全量同步任务，可在后台任务面板查看进度');
        onJobsChanged();
      }
    } catch (err: any) {
      showToast(`同步失败：${err.message}`);
    }
  };

  const triggerBatch = async (kind: 'batch-translate' | 'batch-summary' | 'rebuild-embeddings', label: string) => {
    setShowActionsMenu(false);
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

  const filteredEntries = useMemo(() => {
    return entries.filter((e) => {
      if (statusFilter === 'fetched' && e.status !== 'fetched') return false;
      if (statusFilter === 'indexed' && e.status !== 'indexed') return false;
      if (statusFilter === 'done' && e.read_status !== 'done') return false;
      if (!filter.trim()) return true;
      const q = filter.toLowerCase();
      return e.title.toLowerCase().includes(q) || e.path.toLowerCase().includes(q);
    });
  }, [entries, filter, statusFilter]);

  if (loading) {
    return (
      <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="max-w-5xl mx-auto space-y-5">
          <div className="h-6 w-24 rounded-lg bg-[var(--bg-subtle)] animate-pulse" />
          <div className="h-9 w-2/3 rounded-xl bg-[var(--bg-subtle)] animate-pulse" />
          <div className="h-64 rounded-2xl bg-[var(--bg-subtle)] animate-pulse" />
        </div>
      </div>
    );
  }

  if (loadError || !source) {
    return (
      <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-10">
        <div className="max-w-xl mx-auto sl-card rounded-3xl p-8 text-center space-y-4">
          <BookOpen className="w-10 h-10 text-[var(--ink-faint)] mx-auto" />
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">无法加载该书源</h2>
            <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
              {loadError || '该书源可能已被删除，或你当前没有访问权限。'}
            </p>
          </div>
          <div className="flex items-center justify-center gap-2.5 pt-2">
            <button
              onClick={() => load(false)}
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
    );
  }

  const sameScopeShelves = shelves.filter((s) => s.scope === source.scope);
  const fetchedCount = entries.filter((e) => e.status === 'fetched').length;
  const doneCount = entries.filter((e) => e.read_status === 'done').length;
  const isOnline = source.source_type === 'online';

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg-canvas)]">
      {/* Top Hero Banner (scrolls naturally so mobile always has full reading room!) */}
      <div className="bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] px-4 sm:px-6 lg:px-8 pt-4 sm:pt-6 pb-5">
        <div className="max-w-5xl mx-auto space-y-4">
          {/* Back + Metadata Badges */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <a
              href={routeToUrl({ view: 'library' })}
              onClick={(e) => handleClientLinkClick(e, onBackToLibrary)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>返回书库</span>
            </a>

            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] px-2.5 py-0.5 rounded-full font-medium bg-[var(--accent-soft)] text-[var(--accent-text)]">
                {source.scope === 'public' ? '公共书库' : '个人空间'}
              </span>
              <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)] inline-flex items-center gap-1">
                {isOnline ? <Globe className="w-3 h-3" /> : <HardDrive className="w-3 h-3" />}
                {isOnline ? `线上 · ${source.adapter_type}` : `线下 · ${source.adapter_type}`}
              </span>
              {isOnline && (
                <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-[var(--status-success-bg)] text-[var(--status-success-ink)]">
                  {source.sync_mode === 'full' ? '全量模式' : `按需增量 (TTL ${source.ttl_hours}h)`}
                </span>
              )}
              {source.sync_interval_hours && (
                <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] inline-flex items-center gap-1">
                  <Clock className="w-3 h-3" /> 每 {source.sync_interval_hours}h
                </span>
              )}
            </div>
          </div>

          {/* Title & Primary Actions */}
          <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
            <div className="min-w-0 space-y-1.5">
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[var(--ink-primary)] leading-snug">
                {source.title}
              </h1>
              {source.root_url && (
                <a
                  href={source.root_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs text-[var(--accent-text)] hover:underline break-all"
                >
                  <Globe className="w-3.5 h-3.5 shrink-0" />
                  <span>{source.root_url}</span>
                </a>
              )}
              <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-[var(--ink-muted)] tabular-nums">
                <span>
                  共 <strong className="text-[var(--ink-primary)]">{entries.length}</strong> 篇条目
                </span>
                <span>·</span>
                <span>
                  已拉取 <strong className="text-[var(--ink-primary)]">{fetchedCount}</strong> 篇
                </span>
                {doneCount > 0 && (
                  <>
                    <span>·</span>
                    <span>
                      已读 <strong className="text-[var(--status-success-ink)]">{doneCount}</strong> 篇
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Clean Action Group */}
            <div className="flex flex-wrap items-center gap-2 shrink-0 relative">
              <button
                onClick={() => onAskSourceRag(source)}
                className="px-3.5 py-2 rounded-xl sl-btn-primary text-xs font-medium flex items-center gap-1.5 shadow-xs"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>问答此书源</span>
              </button>

              <button
                onClick={toggleBookmark}
                className={`px-3 py-2 rounded-xl border text-xs font-medium flex items-center gap-1.5 transition-colors ${
                  isBookmarked
                    ? 'bg-[var(--status-warn-bg)] border-[var(--status-warn-border)] text-[var(--status-warn-ink)]'
                    : 'sl-btn-secondary'
                }`}
              >
                <Star className={`w-3.5 h-3.5 ${isBookmarked ? 'fill-amber-400 text-amber-400' : ''}`} />
                <span>{isBookmarked ? '已收藏' : '收藏'}</span>
              </button>

              {canManage && isOnline && (
                <button
                  onClick={() => triggerSync('catalog')}
                  className="px-3 py-2 rounded-xl sl-btn-secondary text-xs font-medium flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>刷新目录</span>
                </button>
              )}

              {canManage && !isOnline && (
                <label className="px-3 py-2 rounded-xl sl-btn-secondary text-xs font-medium flex items-center gap-1.5 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>重新上传</span>
                  <input
                    type="file"
                    className="hidden"
                    accept=".pdf,.md,.markdown,.txt,.zip,.tar.gz,.tgz"
                    onChange={handleReupload}
                  />
                </label>
              )}

              {/* Grouped Secondary Operations Dropdown */}
              <div className="relative">
                <button
                  onClick={() => setShowActionsMenu((v) => !v)}
                  className="px-3 py-2 rounded-xl sl-btn-secondary text-xs font-medium flex items-center gap-1"
                >
                  <span>批量与导出</span>
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>

                {showActionsMenu && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setShowActionsMenu(false)} />
                    <div className="absolute right-0 mt-2 z-40 w-52 sl-popover rounded-2xl p-1.5 space-y-0.5 text-xs animate-slide-up">
                      {canManage && isOnline && (
                        <button
                          onClick={() => triggerSync('full')}
                          className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2 text-left"
                        >
                          <RefreshCw className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                          <span>立即全量同步正文</span>
                        </button>
                      )}
                      {canManage && (
                        <>
                          <button
                            onClick={() => triggerBatch('batch-translate', '批量预翻译')}
                            className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2 text-left"
                          >
                            <Languages className="w-3.5 h-3.5" />
                            <span>批量预翻译</span>
                          </button>
                          <button
                            onClick={() => triggerBatch('batch-summary', '批量生成摘要')}
                            className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2 text-left"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>批量生成摘要</span>
                          </button>
                          <button
                            onClick={() => triggerBatch('rebuild-embeddings', '重建向量索引')}
                            className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2 text-left"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            <span>重建向量索引</span>
                          </button>
                          <div className="h-px bg-[var(--border-subtle)] my-1" />
                        </>
                      )}
                      <a
                        href={`/api/transfer/export/markdown/source/${sourceId}?mode=bilingual`}
                        onClick={() => setShowActionsMenu(false)}
                        className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2 text-left"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>导出双语 Markdown</span>
                      </a>
                      <a
                        href={`/api/transfer/export/archive?export_scope=source&source_id=${sourceId}`}
                        onClick={() => setShowActionsMenu(false)}
                        className="w-full px-3 py-2 rounded-xl sl-btn-ghost flex items-center gap-2 text-left"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>导出完整归档包 (.zip)</span>
                      </a>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Tags Strip */}
          {allTags.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap pt-1">
              <span className="text-[11px] text-[var(--ink-muted)] mr-0.5">标签：</span>
              {allTags.map((t) => {
                const active = sourceTags.some((st) => st.id === t.id);
                return (
                  <button
                    key={t.id}
                    onClick={() => toggleSourceTag(t)}
                    className={`text-xs px-2.5 py-0.5 rounded-full border transition-colors ${
                      active
                        ? 'bg-[var(--accent)] text-white border-transparent'
                        : 'bg-[var(--bg-canvas)] border-[var(--border-subtle)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    #{t.name}
                  </button>
                );
              })}
            </div>
          )}

          {notice && (
            <div className="text-xs px-3.5 py-2.5 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] border border-[var(--accent-border)]">
              {notice}
            </div>
          )}
          {source.sync_error && (
            <div className="text-xs px-3.5 py-2.5 rounded-xl bg-[var(--status-danger-bg)] text-[var(--status-danger-ink)] border border-[var(--status-danger-border)]">
              最近同步提示：{source.sync_error}
            </div>
          )}
        </div>
      </div>

      {/* Sticky Sub-navigation Tabs */}
      <div className="sticky top-0 z-20 bg-[var(--bg-header)] backdrop-blur-md border-b border-[var(--border-subtle)] px-4 sm:px-6 lg:px-8">
        <div className="max-w-5xl mx-auto flex gap-6 overflow-x-auto">
          {[
            { id: 'entries', label: `条目目录 (${entries.length})`, icon: BookOpen },
            { id: 'terminology', label: `术语表 (${terms.length})`, icon: Languages },
            ...(canManage ? [{ id: 'settings', label: '书源设置', icon: Settings }] : []),
          ].map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id as any)}
                className={`py-3 text-[13px] font-medium border-b-2 flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                  active
                    ? 'border-[var(--accent)] text-[var(--accent-text)]'
                    : 'border-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab Stage */}
      <div className="px-4 sm:px-6 lg:px-8 py-5 sm:py-6">
        <div className="max-w-5xl mx-auto">
          {tab === 'entries' && (
            <div className="space-y-4">
              {/* Filter Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder="搜索条目名称或路径..."
                    className="w-full pl-10 pr-4 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                  />
                </div>
                <div className="flex items-center gap-1.5 overflow-x-auto">
                  {(
                    [
                      { id: 'all', label: '全部' },
                      { id: 'fetched', label: '已拉取' },
                      { id: 'indexed', label: '待抓取' },
                      { id: 'done', label: '已读' },
                    ] as { id: EntryStatusFilter; label: string }[]
                  ).map((sf) => (
                    <button
                      key={sf.id}
                      onClick={() => setStatusFilter(sf.id)}
                      className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                        statusFilter === sf.id
                          ? 'bg-[var(--ink-primary)] text-[var(--bg-surface)]'
                          : 'bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      {sf.label}
                    </button>
                  ))}
                </div>
              </div>

              {filteredEntries.length === 0 ? (
                <div className="sl-card rounded-2xl py-14 px-6 text-center space-y-2">
                  <FileText className="w-8 h-8 text-[var(--ink-faint)] mx-auto" />
                  <div className="text-sm font-medium text-[var(--ink-primary)]">暂无匹配条目</div>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {entries.length === 0
                      ? '线上书源可点击上方「刷新目录」抓取站点条目索引。'
                      : '尝试清空搜索框或切换状态筛选。'}
                  </p>
                </div>
              ) : (
                <div className="sl-card rounded-2xl divide-y divide-[var(--border-subtle)] overflow-hidden">
                  {filteredEntries.map((ent) => (
                    <a
                      key={ent.id}
                      href={routeToUrl({ view: 'reader', entryId: ent.id })}
                      onClick={(e) => handleClientLinkClick(e, () => onOpenEntry(ent.id))}
                      className="w-full text-left px-4 sm:px-5 py-3.5 hover:bg-[var(--bg-hover)] transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4 group"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2">
                          <FileText className="w-4 h-4 text-[var(--ink-muted)] group-hover:text-[var(--accent-text)] shrink-0 transition-colors" />
                          <span className="font-medium text-[15px] text-[var(--ink-primary)] group-hover:text-[var(--accent-text)] transition-colors line-clamp-2 sm:truncate">
                            {ent.title}
                          </span>
                          {ent.read_status === 'done' && (
                            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                          )}
                          {Boolean(ent.is_bookmarked) && (
                            <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400 shrink-0" />
                          )}
                        </div>
                        <div className="text-xs text-[var(--ink-muted)] truncate pl-6">{ent.path}</div>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap pl-6 sm:pl-0 shrink-0 text-[11px]">
                        {ent.status === 'indexed' && (
                          <span className="px-2.5 py-0.5 rounded-full bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] border border-[var(--status-warn-border)] font-medium">
                            待按需抓取
                          </span>
                        )}
                        {ent.status === 'archived_offline' && (
                          <span className="px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)] font-medium">
                            下线归档
                          </span>
                        )}
                        {ent.status === 'fetched' && (() => {
                          const totalTr = ent.translatable_block_count ?? ent.block_count;
                          const doneTr = ent.translated_block_count || 0;
                          if (ent.is_translating) {
                            return (
                              <span className="px-2.5 py-0.5 rounded-full bg-[var(--status-warn-bg)] text-[var(--status-warn-ink)] border border-[var(--status-warn-border)] font-medium tabular-nums inline-flex items-center gap-1.5">
                                <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                                <span>后台翻译中 {doneTr}/{totalTr}</span>
                              </span>
                            );
                          }
                          if (totalTr > 0 && doneTr >= totalTr) {
                            return (
                              <span className="px-2.5 py-0.5 rounded-full bg-[var(--status-success-bg)] text-[var(--status-success-ink)] font-medium tabular-nums">
                                已译完 · {doneTr} 段
                              </span>
                            );
                          }
                          if (totalTr > 0 && doneTr > 0) {
                            return (
                              <span className="px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)] font-medium tabular-nums">
                                已译 {doneTr}/{totalTr} 段
                              </span>
                            );
                          }
                          return (
                            <span className="px-2.5 py-0.5 rounded-full bg-[var(--status-success-bg)] text-[var(--status-success-ink)] font-medium tabular-nums">
                              {ent.block_count} 段{totalTr > 0 ? ' · 待翻译' : ''}
                            </span>
                          );
                        })()}
                        {Boolean(ent.has_summary) && (
                          <span className="px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium">
                            摘要
                          </span>
                        )}
                      </div>
                    </a>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'terminology' && (
            <div className="max-w-3xl space-y-4">
              <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
                术语表会在翻译该书源下所有条目时自动注入提示词，确保整套书的哲学、技术或古籍术语译法高度一致。
              </p>
              {canManage && (
                <form
                  onSubmit={handleAddTerm}
                  className="sl-card p-4 rounded-2xl grid grid-cols-1 sm:grid-cols-12 gap-2.5"
                >
                  <input
                    value={srcTerm}
                    onChange={(e) => setSrcTerm(e.target.value)}
                    placeholder="原文术语（如 transcendental）"
                    className="sm:col-span-4 px-3.5 py-2 text-base sm:text-sm rounded-xl sl-input"
                  />
                  <input
                    value={tgtTerm}
                    onChange={(e) => setTgtTerm(e.target.value)}
                    placeholder="标准译法（如 先验）"
                    className="sm:col-span-4 px-3.5 py-2 text-base sm:text-sm rounded-xl sl-input"
                  />
                  <input
                    value={termNote}
                    onChange={(e) => setTermNote(e.target.value)}
                    placeholder="备注（选填）"
                    className="sm:col-span-3 px-3.5 py-2 text-base sm:text-sm rounded-xl sl-input"
                  />
                  <button
                    type="submit"
                    className="sm:col-span-1 py-2.5 sm:py-2 rounded-xl sl-btn-primary flex items-center justify-center gap-1.5 text-sm font-medium"
                  >
                    <Plus className="w-4 h-4" />
                    <span className="sm:hidden">添加术语</span>
                  </button>
                </form>
              )}
              <div className="sl-card rounded-2xl divide-y divide-[var(--border-subtle)] overflow-hidden">
                {terms.length === 0 ? (
                  <div className="p-10 text-center text-sm text-[var(--ink-muted)]">暂无术语条目</div>
                ) : (
                  terms.map((t) => (
                    <div key={t.id} className="px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 text-sm">
                      <div className="min-w-0 break-words">
                        <span className="font-semibold text-[var(--ink-primary)]">{t.source_term}</span>
                        <span className="mx-2 text-[var(--ink-faint)]">→</span>
                        <span className="text-[var(--accent-text)] font-semibold">{t.target_term}</span>
                        {t.note && <span className="ml-2 text-xs text-[var(--ink-muted)]">({t.note})</span>}
                      </div>
                      {canManage && (
                        <button
                          onClick={() => handleDeleteTerm(t.id)}
                          className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-red-500 hover:bg-red-500/10 shrink-0 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === 'settings' && canManage && (
            <form onSubmit={handleSaveSettings} className="max-w-2xl sl-card p-5 sm:p-6 rounded-2xl space-y-5 text-sm">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">书源标题</label>
                <input
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--ink-secondary)]">所属书架</label>
                  <select
                    value={editShelfId}
                    onChange={(e) => setEditShelfId(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                  >
                    {sameScopeShelves.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--ink-secondary)]">语种策略</label>
                  <select
                    value={editLang}
                    onChange={(e) => setEditLang(e.target.value as any)}
                    className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                  >
                    <option value="auto">自动检测</option>
                    <option value="en">强制英文</option>
                    <option value="classical_zh">强制文言文</option>
                    <option value="modern_zh">仅现代中文（不译）</option>
                  </select>
                </div>
              </div>

              {isOnline && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[var(--ink-secondary)]">更新方式</label>
                    <select
                      value={editSyncMode}
                      onChange={(e) => setEditSyncMode(e.target.value as any)}
                      className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                    >
                      <option value="on_demand">按需增量更新</option>
                      <option value="full">全量更新</option>
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[var(--ink-secondary)]">按需 TTL（小时）</label>
                    <input
                      type="number"
                      min={0}
                      value={editTtl}
                      onChange={(e) => setEditTtl(Number(e.target.value))}
                      className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[var(--ink-secondary)]">定时周期（小时）</label>
                    <input
                      type="number"
                      min={1}
                      value={editInterval}
                      onChange={(e) => setEditInterval(e.target.value)}
                      placeholder="留空仅手动"
                      className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--ink-secondary)]">翻译风格</label>
                  <select
                    value={editStyle}
                    onChange={(e) => setEditStyle(e.target.value as any)}
                    className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                  >
                    <option value="academic">学术哲学</option>
                    <option value="technical">技术文档</option>
                    <option value="classical">古籍白话</option>
                    <option value="custom">自定义</option>
                  </select>
                </div>
                <div className="flex flex-col justify-end gap-2.5 pb-1">
                  <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editKeepTerms}
                      onChange={(e) => setEditKeepTerms(e.target.checked)}
                      className="rounded accent-indigo-600"
                    />
                    括号保留原词术语
                  </label>
                  {isOnline && (
                    <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editPlaywright}
                        onChange={(e) => setEditPlaywright(e.target.checked)}
                        className="rounded accent-indigo-600"
                      />
                      启用 Playwright 渲染
                    </label>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">自定义附加 Prompt</label>
                <textarea
                  rows={3}
                  value={editPrompt}
                  onChange={(e) => setEditPrompt(e.target.value)}
                  className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3 pt-4 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={handleDeleteSource}
                  className="px-4 py-2.5 rounded-xl text-xs font-medium text-[var(--status-danger-ink)] bg-[var(--status-danger-bg)] border border-[var(--status-danger-border)] hover:opacity-85 flex items-center justify-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>删除此书源</span>
                </button>
                <button type="submit" className="px-6 py-2.5 rounded-xl sl-btn-primary text-sm font-medium">
                  保存修改
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
