import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  BookOpen,
  ChevronRight,
  FolderPlus,
  FolderTree,
  Globe,
  HardDrive,
  LogOut,
  MessageSquare,
  Plus,
  Search,
  Settings,
  Star,
  Tag as TagIcon,
  Trash2,
} from 'lucide-react';
import { api } from './api/client';
import { AuthPage } from './components/AuthPage';
import { BilingualReader } from './components/BilingualReader';
import { RagChatView } from './components/RagChatView';
import { SearchView } from './components/SearchView';
import { SettingsView } from './components/SettingsView';
import { SourceModal } from './components/SourceModal';
import { SourceView } from './components/SourceView';
import { TransferView } from './components/TransferView';
import type { JobItem, Shelf, Source, Tag, User } from './types';

type ActiveRoute =
  | { view: 'library'; shelfId?: string | null; scope?: 'public' | 'personal' | null }
  | { view: 'bookmarks' }
  | { view: 'source'; sourceId: string }
  | { view: 'reader'; entryId: string; blockId?: string | null }
  | { view: 'search'; query?: string }
  | { view: 'rag'; initialScope?: { scope_type: 'all' | 'shelf' | 'source' | 'entry'; scope_id?: string | null; title?: string } | null }
  | { view: 'transfer' }
  | { view: 'settings' };

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const [shelves, setShelves] = useState<Shelf[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [jobs, setJobs] = useState<JobItem[]>([]);
  const [bookmarks, setBookmarks] = useState<{ sources: any[]; entries: any[] }>({ sources: [], entries: [] });

  const [route, setRoute] = useState<ActiveRoute>({ view: 'library' });
  const [quickSearch, setQuickSearch] = useState('');
  const [showSourceModal, setShowSourceModal] = useState(false);
  const [showJobsModal, setShowJobsModal] = useState(false);
  const [toast, setToast] = useState('');

  // Create shelf inline modal
  const [shelfDialog, setShelfDialog] = useState<{ scope: 'public' | 'personal'; parentId: string | null } | null>(null);
  const [newShelfName, setNewShelfName] = useState('');

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 4500);
  };

  const refreshLibrary = async () => {
    const [shRes, srcRes, tagRes] = await Promise.all([
      api.get<{ shelves: Shelf[] }>('/api/shelves'),
      api.get<{ sources: Source[] }>('/api/sources'),
      api.get<{ tags: Tag[] }>('/api/tags'),
    ]);
    setShelves(shRes.shelves);
    setSources(srcRes.sources);
    setTags(tagRes.tags);
  };

  const refreshJobs = async () => {
    try {
      const res = await api.get<{ jobs: JobItem[] }>('/api/sources/jobs?limit=20');
      setJobs(res.jobs);
    } catch {
      // ignore
    }
  };

  const refreshBookmarks = async () => {
    const res = await api.get<{ sources: any[]; entries: any[] }>('/api/bookmarks');
    setBookmarks(res);
  };

  useEffect(() => {
    api
      .get<User>('/api/auth/me')
      .then((u) => setUser(u))
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));
  }, []);

  useEffect(() => {
    if (!user) return;
    refreshLibrary();
    refreshJobs();
    const timer = setInterval(refreshJobs, 5000);
    return () => clearInterval(timer);
  }, [user]);

  useEffect(() => {
    if (user && route.view === 'bookmarks') {
      refreshBookmarks();
    }
  }, [user, route.view]);

  const handleLogout = async () => {
    await api.post('/api/auth/logout');
    setUser(null);
    setRoute({ view: 'library' });
  };

  const handleCreateShelf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shelfDialog || !newShelfName.trim()) return;
    await api.post('/api/shelves', {
      name: newShelfName.trim(),
      scope: shelfDialog.scope,
      parent_id: shelfDialog.parentId,
    });
    setNewShelfName('');
    setShelfDialog(null);
    await refreshLibrary();
  };

  const handleDeleteShelf = async (sh: Shelf) => {
    if (!confirm(`确定删除书架「${sh.name}」吗？其下书源将移至默认书架。`)) return;
    await api.delete(`/api/shelves/${sh.id}`);
    await refreshLibrary();
    if (route.view === 'library' && route.shelfId === sh.id) {
      setRoute({ view: 'library' });
    }
  };

  const shelfChildrenMap = useMemo(() => {
    const map = new Map<string, Shelf[]>();
    for (const s of shelves) {
      const key = `${s.scope}:${s.parent_id || 'root'}`;
      const list = map.get(key) || [];
      list.push(s);
      map.set(key, list);
    }
    return map;
  }, [shelves]);

  const renderShelfTree = (scope: 'public' | 'personal', parentId: string | null = null, depth = 0) => {
    const nodes = shelfChildrenMap.get(`${scope}:${parentId || 'root'}`) || [];
    return nodes.map((sh) => {
      const isSelected = route.view === 'library' && route.shelfId === sh.id;
      const canEdit = scope === 'personal' || user?.role === 'admin';
      return (
        <div key={sh.id}>
          <div
            style={{ paddingLeft: `${10 + depth * 14}px` }}
            className={`group flex items-center justify-between pr-2 py-1.5 rounded-lg text-xs cursor-pointer transition ${
              isSelected ? 'bg-[#eef0fb] text-[#2c357a] font-medium' : 'text-[#4b463e] hover:bg-[#f3efe8]'
            }`}
            onClick={() => setRoute({ view: 'library', shelfId: sh.id, scope })}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <ChevronRight className="w-3 h-3 text-[#9a9286] shrink-0" />
              <span className="truncate">{sh.name}</span>
              <span className="text-[10px] text-[#9a9286]">{sh.source_count || 0}</span>
            </div>
            {canEdit && (
              <div className="hidden group-hover:flex items-center gap-1">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setShelfDialog({ scope, parentId: sh.id });
                  }}
                  title="新建子书架"
                  className="p-0.5 hover:text-[#2c357a]"
                >
                  <Plus className="w-3 h-3" />
                </button>
                {!sh.is_default && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteShelf(sh);
                    }}
                    title="删除书架"
                    className="p-0.5 hover:text-red-600"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}
          </div>
          {renderShelfTree(scope, sh.id, depth + 1)}
        </div>
      );
    });
  };

  const displayedSources = useMemo(() => {
    if (route.view !== 'library') return sources;
    if (route.shelfId) {
      // Collect descendant shelf IDs
      const allowed = new Set<string>([route.shelfId]);
      let added = true;
      while (added) {
        added = false;
        for (const s of shelves) {
          if (s.parent_id && allowed.has(s.parent_id) && !allowed.has(s.id)) {
            allowed.add(s.id);
            added = true;
          }
        }
      }
      return sources.filter((src) => src.shelf_id && allowed.has(src.shelf_id));
    }
    if (route.scope) {
      return sources.filter((src) => src.scope === route.scope);
    }
    return sources;
  }, [route, sources, shelves]);

  const activeJobCount = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;

  if (!authChecked) {
    return <div className="min-h-screen flex items-center justify-center text-sm text-[#6d665c]">正在初始化 SmartLibrary...</div>;
  }

  if (!user) {
    return <AuthPage onAuthed={(u) => setUser(u)} />;
  }

  return (
    <div className="h-screen flex overflow-hidden bg-[#faf8f5] text-[#1f1d1a]">
      {/* Left Navigation Sidebar */}
      <aside className="w-64 border-r border-[#e6dfd3] bg-[#fdfcfa] flex flex-col shrink-0">
        <div className="px-4 py-3.5 border-b border-[#eee8dc] flex items-center justify-between">
          <button
            onClick={() => setRoute({ view: 'library' })}
            className="flex items-center gap-2 text-left"
          >
            <div className="w-8 h-8 rounded-lg bg-[#2c357a] text-white flex items-center justify-center">
              <BookOpen className="w-4 h-4" />
            </div>
            <div>
              <div className="text-sm font-semibold leading-tight">SmartLibrary</div>
              <div className="text-[10px] text-[#7c7469]">
                {user.username} · {user.role === 'admin' ? '管理员' : '成员'}
              </div>
            </div>
          </button>
          <button
            onClick={() => setShowSourceModal(true)}
            className="p-1.5 rounded-lg bg-[#2c357a] hover:bg-[#232b64] text-white"
            title="添加线上或线下书源"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>

        {/* Quick Search */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setRoute({ view: 'search', query: quickSearch });
          }}
          className="px-3 py-2.5 border-b border-[#f0eae0]"
        >
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#8a8275] absolute left-2.5 top-2.5" />
            <input
              value={quickSearch}
              onChange={(e) => setQuickSearch(e.target.value)}
              placeholder="全文 / 语义检索..."
              className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[#f5f1e9] rounded-lg border border-transparent focus:border-[#3b4cca] focus:bg-white focus:outline-none"
            />
          </div>
        </form>

        {/* Nav Scroll Area */}
        <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-4">
          <div className="space-y-0.5 text-xs">
            {[
              { id: 'library', label: '全部书源', icon: FolderTree, action: () => setRoute({ view: 'library' }) },
              { id: 'bookmarks', label: '我的收藏', icon: Star, action: () => setRoute({ view: 'bookmarks' }) },
              { id: 'rag', label: 'AI 知识问答 (RAG)', icon: MessageSquare, action: () => setRoute({ view: 'rag' }) },
              { id: 'search', label: '混合检索', icon: Search, action: () => setRoute({ view: 'search', query: quickSearch }) },
              { id: 'transfer', label: '导入与导出', icon: Archive, action: () => setRoute({ view: 'transfer' }) },
            ].map((nav) => {
              const Icon = nav.icon;
              const active =
                (nav.id === 'library' && route.view === 'library' && !route.shelfId && !route.scope) ||
                (nav.id !== 'library' && route.view === nav.id);
              return (
                <button
                  key={nav.id}
                  onClick={nav.action}
                  className={`w-full px-2.5 py-1.5 rounded-lg flex items-center gap-2 transition ${
                    active ? 'bg-[#eef0fb] text-[#2c357a] font-medium' : 'text-[#4b463e] hover:bg-[#f3efe8]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" /> {nav.label}
                </button>
              );
            })}
          </div>

          {/* Public Library Shelves */}
          <div>
            <div className="px-2 mb-1 flex items-center justify-between text-[11px] font-semibold text-[#7c7469] uppercase tracking-wider">
              <span>公共书库</span>
              {user.role === 'admin' && (
                <button
                  onClick={() => setShelfDialog({ scope: 'public', parentId: null })}
                  title="新建公共书架"
                  className="hover:text-[#2c357a]"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div className="space-y-0.5">{renderShelfTree('public')}</div>
          </div>

          {/* Personal Space Shelves */}
          <div>
            <div className="px-2 mb-1 flex items-center justify-between text-[11px] font-semibold text-[#7c7469] uppercase tracking-wider">
              <span>个人空间</span>
              <button
                onClick={() => setShelfDialog({ scope: 'personal', parentId: null })}
                title="新建个人书架"
                className="hover:text-[#2c357a]"
              >
                <FolderPlus className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="space-y-0.5">{renderShelfTree('personal')}</div>
          </div>

          {/* Personal Tags */}
          {tags.length > 0 && (
            <div>
              <div className="px-2 mb-1 text-[11px] font-semibold text-[#7c7469] uppercase tracking-wider">我的标签</div>
              <div className="px-2 flex flex-wrap gap-1">
                {tags.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setRoute({ view: 'search', query: '' })}
                    className="text-[11px] px-2 py-0.5 rounded-full bg-[#f3efe8] hover:bg-[#e7e0d2] text-[#4b463e] flex items-center gap-1"
                  >
                    <TagIcon className="w-2.5 h-2.5" style={{ color: t.color }} /> {t.name}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer Controls */}
        <div className="p-2.5 border-t border-[#eee8dc] flex items-center justify-between gap-1 text-xs">
          <button
            onClick={() => setShowJobsModal(true)}
            className="flex-1 px-2.5 py-1.5 rounded-lg hover:bg-[#f3efe8] flex items-center gap-1.5 text-[#5c564d]"
          >
            <Activity className={`w-3.5 h-3.5 ${activeJobCount > 0 ? 'text-[#3b4cca] animate-pulse' : ''}`} />
            后台任务 {activeJobCount > 0 && <span className="px-1.5 rounded-full bg-[#2c357a] text-white text-[10px]">{activeJobCount}</span>}
          </button>
          <button
            onClick={() => setRoute({ view: 'settings' })}
            className={`p-1.5 rounded-lg ${route.view === 'settings' ? 'bg-[#eef0fb] text-[#2c357a]' : 'hover:bg-[#f3efe8] text-[#5c564d]'}`}
            title="设置"
          >
            <Settings className="w-4 h-4" />
          </button>
          <button
            onClick={handleLogout}
            className="p-1.5 rounded-lg hover:bg-red-50 text-[#5c564d] hover:text-red-600"
            title="退出登录"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </aside>

      {/* Main Content Stage */}
      <main className="flex-1 overflow-hidden relative flex flex-col">
        {toast && (
          <div className="fixed bottom-5 right-5 z-50 bg-[#1f1d1a] text-white text-xs px-4 py-2.5 rounded-xl shadow-lg">
            {toast}
          </div>
        )}

        {route.view === 'library' && (
          <div className="h-full overflow-y-auto p-6">
            <div className="max-w-6xl mx-auto space-y-5">
              <div className="flex items-center justify-between flex-wrap gap-3">
                <div>
                  <h1 className="text-xl font-semibold text-[#1f1d1a]">
                    {route.shelfId
                      ? shelves.find((s) => s.id === route.shelfId)?.name || '书架'
                      : '我的双语智能书库'}
                  </h1>
                  <p className="text-xs text-[#6d665c] mt-0.5">
                    支持线上文档站（SEP、Read the Docs、官方文档）与线下 PDF / MD / TXT / 压缩包，英/文言文自动对照白话翻译
                  </p>
                </div>
                <button
                  onClick={() => setShowSourceModal(true)}
                  className="px-4 py-2 rounded-xl bg-[#2c357a] hover:bg-[#232b64] text-white text-xs font-medium flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" /> 添加书源 / 上传文档
                </button>
              </div>

              {displayedSources.length === 0 ? (
                <div className="bg-white border border-[#e6dfd3] rounded-2xl p-12 text-center space-y-3">
                  <BookOpen className="w-10 h-10 text-[#b4aa9a] mx-auto" />
                  <div className="text-sm font-medium text-[#1f1d1a]">当前书架还没有书源</div>
                  <p className="text-xs text-[#7c7469] max-w-md mx-auto">
                    你可以添加斯坦福哲学百科全书、Read the Docs / 项目官方文档等线上站点，或直接上传本地 PDF、Markdown、TXT 及压缩包。
                  </p>
                  <button
                    onClick={() => setShowSourceModal(true)}
                    className="px-4 py-2 rounded-xl bg-[#2c357a] text-white text-xs font-medium"
                  >
                    立即添加第一个书源
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {displayedSources.map((src) => (
                    <div
                      key={src.id}
                      onClick={() => setRoute({ view: 'source', sourceId: src.id })}
                      className="bg-white border border-[#e6dfd3] hover:border-[#3b4cca] rounded-2xl p-4 cursor-pointer transition flex flex-col justify-between gap-3 shadow-2xs"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <div className="flex items-center gap-1.5">
                            {src.source_type === 'online' ? (
                              <Globe className="w-3.5 h-3.5 text-[#3b4cca]" />
                            ) : (
                              <HardDrive className="w-3.5 h-3.5 text-emerald-700" />
                            )}
                            <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#f3efe8] text-[#5c564d]">
                              {src.scope === 'public' ? '公共' : '私有'} · {src.adapter_type}
                            </span>
                          </div>
                          {Boolean(src.is_bookmarked) && <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />}
                        </div>
                        <h3 className="font-semibold text-sm text-[#1f1d1a] line-clamp-2">{src.title}</h3>
                        {src.root_url && (
                          <div className="text-[11px] text-[#8a8275] truncate mt-1">{src.root_url}</div>
                        )}
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[#7c7469] pt-2 border-t border-[#f3efe8]">
                        <span>
                          {src.entry_count || 0} 篇条目（已拉取 {src.fetched_count || 0}）
                        </span>
                        <span>{src.source_type === 'online' ? (src.sync_mode === 'full' ? '全量同步' : '按需同步') : '线下文档'}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {route.view === 'bookmarks' && (
          <div className="h-full overflow-y-auto p-6">
            <div className="max-w-4xl mx-auto space-y-6">
              <h1 className="text-xl font-semibold">我的收藏</h1>
              <section className="space-y-2">
                <h2 className="text-xs font-semibold text-[#7c7469] uppercase">收藏的书源 ({bookmarks.sources.length})</h2>
                <div className="bg-white rounded-xl border border-[#e6dfd3] divide-y divide-[#f0eae0]">
                  {bookmarks.sources.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#8a8275]">暂无收藏书源</div>
                  ) : (
                    bookmarks.sources.map((s) => (
                      <button
                        key={s.id}
                        onClick={() => setRoute({ view: 'source', sourceId: s.id })}
                        className="w-full text-left px-4 py-3 hover:bg-[#faf7f1] text-sm font-medium flex justify-between"
                      >
                        <span>{s.title}</span>
                        <span className="text-xs text-[#7c7469]">{s.scope === 'public' ? '公共书库' : '个人空间'}</span>
                      </button>
                    ))
                  )}
                </div>
              </section>

              <section className="space-y-2">
                <h2 className="text-xs font-semibold text-[#7c7469] uppercase">收藏的条目 ({bookmarks.entries.length})</h2>
                <div className="bg-white rounded-xl border border-[#e6dfd3] divide-y divide-[#f0eae0]">
                  {bookmarks.entries.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#8a8275]">暂无收藏条目</div>
                  ) : (
                    bookmarks.entries.map((e) => (
                      <button
                        key={e.id}
                        onClick={() => setRoute({ view: 'reader', entryId: e.id })}
                        className="w-full text-left px-4 py-3 hover:bg-[#faf7f1] text-sm flex justify-between"
                      >
                        <span className="font-medium">{e.title}</span>
                        <span className="text-xs text-[#7c7469]">{e.source_title}</span>
                      </button>
                    ))
                  )}
                </div>
              </section>
            </div>
          </div>
        )}

        {route.view === 'source' && (
          <SourceView
            sourceId={route.sourceId}
            shelves={shelves}
            allTags={tags}
            onOpenEntry={(entryId) => setRoute({ view: 'reader', entryId })}
            onAskSourceRag={(src) =>
              setRoute({
                view: 'rag',
                initialScope: { scope_type: 'source', scope_id: src.id, title: `书源问答：${src.title}` },
              })
            }
            onSourceDeleted={() => setRoute({ view: 'library' })}
            onJobsChanged={refreshJobs}
            onRefreshSidebar={refreshLibrary}
          />
        )}

        {route.view === 'reader' && (
          <BilingualReader
            entryId={route.entryId}
            focusBlockId={route.blockId}
            user={user}
            allTags={tags}
            onBackToSource={(sourceId) => setRoute({ view: 'source', sourceId })}
            onOpenEntry={(entryId, blockId) => setRoute({ view: 'reader', entryId, blockId })}
            onOpenSettings={() => setRoute({ view: 'settings' })}
          />
        )}

        {route.view === 'search' && (
          <SearchView
            initialQuery={route.query}
            sources={sources}
            tags={tags}
            onOpenHit={(entryId, blockId) => setRoute({ view: 'reader', entryId, blockId })}
          />
        )}

        {route.view === 'rag' && (
          <RagChatView
            shelves={shelves}
            sources={sources}
            initialScope={route.initialScope}
            onJumpToCitation={(entryId, blockId) => setRoute({ view: 'reader', entryId, blockId })}
          />
        )}

        {route.view === 'transfer' && (
          <TransferView
            user={user}
            sources={sources}
            onImported={() => {
              refreshLibrary();
              refreshJobs();
            }}
          />
        )}

        {route.view === 'settings' && (
          <SettingsView user={user} tags={tags} onTagsChanged={refreshLibrary} />
        )}
      </main>

      {/* Modals */}
      {showSourceModal && (
        <SourceModal
          user={user}
          shelves={shelves}
          onClose={() => setShowSourceModal(false)}
          onCreated={(src, extra) => {
            setShowSourceModal(false);
            refreshLibrary();
            refreshJobs();
            if (extra?.scannedPdfs && extra.scannedPdfs.length > 0) {
              flash(`已导入，注意以下 PDF 疑似无文本层扫描版（暂不支持 OCR，可切换查看原 PDF）：${extra.scannedPdfs.join(', ')}`);
            } else {
              flash(`书源「${src.title}」创建成功`);
            }
            setRoute({ view: 'source', sourceId: src.id });
          }}
        />
      )}

      {shelfDialog && (
        <div className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4">
          <form onSubmit={handleCreateShelf} className="bg-white border border-[#e6dfd3] rounded-2xl p-5 w-full max-w-sm space-y-3">
            <h3 className="text-sm font-semibold">
              新建{shelfDialog.scope === 'public' ? '公共' : '个人'}书架
            </h3>
            <input
              autoFocus
              required
              value={newShelfName}
              onChange={(e) => setNewShelfName(e.target.value)}
              placeholder="输入书架名称（如 哲学、后端技术、先秦古籍）"
              className="w-full px-3 py-2 text-sm border border-[#dfd8cb] rounded-lg"
            />
            <div className="flex justify-end gap-2 text-xs">
              <button type="button" onClick={() => setShelfDialog(null)} className="px-3 py-1.5 rounded-lg border border-[#dfd8cb]">
                取消
              </button>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-[#2c357a] text-white font-medium">
                创建
              </button>
            </div>
          </form>
        </div>
      )}

      {showJobsModal && (
        <div className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4">
          <div className="bg-white border border-[#e6dfd3] rounded-2xl w-full max-w-lg max-h-[80vh] flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#eee8dc] flex items-center justify-between">
              <h3 className="text-sm font-semibold">后台任务进度（同步 / 批量翻译 / 向量重建）</h3>
              <button onClick={() => setShowJobsModal(false)} className="text-xs text-[#6d665c] hover:underline">
                关闭
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-2.5 text-xs">
              {jobs.length === 0 ? (
                <div className="text-center py-8 text-[#8a8275]">暂无后台任务记录</div>
              ) : (
                jobs.map((j) => (
                  <div key={j.id} className="p-3 rounded-xl border border-[#eee8dc] bg-[#faf8f5] space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[#1f1d1a]">
                        {j.job_type} {j.source_title ? `· ${j.source_title}` : ''}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] ${
                          j.status === 'completed'
                            ? 'bg-emerald-50 text-emerald-700'
                            : j.status === 'failed'
                            ? 'bg-red-50 text-red-700'
                            : 'bg-indigo-50 text-indigo-700'
                        }`}
                      >
                        {j.status}
                      </span>
                    </div>
                    <div className="text-[#5c564d]">{j.message}</div>
                    {j.progress_total > 0 && (
                      <div className="w-full h-1.5 bg-[#e6dfd3] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#2c357a] transition-all"
                          style={{ width: `${Math.min(100, Math.round((j.progress_done / j.progress_total) * 100))}%` }}
                        />
                      </div>
                    )}
                    {j.error && <div className="text-red-600">{j.error}</div>}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
