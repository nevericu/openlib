import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  BookMarked,
  BookOpen,
  ChevronRight,
  Folder,
  FolderPlus,
  FolderTree,
  Globe,
  HardDrive,
  HelpCircle,
  LogOut,
  Menu,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Sparkles,
  Star,
  Sun,
  Tag as TagIcon,
  Trash2,
  X,
} from 'lucide-react';
import { api } from './api/client';
import { AuthPage } from './components/AuthPage';
import { BilingualReader } from './components/BilingualReader';
import { GuideView } from './components/GuideView';
import { OpenLibLogo } from './components/OpenLibLogo';
import { RagChatView } from './components/RagChatView';
import { SearchView } from './components/SearchView';
import { SettingsView } from './components/SettingsView';
import { SourceModal } from './components/SourceModal';
import { SourceView } from './components/SourceView';
import { TransferView } from './components/TransferView';
import { usePreferences } from './hooks/usePreferences';
import type { JobItem, SettingsState, Shelf, Source, Tag, User } from './types';
import {
  type ActiveRoute,
  type SourceTab,
  handleClientLinkClick,
  parseRouteFromLocation,
  routeToUrl,
} from './utils/router';

type LibraryFilter = 'all' | 'public' | 'personal' | 'online' | 'offline';

function formatHost(url: string | null | undefined): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    return u.host + (u.pathname !== '/' ? u.pathname.replace(/\/$/, '') : '');
  } catch {
    return url;
  }
}

