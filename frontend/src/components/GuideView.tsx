import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  BookOpenCheck,
  CheckCircle2,
  Download,
  ExternalLink,
  List,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import type { GuideChapter, GuideResponse, GuideSampleStatus, Source, User } from '../types';
import { renderGuideMarkdown } from '../utils/render';
import { handleClientLinkClick, isModifiedMouseEvent, routeToUrl } from '../utils/router';

interface Props {
  user: User;
  chapterSlug?: string | null;
  sectionHash?: string | null;
  onSelectChapter: (slug: string, hash?: string | null) => void;
  onOpenSource: (sourceId: string) => void;
  onOpenEntry: (entryId: string) => void;
  onSampleImported: () => void;
  onFlash?: (msg: string) => void;
}

interface LightboxImage {
  src: string;
  alt: string;
}

export const GuideView: React.FC<Props> = ({
  user,
  chapterSlug,
  sectionHash,
  onSelectChapter,
  onOpenSource,
  onOpenEntry,
  onSampleImported,
  onFlash,
}) => {
  const [guide, setGuide] = useState<GuideResponse | null>(null);
  const [sampleStatus, setSampleStatus] = useState<GuideSampleStatus>({
    personal_source_id: null,
    public_source_id: null,
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [filterText, setFilterText] = useState('');

  const [importScope, setImportScope] = useState<'personal' | 'public'>('personal');
  const [importing, setImporting] = useState(false);
  const [importFeedback, setImportFeedback] = useState<{
    message: string;
    sourceId: string;
    firstEntryId?: string | null;
  } | null>(null);

  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);
  const lightboxRef = useRef<HTMLDialogElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const loadData = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [gRes, sRes] = await Promise.all([
        api.get<GuideResponse>('/api/guide'),
        api.get<GuideSampleStatus>('/api/guide/sample-status').catch(() => ({
          personal_source_id: null,
          public_source_id: null,
        })),
      ]);
      setGuide(gRes);
      setSampleStatus(sRes);
    } catch (err: any) {
      setLoadError(err?.message || '无法加载内置使用指南');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const chapters = guide?.chapters || [];

  const filteredChapters = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return chapters;
    return chapters.filter(
      (ch) =>
        ch.title.toLowerCase().includes(q) ||
        ch.summary.toLowerCase().includes(q) ||
        ch.headings.some((h) => h.text.toLowerCase().includes(q)) ||
        ch.content_md.toLowerCase().includes(q)
    );
  }, [chapters, filterText]);

  const activeChapter: GuideChapter | null = useMemo(() => {
    if (chapters.length === 0) return null;
    if (chapterSlug) {
      const found = chapters.find((c) => c.slug === chapterSlug);
      if (found) return found;
    }
    return chapters[0];
  }, [chapters, chapterSlug]);

  const activeIndex = activeChapter ? chapters.findIndex((c) => c.slug === activeChapter.slug) : -1;
  const prevChapter = activeIndex > 0 ? chapters[activeIndex - 1] : null;
  const nextChapter = activeIndex >= 0 && activeIndex + 1 < chapters.length ? chapters[activeIndex + 1] : null;

  const renderedHtml = useMemo(() => {
    if (!activeChapter) return '';
    return renderGuideMarkdown(activeChapter.content_md, activeChapter.headings);
  }, [activeChapter]);

  // Scroll to target heading or top on chapter/hash changes
  useEffect(() => {
    if (!activeChapter) return;
    const timer = window.setTimeout(() => {
      if (sectionHash) {
        const target = document.getElementById(sectionHash);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
      }
      scrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [activeChapter?.slug, sectionHash]);

  // Native <dialog> modal lifecycle + light-dismiss fallback for browsers without closedby
  useEffect(() => {
    const dialog = lightboxRef.current;
    if (!dialog) return;

    if (lightbox) {
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [lightbox]);

  useEffect(() => {
    const dialog = lightboxRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      setLightbox(null);
    };
    dialog.addEventListener('close', handleClose);

    // Progressive enhancement fallback where closedby="any" is unsupported (e.g. Safari)
    let cleanupFallback: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onDown);
      dialog.addEventListener('pointerup', onUp);
      cleanupFallback = () => {
        dialog.removeEventListener('pointerdown', onDown);
        dialog.removeEventListener('pointerup', onUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      cleanupFallback?.();
    };
  }, []);

  const existingSourceIdForScope =
    importScope === 'public' ? sampleStatus.public_source_id : sampleStatus.personal_source_id;

  const handleImportSample = async () => {
    if (importing) return;
    setImporting(true);
    setImportFeedback(null);
    try {
      const res = await api.post<{
        source: Source;
        entry_count: number;
        first_entry_id: string | null;
        updated: boolean;
      }>('/api/guide/import-sample', { scope: importScope });

      setSampleStatus((prev) => ({
        ...prev,
        [importScope === 'public' ? 'public_source_id' : 'personal_source_id']: res.source.id,
      }));
      onSampleImported();

      const scopeLabel = importScope === 'public' ? '公共书库' : '个人空间';
      const msg = res.updated
        ? `已将《${res.source.title}》同步更新到最新内容（共 ${res.entry_count} 章，已保留原有批注）`
        : `已将《${res.source.title}》导入${scopeLabel}（共 ${res.entry_count} 章），可直接体验搜索、批注与 AI 问答`;

      setImportFeedback({
        message: msg,
        sourceId: res.source.id,
        firstEntryId: res.first_entry_id,
      });
      onFlash?.(msg);
    } catch (err: any) {
      onFlash?.(`导入示例书源失败：${err?.message || '未知错误'}`);
    } finally {
      setImporting(false);
    }
  };

  const handleArticleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;

    const img = target.closest('img[data-guide-zoom]') as HTMLImageElement | null;
    if (img && img.src) {
      e.preventDefault();
      setLightbox({ src: img.src, alt: img.alt || '界面截图' });
      return;
    }

    const link = target.closest('a[data-guide-chapter]') as HTMLAnchorElement | null;
    if (link) {
      if (isModifiedMouseEvent(e)) return;
      e.preventDefault();
      const targetChapter = link.getAttribute('data-guide-chapter');
      const targetHash = link.getAttribute('data-guide-hash') || null;
      if (targetChapter) {
        onSelectChapter(targetChapter, targetHash);
      }
    }
  };

  const jumpToHeading = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  if (loading) {
    return (
      <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="max-w-5xl mx-auto space-y-5">
          <div className="h-8 w-56 rounded-xl bg-[var(--bg-subtle)] animate-pulse" />
          <div className="h-28 rounded-2xl bg-[var(--bg-subtle)] animate-pulse" />
          <div className="h-80 rounded-2xl bg-[var(--bg-subtle)] animate-pulse" />
        </div>
      </div>
    );
  }

  if (loadError || !guide || chapters.length === 0) {
    return (
      <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-10">
        <div className="max-w-xl mx-auto sl-card rounded-3xl p-8 text-center space-y-4">
          <BookOpen className="w-10 h-10 text-[var(--ink-faint)] mx-auto" />
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">暂未加载到使用指南</h2>
            <p className="text-sm text-[var(--ink-secondary)]">
              {loadError || '请确认服务端 docs/guide/ 目录存在 Markdown 指南文件。'}
            </p>
          </div>
          <button
            type="button"
            onClick={loadData}
            className="px-4 py-2 rounded-xl sl-btn-primary text-xs font-medium inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>重新加载</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex overflow-hidden bg-[var(--bg-canvas)]">
      {/* Desktop Chapter Sidebar */}
      <aside className="hidden lg:flex w-64 xl:w-[272px] border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] flex-col shrink-0">
        <div className="p-4 border-b border-[var(--border-subtle)] space-y-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
              <BookOpen className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[var(--ink-primary)] truncate">{guide.title}</div>
              <div className="text-[11px] text-[var(--ink-muted)]">共 {chapters.length} 章 · 离线可用</div>
            </div>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--ink-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="筛选指南章节或关键词..."
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl sl-input bg-[var(--bg-canvas)]"
            />
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto p-2.5 space-y-1" aria-label="使用指南章节">
          {filteredChapters.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-[var(--ink-muted)]">未匹配到相关章节</div>
          ) : (
            filteredChapters.map((ch) => {
              const isActive = activeChapter?.slug === ch.slug;
              const targetRoute = { view: 'guide' as const, chapter: ch.slug };
              return (
                <a
                  key={ch.slug}
                  href={routeToUrl(targetRoute)}
                  onClick={(e) => handleClientLinkClick(e, () => onSelectChapter(ch.slug))}
                  className={`block px-3 py-2.5 rounded-xl transition-colors ${
                    isActive
                      ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <div className="flex items-baseline gap-2">
                    <span className="text-[11px] font-mono opacity-75 shrink-0">
                      {String(ch.order).padStart(2, '0')}
                    </span>
                    <span className={`text-[13px] leading-snug ${isActive ? 'font-semibold' : 'font-medium'}`}>
                      {ch.title}
                    </span>
                  </div>
                </a>
              );
            })
          )}
        </nav>
      </aside>

      {/* Main Scrollable Content */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7 space-y-6">
          {/* Mobile Horizontal Chapter Selector */}
          <div className="lg:hidden flex items-center gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
            {chapters.map((ch) => {
              const active = activeChapter?.slug === ch.slug;
              return (
                <button
                  key={ch.slug}
                  type="button"
                  onClick={() => onSelectChapter(ch.slug)}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-[var(--accent)] text-white'
                      : 'bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--ink-secondary)]'
                  }`}
                >
                  {String(ch.order).padStart(2, '0')} · {ch.title}
                </button>
              );
            })}
          </div>

          {/* Interactive Sample Guide Source Banner (Feature 3) */}
          <section className="sl-card rounded-2xl p-4 sm:p-5 border-[var(--accent-border)] bg-gradient-to-br from-[var(--bg-surface)] to-[var(--accent-soft)]/35 space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div className="space-y-1 min-w-0">
                  <h2 className="text-sm sm:text-[15px] font-semibold text-[var(--ink-primary)]">
                    把《OpenLib 使用指南》导入为示例书源
                  </h2>
                  <p className="text-xs text-[var(--ink-secondary)] leading-relaxed">
                    一键将本手册的全部章节与截图装入书库，边读说明边直接体验混合检索、划词批注与 AI 知识问答（支持随时同步更新且保留批注）。
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {user.role === 'admin' && (
                  <div className="inline-flex items-center bg-[var(--bg-subtle)] p-0.5 rounded-xl border border-[var(--border-subtle)] text-xs">
                    <button
                      type="button"
                      onClick={() => setImportScope('personal')}
                      className={`px-2.5 py-1.5 rounded-lg font-medium transition-colors ${
                        importScope === 'personal'
                          ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                          : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      个人空间
                    </button>
                    <button
                      type="button"
                      onClick={() => setImportScope('public')}
                      className={`px-2.5 py-1.5 rounded-lg font-medium transition-colors ${
                        importScope === 'public'
                          ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                          : 'text-[var(--ink-secondary)]'
                      }`}
                    >
                      公共书库
                    </button>
                  </div>
                )}

                {existingSourceIdForScope ? (
                  <>
                    <button
                      type="button"
                      onClick={() => onOpenSource(existingSourceIdForScope)}
                      className="px-3.5 py-2 rounded-xl sl-btn-primary text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <BookOpenCheck className="w-3.5 h-3.5" />
                      <span>在书库中打开</span>
                    </button>
                    <button
                      type="button"
                      disabled={importing}
                      onClick={handleImportSample}
                      className="px-3 py-2 rounded-xl sl-btn-secondary text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${importing ? 'animate-spin' : ''}`} />
                      <span>{importing ? '同步中...' : '同步更新'}</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={importing}
                    onClick={handleImportSample}
                    className="px-4 py-2 rounded-xl sl-btn-primary text-xs font-medium inline-flex items-center gap-1.5 shadow-xs disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{importing ? '正在导入书库...' : '一键导入示例书源'}</span>
                  </button>
                )}
              </div>
            </div>

            {importFeedback && (
              <div className="px-3.5 py-2.5 rounded-xl bg-[var(--status-success-bg)] border border-[var(--status-success-border)] text-[var(--status-success-ink)] text-xs flex flex-wrap items-center justify-between gap-2 animate-fade-in">
                <div className="flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{importFeedback.message}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenSource(importFeedback.sourceId)}
                    className="underline font-semibold inline-flex items-center gap-1"
                  >
                    <span>打开书源目录</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                  {importFeedback.firstEntryId && (
                    <button
                      type="button"
                      onClick={() => onOpenEntry(importFeedback.firstEntryId!)}
                      className="underline font-semibold"
                    >
                      直达第一章阅读
                    </button>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Article + Right Sticky Outline */}
          {activeChapter && (
            <div className="flex items-start gap-8">
              <article className="flex-1 min-w-0 sl-card rounded-3xl p-5 sm:p-8 lg:p-10 space-y-6">
                <header className="space-y-2 pb-5 border-b border-[var(--border-subtle)]">
                  <div className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--accent-text)]">
                    <span className="px-2 py-0.5 rounded-full bg-[var(--accent-soft)]">
                      第 {String(activeChapter.order).padStart(2, '0')} 章
                    </span>
                    <span className="text-[var(--ink-muted)] font-normal">点击文中截图可放大查看细节</span>
                  </div>
                  <h1 className="text-2xl sm:text-[28px] font-bold tracking-tight text-[var(--ink-primary)]">
                    {activeChapter.title}
                  </h1>
                </header>

                <div
                  onClick={handleArticleClick}
                  className="prose-block guide-prose"
                  dangerouslySetInnerHTML={{ __html: renderedHtml }}
                />

                {/* Prev / Next Chapter Footer */}
                <footer className="pt-6 mt-8 border-t border-[var(--border-subtle)] grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {prevChapter ? (
                    <a
                      href={routeToUrl({ view: 'guide', chapter: prevChapter.slug })}
                      onClick={(e) => handleClientLinkClick(e, () => onSelectChapter(prevChapter.slug))}
                      className="p-4 rounded-2xl border border-[var(--border-subtle)] hover:border-[var(--accent-border)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] transition-colors flex flex-col gap-1"
                    >
                      <span className="text-[11px] text-[var(--ink-muted)] inline-flex items-center gap-1">
                        <ArrowLeft className="w-3 h-3" />
                        <span>上一章</span>
                      </span>
                      <span className="text-sm font-semibold text-[var(--ink-primary)]">
                        {String(prevChapter.order).padStart(2, '0')} · {prevChapter.title}
                      </span>
                    </a>
                  ) : (
                    <div />
                  )}

                  {nextChapter && (
                    <a
                      href={routeToUrl({ view: 'guide', chapter: nextChapter.slug })}
                      onClick={(e) => handleClientLinkClick(e, () => onSelectChapter(nextChapter.slug))}
                      className="p-4 rounded-2xl border border-[var(--border-subtle)] hover:border-[var(--accent-border)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] transition-colors flex flex-col items-end text-right gap-1"
                    >
                      <span className="text-[11px] text-[var(--ink-muted)] inline-flex items-center gap-1">
                        <span>下一章</span>
                        <ArrowRight className="w-3 h-3" />
                      </span>
                      <span className="text-sm font-semibold text-[var(--ink-primary)]">
                        {String(nextChapter.order).padStart(2, '0')} · {nextChapter.title}
                      </span>
                    </a>
                  )}
                </footer>
              </article>

              {/* Right Sticky In-Page TOC */}
              {activeChapter.headings.length > 0 && (
                <aside className="hidden xl:block w-52 shrink-0 sticky top-6 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)] px-2">
                    <List className="w-3.5 h-3.5" />
                    <span>本页目录</span>
                  </div>
                  <nav className="space-y-1 border-l border-[var(--border-subtle)]" aria-label="本页目录">
                    {activeChapter.headings.map((h) => (
                      <button
                        key={h.id}
                        type="button"
                        onClick={() => jumpToHeading(h.id)}
                        className={`block w-full text-left text-xs leading-snug py-1 pr-2 transition-colors hover:text-[var(--accent-text)] ${
                          h.level === 3
                            ? 'pl-5 text-[var(--ink-muted)]'
                            : 'pl-3 font-medium text-[var(--ink-secondary)]'
                        }`}
                      >
                        {h.text}
                      </button>
                    ))}
                  </nav>
                </aside>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Native <dialog> Screenshot Lightbox (Modern Web Guidance) */}
      <dialog
        ref={lightboxRef}
        className="guide-lightbox"
        aria-label={lightbox?.alt || '界面截图放大预览'}
        {...({ closedby: 'any' } as any)}
      >
        {lightbox && (
          <div className="relative bg-[var(--bg-surface)] rounded-2xl border border-[var(--border-default)] shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]">
            <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 bg-[var(--bg-surface)]">
              <span className="text-xs font-medium text-[var(--ink-primary)] truncate">{lightbox.alt}</span>
              <button
                type="button"
                onClick={() => lightboxRef.current?.close()}
                className="p-1.5 rounded-lg sl-btn-ghost shrink-0"
                aria-label="关闭大图预览"
                autoFocus
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 bg-[var(--bg-canvas)] overflow-auto">
              <img
                src={lightbox.src}
                alt={lightbox.alt}
                className="block max-w-full max-h-[80dvh] w-auto h-auto mx-auto rounded-lg"
              />
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
};