export function App() {
  const { prefs, updatePrefs, cycleTheme, hydrateFromServer, setSyncEnabled } = usePreferences();

  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);

  const [shelves, setShelves] = useState<Shelf[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [jobs, setJobs] = useState<JobItem[]>([]);
  const [bookmarks, setBookmarks] = useState<{ sources: any[]; entries: any[] }>({ sources: [], entries: [] });

  const [route, setRoute] = useState<ActiveRoute>(() => {
    if (typeof window === 'undefined') return { view: 'library' };
    return parseRouteFromLocation(window.location).route;
  });
  const [quickSearch, setQuickSearch] = useState(() => {
    if (typeof window === 'undefined') return '';
    const parsed = parseRouteFromLocation(window.location).route;
    return parsed.view === 'search' ? parsed.query || '' : '';
  });
  const [readerMeta, setReaderMeta] = useState<{ entryId: string; entryTitle: string; sourceTitle: string } | null>(null);
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>('all');
  const [libraryQuery, setLibraryQuery] = useState('');

  const [showSourceModal, setShowSourceModal] = useState(false);
  const [showJobsModal, setShowJobsModal] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [importingGuide, setImportingGuide] = useState(false);
  const [toast, setToast] = useState('');

  // Create shelf inline modal
  const [shelfDialog, setShelfDialog] = useState<{ scope: 'public' | 'personal'; parentId: string | null } | null>(null);
  const [newShelfName, setNewShelfName] = useState('');

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 4500);
  };

  const navigate = useCallback((next: ActiveRoute, options?: { replace?: boolean }) => {
    setRoute(next);
    setMobileNavOpen(false);
    if (typeof window === 'undefined') return;
    const targetUrl = routeToUrl(next);
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (options?.replace) {
      if (targetUrl !== currentUrl) {
        window.history.replaceState(null, '', targetUrl);
      }
    } else if (targetUrl !== currentUrl) {
      window.history.pushState(null, '', targetUrl);
    }
  }, []);

  const handleReaderMetaLoaded = useCallback(
    (meta: { entryId: string; entryTitle: string; sourceTitle: string }) => {
      setReaderMeta(meta);
    },
    []
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const { route: initialRoute, recognized } = parseRouteFromLocation(window.location);
    if (!recognized) {
      window.history.replaceState(null, '', routeToUrl(initialRoute));
    }

    const onPopState = () => {
      const { route: nextRoute } = parseRouteFromLocation(window.location);
      setRoute(nextRoute);
      setMobileNavOpen(false);
      if (nextRoute.view === 'search') {
        setQuickSearch(nextRoute.query || '');
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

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
    if (!user) {
      setSyncEnabled(false);
      return;
    }
    setSyncEnabled(true);
    refreshLibrary();
    refreshJobs();
    api
      .get<SettingsState>('/api/settings')
      .then((s) => hydrateFromServer(s.reader_prefs))
      .catch(() => {});
    const timer = setInterval(refreshJobs, 5000);
    return () => clearInterval(timer);
  }, [user, hydrateFromServer, setSyncEnabled]);

  useEffect(() => {
    if (user && route.view === 'bookmarks') {
      refreshBookmarks();
    }
  }, [user, route.view]);

  const handleLogout = async () => {
    await api.post('/api/auth/logout');
    setUser(null);
    setMobileNavOpen(false);
    setReaderMeta(null);
    navigate({ view: 'library' }, { replace: true });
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
    flash('书架创建成功');
  };

  const handleQuickImportGuide = async () => {
    if (importingGuide) return;
    setImportingGuide(true);
    try {
      const res = await api.post<{ source: Source; entry_count: number; updated: boolean }>(
        '/api/guide/import-sample',
        { scope: 'personal' }
      );
      await refreshLibrary();
      refreshJobs();
      flash(
        res.updated
          ? `已同步更新示例书源《${res.source.title}》`
          : `已导入《${res.source.title}》示例书源（共 ${res.entry_count} 章），可直接体验搜索、批注与 AI 问答`
      );
      navigate({ view: 'source', sourceId: res.source.id });
    } catch (err: any) {
      flash(`导入示例书源失败：${err?.message || '未知错误'}`);
    } finally {
      setImportingGuide(false);
    }
  };

  const handleDeleteShelf = async (sh: Shelf) => {
    if (!confirm(`确定删除书架「${sh.name}」吗？其下书源将移至默认书架。`)) return;
    await api.delete(`/api/shelves/${sh.id}`);
    await refreshLibrary();
    if (route.view === 'library' && route.shelfId === sh.id) {
      navigate({ view: 'library' }, { replace: true });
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
      const shelfRoute: ActiveRoute = { view: 'library', shelfId: sh.id, scope };
      return (
        <div key={sh.id}>
          <div
            style={{ paddingLeft: `${10 + depth * 14}px` }}
            className={`group flex items-center justify-between pr-2 rounded-xl text-[13px] transition-colors ${
              isSelected
                ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <a
              href={routeToUrl(shelfRoute)}
              onClick={(e) => handleClientLinkClick(e, () => navigate(shelfRoute))}
              className="flex-1 flex items-center gap-2 min-w-0 py-2 lg:py-1.5"
            >
              <Folder className={`w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-[var(--accent-text)]' : 'text-[var(--ink-muted)]'}`} />
              <span className="truncate">{sh.name}</span>
              <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">{sh.source_count || 0}</span>
            </a>
            {canEdit && (
              <div className="flex lg:hidden lg:group-hover:flex items-center gap-1 shrink-0">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setShelfDialog({ scope, parentId: sh.id });
                  }}
                  title="新建子书架"
                  className="p-1 rounded-md hover:bg-[var(--bg-surface)] text-[var(--ink-muted)] hover:text-[var(--accent-text)]"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
                {!sh.is_default && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteShelf(sh);
                    }}
                    title="删除书架"
                    className="p-1 rounded-md hover:bg-[var(--bg-surface)] text-[var(--ink-muted)] hover:text-red-500"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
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
    let list = sources;
    if (route.view === 'library') {
      if (route.shelfId) {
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
        list = list.filter((src) => src.shelf_id && allowed.has(src.shelf_id));
      } else if (route.scope) {
        list = list.filter((src) => src.scope === route.scope);
      }
    }

    if (libraryFilter === 'public') list = list.filter((s) => s.scope === 'public');
    else if (libraryFilter === 'personal') list = list.filter((s) => s.scope === 'personal');
    else if (libraryFilter === 'online') list = list.filter((s) => s.source_type === 'online');
    else if (libraryFilter === 'offline') list = list.filter((s) => s.source_type === 'offline');

    const q = libraryQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          (s.root_url && s.root_url.toLowerCase().includes(q)) ||
          (s.adapter_type && s.adapter_type.toLowerCase().includes(q))
      );
    }
    return list;
  }, [route, sources, shelves, libraryFilter, libraryQuery]);

  const totalEntriesCount = useMemo(
    () => displayedSources.reduce((acc, s) => acc + (s.entry_count || 0), 0),
    [displayedSources]
  );

  const activeJobCount = jobs.filter((j) => j.status === 'running' || j.status === 'queued').length;

  const ThemeIcon = prefs.theme === 'dark' ? Moon : prefs.theme === 'sepia' ? BookMarked : Sun;
  const themeLabel = prefs.theme === 'dark' ? '深色模式' : prefs.theme === 'sepia' ? '暖纸护眼' : '简白模式';

  const currentPageTitle = useMemo(() => {
    if (route.view === 'library') {
      return route.shelfId ? shelves.find((s) => s.id === route.shelfId)?.name || '书架' : 'OpenLib';
    }
    if (route.view === 'bookmarks') return '我的收藏';
    if (route.view === 'rag') return 'AI 知识问答';
    if (route.view === 'search') return '混合检索';
    if (route.view === 'transfer') return '导入与导出';
    if (route.view === 'settings') return '设置';
    if (route.view === 'guide') return '使用指南';
    if (route.view === 'source') return sources.find((s) => s.id === route.sourceId)?.title || '书源详情';
    return 'OpenLib';
  }, [route, shelves, sources]);

  useEffect(() => {
    if (!user) {
      document.title = 'OpenLib — 智能双语书库';
      return;
    }
    if (route.view === 'reader') {
      if (readerMeta && readerMeta.entryId === route.entryId) {
        document.title = `${readerMeta.entryTitle} · ${readerMeta.sourceTitle} — OpenLib`;
      } else {
        document.title = '阅读 — OpenLib';
      }
      return;
    }
    if (route.view === 'source') {
      const title = sources.find((s) => s.id === route.sourceId)?.title;
      document.title = title ? `${title} — OpenLib` : '书源详情 — OpenLib';
      return;
    }
    if (route.view === 'library') {
      if (route.shelfId) {
        const name = shelves.find((s) => s.id === route.shelfId)?.name;
        document.title = name ? `${name} — OpenLib` : '书架 — OpenLib';
      } else {
        document.title = 'OpenLib — 智能双语书库';
      }
      return;
    }
    if (route.view === 'bookmarks') {
      document.title = '我的收藏 — OpenLib';
    } else if (route.view === 'rag') {
      document.title = 'AI 知识问答 — OpenLib';
    } else if (route.view === 'search') {
      document.title = route.query?.trim() ? `检索「${route.query.trim()}」 — OpenLib` : '混合检索 — OpenLib';
    } else if (route.view === 'transfer') {
      document.title = '导入与导出 — OpenLib';
    } else if (route.view === 'settings') {
      document.title = '设置 — OpenLib';
    } else if (route.view === 'guide') {
      document.title = '使用指南 — OpenLib';
    }
  }, [user, route, shelves, sources, readerMeta]);

  if (!authChecked) {
    return (
      <div className="min-h-dvh flex flex-col items-center justify-center gap-3.5 bg-[var(--bg-canvas)] text-[var(--ink-muted)]">
        <OpenLibLogo
          size={56}
          animated
          className="drop-shadow-[0_8px_22px_rgba(79,70,229,0.28)]"
        />
        <span className="text-sm font-medium tracking-tight">正在初始化 OpenLib...</span>
      </div>
    );
  }

  if (!user) {
    return <AuthPage onAuthed={(u) => setUser(u)} />;
  }

  const sidebarContent = (isMobileDrawer: boolean) => (
    <div className="flex flex-col h-full bg-[var(--bg-sidebar)] text-[var(--ink-primary)]">
      {/* Brand Header */}
      <div className={`border-b border-[var(--border-subtle)] shrink-0 ${isMobileDrawer ? 'safe-pt' : ''}`}>
        <div className="px-4 py-3.5 flex items-center justify-between gap-2">
        <a
          href={routeToUrl({ view: 'library' })}
          onClick={(e) => handleClientLinkClick(e, () => navigate({ view: 'library' }))}
          className="flex items-center gap-2.5 text-left min-w-0 group"
        >
          <OpenLibLogo
            size={34}
            className="drop-shadow-[0_2px_8px_rgba(79,70,229,0.24)] transition-transform duration-200 group-hover:scale-[1.04]"
          />
          <div className="min-w-0">
            <div className="text-[15px] font-bold tracking-tight leading-tight flex items-baseline truncate">
              <span className="text-[var(--ink-primary)]">Open</span>
              <span className="ol-wordmark-accent">Lib</span>
            </div>
            <div className="text-[11px] text-[var(--ink-muted)] truncate mt-0.5">
              {user.username} · {user.role === 'admin' ? '管理员' : '成员'}
            </div>
          </div>
        </a>

        <div className="flex items-center gap-1 shrink-0">
          {!isMobileDrawer && (
            <button
              onClick={() => updatePrefs({ sidebarCollapsed: true })}
              className="p-1.5 rounded-lg sl-btn-ghost"
              title="收起侧边栏"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}
          {isMobileDrawer ? (
            <button
              onClick={() => setMobileNavOpen(false)}
              className="p-1.5 rounded-lg sl-btn-ghost"
              aria-label="关闭菜单"
            >
              <X className="w-5 h-5" />
            </button>
          ) : (
            <button
              onClick={() => setShowSourceModal(true)}
              className="p-1.5 rounded-lg sl-btn-primary shadow-xs"
              title="添加线上或线下书源"
            >
              <Plus className="w-4 h-4" />
            </button>
          )}
        </div>
        </div>
      </div>

      {/* Quick Search */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          navigate({ view: 'search', query: quickSearch });
        }}
        className="px-3 py-3 border-b border-[var(--border-subtle)] shrink-0"
      >
        <div className="relative">
          <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={quickSearch}
            onChange={(e) => setQuickSearch(e.target.value)}
            placeholder="全文 / 语义检索..."
            className="w-full pl-9 pr-3 py-2 text-base sm:text-[13px] rounded-xl sl-input bg-[var(--bg-surface)]"
          />
        </div>
      </form>

      {/* Scrollable Navigation */}
      <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-5">
        <nav className="space-y-0.5">
          {(
            [
              { id: 'library', label: '全部书源', icon: FolderTree, target: { view: 'library' } as ActiveRoute },
              { id: 'bookmarks', label: '我的收藏', icon: Star, target: { view: 'bookmarks' } as ActiveRoute },
              { id: 'rag', label: 'AI 知识问答', icon: MessageSquare, target: { view: 'rag' } as ActiveRoute },
              { id: 'search', label: '混合检索', icon: Search, target: { view: 'search', query: quickSearch || undefined } as ActiveRoute },
              { id: 'transfer', label: '导入与导出', icon: Archive, target: { view: 'transfer' } as ActiveRoute },
              { id: 'guide', label: '使用指南', icon: HelpCircle, target: { view: 'guide' } as ActiveRoute },
            ]
          ).map((nav) => {
            const Icon = nav.icon;
            const active =
              (nav.id === 'library' && route.view === 'library' && !route.shelfId && !route.scope) ||
              (nav.id !== 'library' && route.view === nav.id);
            return (
              <a
                key={nav.id}
                href={routeToUrl(nav.target)}
                onClick={(e) => handleClientLinkClick(e, () => navigate(nav.target))}
                className={`w-full px-3 py-2 lg:py-2 rounded-xl flex items-center gap-2.5 text-[13.5px] transition-colors ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{nav.label}</span>
              </a>
            );
          })}
        </nav>

        {/* Public Library Shelves */}
        <div>
          <div className="px-2.5 mb-1.5 flex items-center justify-between text-[11px] font-semibold text-[var(--ink-muted)] uppercase tracking-wider">
            <span>公共书库</span>
            {user.role === 'admin' && (
              <button
                onClick={() => setShelfDialog({ scope: 'public', parentId: null })}
                title="新建公共书架"
                className="p-1 rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--accent-text)] transition-colors"
              >
                <FolderPlus className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <div className="space-y-0.5">{renderShelfTree('public')}</div>
        </div>

        {/* Personal Space Shelves */}
        <div>
          <div className="px-2.5 mb-1.5 flex items-center justify-between text-[11px] font-semibold text-[var(--ink-muted)] uppercase tracking-wider">
            <span>个人空间</span>
            <button
              onClick={() => setShelfDialog({ scope: 'personal', parentId: null })}
              title="新建个人书架"
              className="p-1 rounded-md hover:bg-[var(--bg-hover)] hover:text-[var(--accent-text)] transition-colors"
            >
              <FolderPlus className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="space-y-0.5">{renderShelfTree('personal')}</div>
        </div>

        {/* Personal Tags */}
        {tags.length > 0 && (
          <div>
            <div className="px-2.5 mb-1.5 text-[11px] font-semibold text-[var(--ink-muted)] uppercase tracking-wider">
              我的标签
            </div>
            <div className="px-2 flex flex-wrap gap-1.5">
              {tags.map((t) => {
                const tagRoute: ActiveRoute = { view: 'search', query: '', tagId: t.id };
                return (
                  <a
                    key={t.id}
                    href={routeToUrl(tagRoute)}
                    onClick={(e) => handleClientLinkClick(e, () => navigate(tagRoute))}
                    className="text-xs px-2.5 py-1 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--accent-border)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] flex items-center gap-1.5 transition-colors"
                  >
                    <TagIcon className="w-3 h-3" style={{ color: t.color }} />
                    <span>{t.name}</span>
                  </a>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Footer Controls */}
      <div className="p-2.5 border-t border-[var(--border-subtle)] flex items-center justify-between gap-1 shrink-0 safe-pb">
        <button
          onClick={() => {
            setShowJobsModal(true);
            setMobileNavOpen(false);
          }}
          className="flex-1 px-2.5 py-2 rounded-xl sl-btn-ghost flex items-center gap-2 text-xs font-medium min-w-0"
        >
          <Activity className={`w-4 h-4 shrink-0 ${activeJobCount > 0 ? 'text-[var(--accent-text)] animate-pulse' : ''}`} />
          <span className="truncate">后台任务</span>
          {activeJobCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full bg-[var(--accent)] text-white text-[10px] font-semibold leading-none">
              {activeJobCount}
            </span>
          )}
        </button>

        <button
          onClick={cycleTheme}
          className="p-2 rounded-xl sl-btn-ghost"
          title={`切换主题（当前：${themeLabel}）`}
        >
          <ThemeIcon className="w-4 h-4" />
        </button>

        <a
          href={routeToUrl({ view: 'settings' })}
          onClick={(e) => handleClientLinkClick(e, () => navigate({ view: 'settings' }))}
          className={`p-2 rounded-xl transition-colors ${
            route.view === 'settings'
              ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
              : 'sl-btn-ghost'
          }`}
          title="系统与个人设置"
        >
          <Settings className="w-4 h-4" />
        </a>

        <button
          onClick={handleLogout}
          className="p-2 rounded-xl text-[var(--ink-secondary)] hover:bg-red-500/10 hover:text-red-500 transition-colors"
          title="退出登录"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </div>
  );

  const isReaderView = route.view === 'reader';

  return (
    <div className="h-dvh flex overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink-primary)]">
      {/* Desktop Left Sidebar */}
      {!prefs.sidebarCollapsed && (
        <aside className="hidden lg:flex w-64 xl:w-[272px] border-r border-[var(--border-subtle)] flex-col shrink-0">
          {sidebarContent(false)}
        </aside>
      )}

      {/* Mobile Slide-over Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/45 backdrop-blur-[2px] animate-fade-in"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-10 w-[82vw] max-w-[300px] h-full shadow-2xl border-r border-[var(--border-subtle)] animate-slide-in-left">
            {sidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden relative">
        {/* Mobile Top App Bar (hidden inside immersive BilingualReader) */}
        {!isReaderView && (
          <header className="lg:hidden sticky top-0 z-30 bg-[var(--bg-surface)] border-b border-[var(--border-subtle)] shrink-0 safe-pt">
            <div className="px-3 py-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  onClick={() => setMobileNavOpen(true)}
                  className="w-9 h-9 rounded-xl sl-btn-ghost flex items-center justify-center shrink-0"
                  aria-label="打开导航菜单"
                >
                  <Menu className="w-5 h-5" />
                </button>
                <a
                  href={routeToUrl({ view: 'library' })}
                  onClick={(e) => handleClientLinkClick(e, () => navigate({ view: 'library' }))}
                  className="flex items-center gap-2 min-w-0"
                >
                  {route.view === 'library' && !route.shelfId && (
                    <OpenLibLogo size={26} className="drop-shadow-[0_2px_6px_rgba(79,70,229,0.22)]" />
                  )}
                  <h1 className="text-[15px] font-semibold tracking-tight truncate">
                    {route.view === 'library' && !route.shelfId ? (
                      <>
                        <span>Open</span>
                        <span className="ol-wordmark-accent">Lib</span>
                      </>
                    ) : (
                      currentPageTitle
                    )}
                  </h1>
                </a>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {activeJobCount > 0 && (
                  <button
                    onClick={() => setShowJobsModal(true)}
                    className="h-9 px-2.5 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] text-xs font-medium flex items-center gap-1"
                  >
                    <Activity className="w-3.5 h-3.5 animate-pulse" />
                    <span>{activeJobCount}</span>
                  </button>
                )}
                <button
                  onClick={cycleTheme}
                  className="w-9 h-9 rounded-xl sl-btn-ghost flex items-center justify-center"
                  title={`切换主题（当前：${themeLabel}）`}
                >
                  <ThemeIcon className="w-[18px] h-[18px]" />
                </button>
                <button
                  onClick={() => setShowSourceModal(true)}
                  className="h-9 px-3 rounded-xl sl-btn-primary text-xs font-medium flex items-center gap-1 shadow-xs"
                >
                  <Plus className="w-4 h-4" />
                  <span>添加</span>
                </button>
              </div>
            </div>
          </header>
        )}

        {/* Desktop Reopen Sidebar Floating Trigger (for non-reader views when collapsed) */}
        {prefs.sidebarCollapsed && !isReaderView && (
          <div className="hidden lg:flex items-center gap-2 px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-header)] backdrop-blur-md shrink-0">
            <button
              onClick={() => updatePrefs({ sidebarCollapsed: false })}
              className="px-2.5 py-1.5 rounded-lg sl-btn-ghost text-xs font-medium flex items-center gap-1.5"
              title="展开侧边栏"
            >
              <PanelLeftOpen className="w-4 h-4" />
              <span>展开侧边栏</span>
            </button>
            <a
              href={routeToUrl({ view: 'library' })}
              onClick={(e) => handleClientLinkClick(e, () => navigate({ view: 'library' }))}
              className="inline-flex items-center gap-1.5 px-1.5 py-1 rounded-lg sl-btn-ghost"
              title="返回 OpenLib 首页"
            >
              <OpenLibLogo size={20} />
              <span className="text-xs font-semibold tracking-tight text-[var(--ink-primary)]">OpenLib</span>
            </a>
            <span className="text-xs text-[var(--ink-faint)]">/</span>
            <span className="text-xs font-medium text-[var(--ink-secondary)] truncate">{currentPageTitle}</span>
          </div>
        )}

        {/* Toast Notification */}
        {toast && (
          <div className="fixed bottom-20 lg:bottom-6 right-4 left-4 sm:left-auto sm:right-6 z-50 flex justify-center sm:justify-end pointer-events-none">
            <div className="pointer-events-auto bg-[var(--ink-primary)] text-[var(--bg-surface)] text-xs sm:text-[13px] font-medium px-4 py-3 rounded-2xl shadow-xl max-w-md animate-slide-up">
              {toast}
            </div>
          </div>
        )}

        {/* Active Stage */}
        <main className="flex-1 overflow-hidden relative flex flex-col">
          {route.view === 'library' && (
            <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7">
              <div className="max-w-6xl mx-auto space-y-6">
                {/* Editorial Page Header */}
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h1 className="text-2xl sm:text-[26px] font-bold tracking-tight text-[var(--ink-primary)]">
                        {route.shelfId
                          ? shelves.find((s) => s.id === route.shelfId)?.name || '书架'
                          : '我的智能书库'}
                      </h1>
                      <span className="text-xs font-medium px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)] tabular-nums">
                        {displayedSources.length} 个书源 · {totalEntriesCount} 篇条目
                      </span>
                    </div>
                    <p className="text-sm text-[var(--ink-secondary)] leading-relaxed max-w-2xl">
                      收录线上学术与技术文档站及本地 PDF / Markdown / 古籍，自动构建中英与古今白话对照阅读体验。
                    </p>
                  </div>
                  <button
                    onClick={() => setShowSourceModal(true)}
                    className="hidden sm:inline-flex px-4 py-2.5 rounded-xl sl-btn-primary text-sm font-medium items-center gap-2 shadow-sm shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                    <span>添加书源 / 上传文档</span>
                  </button>
                </div>

                {/* Filter & Inline Search Strip */}
                {sources.length > 0 && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 -mx-1 px-1">
                      {(
                        [
                          { id: 'all', label: '全部' },
                          { id: 'public', label: '公共书库' },
                          { id: 'personal', label: '个人空间' },
                          { id: 'online', label: '线上同步' },
                          { id: 'offline', label: '线下文档' },
                        ] as { id: LibraryFilter; label: string }[]
                      ).map((f) => (
                        <button
                          key={f.id}
                          onClick={() => setLibraryFilter(f.id)}
                          className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                            libraryFilter === f.id
                              ? 'bg-[var(--ink-primary)] text-[var(--bg-surface)]'
                              : 'bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>

                    <div className="relative sm:w-64">
                      <Search className="w-3.5 h-3.5 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        value={libraryQuery}
                        onChange={(e) => setLibraryQuery(e.target.value)}
                        placeholder="快速筛选当前书源..."
                        className="w-full pl-8 pr-3 py-1.5 text-base sm:text-xs rounded-xl sl-input"
                      />
                    </div>
                  </div>
                )}

                {/* Source Cards Grid */}
                {displayedSources.length === 0 ? (
                  <div className="sl-card rounded-3xl p-10 sm:p-14 text-center space-y-4">
                    <div className="relative inline-flex items-center justify-center mx-auto">
                      <div
                        className="pointer-events-none absolute inset-0 scale-150 rounded-full blur-2xl opacity-25"
                        style={{ background: 'radial-gradient(circle, var(--accent) 0%, transparent 70%)' }}
                      />
                      <OpenLibLogo
                        size={64}
                        className="relative drop-shadow-[0_8px_20px_rgba(79,70,229,0.28)]"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-base font-semibold text-[var(--ink-primary)]">
                        {sources.length === 0 ? '欢迎来到 OpenLib' : '没有符合筛选条件的书源'}
                      </div>
                      <p className="text-sm text-[var(--ink-secondary)] max-w-md mx-auto leading-relaxed">
                        {sources.length === 0
                          ? '添加斯坦福哲学百科全书、Read the Docs、项目官方文档等线上站点，或直接上传本地 PDF、Markdown、TXT 与压缩包。'
                          : '试试切换上方筛选分类或清空搜索关键词。'}
                      </p>
                    </div>
                    {sources.length === 0 ? (
                      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                        <button
                          onClick={() => setShowSourceModal(true)}
                          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl sl-btn-primary text-sm font-medium shadow-sm"
                        >
                          <Plus className="w-4 h-4" />
                          <span>立即添加第一个书源</span>
                        </button>
                        <button
                          type="button"
                          disabled={importingGuide}
                          onClick={handleQuickImportGuide}
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl sl-btn-secondary text-sm font-medium disabled:opacity-50"
                        >
                          <Sparkles className="w-4 h-4 text-[var(--accent-text)]" />
                          <span>{importingGuide ? '正在导入示例手册...' : '导入《使用指南》示例书源'}</span>
                        </button>
                        <a
                          href={routeToUrl({ view: 'guide' })}
                          onClick={(e) => handleClientLinkClick(e, () => navigate({ view: 'guide' }))}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl sl-btn-ghost text-sm font-medium"
                        >
                          <HelpCircle className="w-4 h-4" />
                          <span>查看使用指南</span>
                        </a>
                      </div>
                    ) : (
                      <button
                        onClick={() => {
                          setLibraryFilter('all');
                          setLibraryQuery('');
                        }}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl sl-btn-secondary text-xs font-medium"
                      >
                        重置筛选条件
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-5">
                    {displayedSources.map((src) => {
                      const entryTotal = src.entry_count || 0;
                      const fetchedTotal = src.fetched_count || 0;
                      const pct = entryTotal > 0 ? Math.min(100, Math.round((fetchedTotal / entryTotal) * 100)) : 0;
                      const isOnline = src.source_type === 'online';

                      const sourceRoute: ActiveRoute = { view: 'source', sourceId: src.id };

                      return (
                        <a
                          key={src.id}
                          href={routeToUrl(sourceRoute)}
                          onClick={(e) => handleClientLinkClick(e, () => navigate(sourceRoute))}
                          className="sl-card-interactive rounded-2xl p-5 cursor-pointer flex flex-col justify-between gap-4 group"
                        >
                          <div className="space-y-3">
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div
                                  className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                                    isOnline
                                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                                      : 'bg-[var(--status-success-bg)] text-[var(--status-success-ink)]'
                                  }`}
                                >
                                  {isOnline ? <Globe className="w-5 h-5" /> : <HardDrive className="w-5 h-5" />}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                                    {src.scope === 'public' ? '公共' : '私有'}
                                  </span>
                                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-muted)] uppercase tracking-wide">
                                    {src.adapter_type}
                                  </span>
                                </div>
                              </div>
                              {Boolean(src.is_bookmarked) && (
                                <Star className="w-4 h-4 fill-amber-400 text-amber-400 shrink-0 mt-0.5" />
                              )}
                            </div>

                            <div>
                              <h3 className="font-semibold text-[16px] leading-snug text-[var(--ink-primary)] group-hover:text-[var(--accent-text)] transition-colors line-clamp-2">
                                {src.title}
                              </h3>
                              {src.root_url && (
                                <div className="text-xs text-[var(--ink-muted)] truncate mt-1.5">
                                  {formatHost(src.root_url)}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="space-y-2 pt-3 border-t border-[var(--border-subtle)]">
                            {entryTotal > 0 && (
                              <div className="w-full h-1.5 bg-[var(--bg-subtle)] rounded-full overflow-hidden">
                                <div
                                  className="h-full rounded-full transition-all duration-300"
                                  style={{
                                    width: `${Math.max(pct, fetchedTotal > 0 ? 4 : 0)}%`,
                                    backgroundColor: isOnline ? 'var(--accent)' : 'var(--status-success-ink)',
                                  }}
                                />
                              </div>
                            )}
                            <div className="flex items-center justify-between text-xs text-[var(--ink-muted)]">
                              <span className="tabular-nums">
                                <strong className="font-semibold text-[var(--ink-secondary)]">{entryTotal}</strong> 篇条目
                                {entryTotal > 0 && ` · 已拉取 ${fetchedTotal}`}
                              </span>
                              <span className="font-medium text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                                {isOnline ? (src.sync_mode === 'full' ? '全量同步' : '按需同步') : '线下文档'}
                              </span>
                            </div>
                          </div>
                        </a>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {route.view === 'bookmarks' && (
            <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7">
              <div className="max-w-4xl mx-auto space-y-7">
                <div>
                  <h1 className="text-2xl font-bold tracking-tight text-[var(--ink-primary)]">我的收藏</h1>
                  <p className="text-sm text-[var(--ink-secondary)] mt-1">快速回到常读的经典书源与重点条目。</p>
                </div>

                <section className="space-y-2.5">
                  <h2 className="text-xs font-semibold text-[var(--ink-muted)] uppercase tracking-wider px-1">
                    收藏的书源 ({bookmarks.sources.length})
                  </h2>
                  <div className="sl-card rounded-2xl divide-y divide-[var(--border-subtle)] overflow-hidden">
                    {bookmarks.sources.length === 0 ? (
                      <div className="p-8 text-center text-sm text-[var(--ink-muted)]">暂无收藏书源</div>
                    ) : (
                      bookmarks.sources.map((s) => {
                        const target: ActiveRoute = { view: 'source', sourceId: s.id };
                        return (
                          <a
                            key={s.id}
                            href={routeToUrl(target)}
                            onClick={(e) => handleClientLinkClick(e, () => navigate(target))}
                            className="w-full text-left px-4 sm:px-5 py-3.5 hover:bg-[var(--bg-hover)] transition-colors flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <Star className="w-4 h-4 fill-amber-400 text-amber-400 shrink-0" />
                              <span className="font-medium text-[15px] text-[var(--ink-primary)] truncate">{s.title}</span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="text-xs px-2.5 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                                {s.scope === 'public' ? '公共书库' : '个人空间'}
                              </span>
                              <ChevronRight className="w-4 h-4 text-[var(--ink-faint)]" />
                            </div>
                          </a>
                        );
                      })
                    )}
                  </div>
                </section>

                <section className="space-y-2.5">
                  <h2 className="text-xs font-semibold text-[var(--ink-muted)] uppercase tracking-wider px-1">
                    收藏的条目 ({bookmarks.entries.length})
                  </h2>
                  <div className="sl-card rounded-2xl divide-y divide-[var(--border-subtle)] overflow-hidden">
                    {bookmarks.entries.length === 0 ? (
                      <div className="p-8 text-center text-sm text-[var(--ink-muted)]">暂无收藏条目</div>
                    ) : (
                      bookmarks.entries.map((e) => {
                        const target: ActiveRoute = { view: 'reader', entryId: e.id };
                        return (
                          <a
                            key={e.id}
                            href={routeToUrl(target)}
                            onClick={(ev) => handleClientLinkClick(ev, () => navigate(target))}
                            className="w-full text-left px-4 sm:px-5 py-3.5 hover:bg-[var(--bg-hover)] transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-4"
                          >
                            <span className="font-medium text-[15px] text-[var(--ink-primary)] line-clamp-1">{e.title}</span>
                            <span className="text-xs text-[var(--ink-muted)] shrink-0 truncate">{e.source_title}</span>
                          </a>
                        );
                      })
                    )}
                  </div>
                </section>
              </div>
            </div>
          )}

          {route.view === 'source' && (
            <SourceView
              sourceId={route.sourceId}
              activeTab={route.tab || 'entries'}
              onTabChange={(nextTab: SourceTab) =>
                navigate({ view: 'source', sourceId: route.sourceId, tab: nextTab }, { replace: true })
              }
              shelves={shelves}
              allTags={tags}
              onBackToLibrary={() => navigate({ view: 'library' })}
              onOpenEntry={(entryId) => navigate({ view: 'reader', entryId })}
              onAskSourceRag={(src) =>
                navigate({
                  view: 'rag',
                  initialScope: { scope_type: 'source', scope_id: src.id, title: `书源问答：${src.title}` },
                })
              }
              onSourceDeleted={() => navigate({ view: 'library' }, { replace: true })}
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
              onBackToLibrary={() => navigate({ view: 'library' })}
              onBackToSource={(sourceId) => navigate({ view: 'source', sourceId })}
              onOpenEntry={(entryId, blockId) => navigate({ view: 'reader', entryId, blockId })}
              onOpenSettings={() => navigate({ view: 'settings' })}
              onEntryLoaded={handleReaderMetaLoaded}
              onJobsChanged={refreshJobs}
            />
          )}

          {route.view === 'search' && (
            <SearchView
              initialQuery={route.query}
              initialTagId={route.tagId}
              initialSourceId={route.sourceId}
              sources={sources}
              tags={tags}
              onParamsChange={(next) =>
                navigate(
                  { view: 'search', query: next.query, tagId: next.tagId, sourceId: next.sourceId },
                  { replace: true }
                )
              }
              onOpenHit={(entryId, blockId) => navigate({ view: 'reader', entryId, blockId })}
            />
          )}

          {route.view === 'rag' && (
            <RagChatView
              shelves={shelves}
              sources={sources}
              initialSessionId={route.sessionId}
              initialScope={route.initialScope}
              onSessionChange={(sessionId) =>
                navigate({ view: 'rag', sessionId }, { replace: true })
              }
              onJumpToCitation={(entryId, blockId) => navigate({ view: 'reader', entryId, blockId })}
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
            <SettingsView
              user={user}
              tags={tags}
              onTagsChanged={refreshLibrary}
              onOpenGuide={() => navigate({ view: 'guide', chapter: '05-settings-and-transfer' })}
            />
          )}

          {route.view === 'guide' && (
            <GuideView
              user={user}
              chapterSlug={route.chapter}
              sectionHash={route.hash}
              onSelectChapter={(chapter, hash) => navigate({ view: 'guide', chapter, hash })}
              onOpenSource={(sourceId) => navigate({ view: 'source', sourceId })}
              onOpenEntry={(entryId) => navigate({ view: 'reader', entryId })}
              onSampleImported={() => {
                refreshLibrary();
                refreshJobs();
              }}
              onFlash={flash}
            />
          )}
        </main>

        {/* Mobile Bottom Tab Navigation (hidden in immersive reader) */}
        {!isReaderView && (
          <nav className="lg:hidden bg-[var(--bg-surface)] border-t border-[var(--border-subtle)] px-2 pt-1.5 safe-pb grid grid-cols-5 gap-1 shrink-0 z-30">
            {(
              [
                { id: 'library', label: '书库', icon: BookOpen, active: route.view === 'library' || route.view === 'source', target: { view: 'library' } as ActiveRoute },
                { id: 'search', label: '检索', icon: Search, active: route.view === 'search', target: { view: 'search', query: quickSearch || undefined } as ActiveRoute },
                { id: 'rag', label: '问答', icon: MessageSquare, active: route.view === 'rag', target: { view: 'rag' } as ActiveRoute },
                { id: 'bookmarks', label: '收藏', icon: Star, active: route.view === 'bookmarks', target: { view: 'bookmarks' } as ActiveRoute },
                { id: 'settings', label: '设置', icon: Settings, active: route.view === 'settings', target: { view: 'settings' } as ActiveRoute },
              ]
            ).map((item) => {
              const Icon = item.icon;
              return (
                <a
                  key={item.id}
                  href={routeToUrl(item.target)}
                  onClick={(e) => handleClientLinkClick(e, () => navigate(item.target))}
                  className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl transition-colors ${
                    item.active ? 'text-[var(--accent-text)]' : 'text-[var(--ink-muted)]'
                  }`}
                >
                  <div
                    className={`px-3 py-1 rounded-full transition-colors ${
                      item.active ? 'bg-[var(--accent-soft)]' : ''
                    }`}
                  >
                    <Icon className="w-[18px] h-[18px]" />
                  </div>
                  <span className="text-[11px] font-medium leading-none">{item.label}</span>
                </a>
              );
            })}
          </nav>
        )}
      </div>

      {/* Add Source Modal */}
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
              flash(
                `已导入，注意以下 PDF 疑似无文本层扫描版（暂不支持 OCR，可切换查看原 PDF）：${extra.scannedPdfs.join(', ')}`
              );
            } else {
              flash(`书源「${src.title}」创建成功`);
            }
            navigate({ view: 'source', sourceId: src.id });
          }}
        />
      )}

      {/* Create Shelf Modal */}
      {shelfDialog && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center sm:p-4 animate-fade-in"
          onClick={() => setShelfDialog(null)}
        >
          <form
            onSubmit={handleCreateShelf}
            onClick={(e) => e.stopPropagation()}
            className="sl-popover rounded-t-3xl sm:rounded-2xl p-6 w-full sm:max-w-sm space-y-4 animate-slide-up safe-pb"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                新建{shelfDialog.scope === 'public' ? '公共' : '个人'}书架
              </h3>
              <button type="button" onClick={() => setShelfDialog(null)} className="p-1.5 rounded-lg sl-btn-ghost">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              autoFocus
              required
              value={newShelfName}
              onChange={(e) => setNewShelfName(e.target.value)}
              placeholder="输入书架名称（如 哲学、后端技术、先秦古籍）"
              className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShelfDialog(null)}
                className="px-4 py-2 rounded-xl sl-btn-secondary text-sm font-medium"
              >
                取消
              </button>
              <button type="submit" className="px-5 py-2 rounded-xl sl-btn-primary text-sm font-medium">
                创建
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Background Jobs Modal */}
      {showJobsModal && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center sm:p-4 animate-fade-in"
          onClick={() => setShowJobsModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="sl-popover rounded-t-3xl sm:rounded-2xl w-full sm:max-w-lg max-h-[85dvh] flex flex-col animate-slide-up overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-[var(--ink-primary)]">后台任务进度</h3>
                <p className="text-xs text-[var(--ink-muted)] mt-0.5">条目后台翻译 · 全量同步 · 批量预翻译 · 向量索引重建</p>
              </div>
              <button onClick={() => setShowJobsModal(false)} className="p-1.5 rounded-lg sl-btn-ghost">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3 safe-pb">
              {jobs.length === 0 ? (
                <div className="text-center py-12 text-sm text-[var(--ink-muted)]">暂无后台任务记录</div>
              ) : (
                jobs.map((j) => {
                  const pct =
                    j.progress_total > 0 ? Math.min(100, Math.round((j.progress_done / j.progress_total) * 100)) : 0;
                  const statusStyle =
                    j.status === 'completed'
                      ? 'bg-[var(--status-success-bg)] text-[var(--status-success-ink)] border-[var(--status-success-border)]'
                      : j.status === 'failed'
                      ? 'bg-[var(--status-danger-bg)] text-[var(--status-danger-ink)] border-[var(--status-danger-border)]'
                      : 'bg-[var(--accent-soft)] text-[var(--accent-text)] border-[var(--accent-border)]';
                  const jobTypeLabel: Record<string, string> = {
                    entry_translate: '条目后台翻译',
                    batch_translate: '书源批量预翻译',
                    full_sync: '全量同步',
                    catalog_sync: '目录更新',
                    batch_summary: '批量生成摘要',
                    rebuild_embeddings: '重建向量索引',
                  };
                  const statusLabel: Record<string, string> = {
                    queued: '排队中',
                    running: '进行中',
                    completed: '已完成',
                    failed: '失败',
                  };
                  return (
                    <div
                      key={j.id}
                      className="p-3.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-sm text-[var(--ink-primary)] truncate">
                          {jobTypeLabel[j.job_type] || j.job_type}
                          {j.source_title ? ` · ${j.source_title}` : ''}
                        </span>
                        <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium border shrink-0 ${statusStyle}`}>
                          {statusLabel[j.status] || j.status}
                        </span>
                      </div>
                      {j.message && <div className="text-[var(--ink-secondary)] leading-relaxed">{j.message}</div>}
                      {j.progress_total > 0 && (
                        <div className="space-y-1">
                          <div className="w-full h-1.5 bg-[var(--bg-subtle)] rounded-full overflow-hidden">
                            <div
                              className="h-full bg-[var(--accent)] rounded-full transition-all duration-300"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <div className="text-[11px] text-[var(--ink-muted)] tabular-nums text-right">
                            {j.progress_done} / {j.progress_total} ({pct}%)
                          </div>
                        </div>
                      )}
                      {j.error && <div className="text-[var(--status-danger-ink)] break-words">{j.error}</div>}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
