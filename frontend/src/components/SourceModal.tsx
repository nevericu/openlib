import React, { useState } from 'react';
import { FileUp, Globe, Upload, X } from 'lucide-react';
import { api } from '../api/client';
import type { Shelf, Source, User } from '../types';

interface Props {
  user: User;
  shelves: Shelf[];
  defaultTab?: 'online' | 'offline';
  onClose: () => void;
  onCreated: (source: Source, extra?: { scannedPdfs?: string[] }) => void;
}

export const SourceModal: React.FC<Props> = ({ user, shelves, defaultTab = 'online', onClose, onCreated }) => {
  const [tab, setTab] = useState<'online' | 'offline'>(defaultTab);
  const [scope, setScope] = useState<'public' | 'personal'>(user.role === 'admin' ? 'public' : 'personal');
  const [shelfId, setShelfId] = useState<string>('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [languageMode, setLanguageMode] = useState<'auto' | 'en' | 'classical_zh' | 'modern_zh'>('auto');
  const [translationStyle, setTranslationStyle] = useState<'academic' | 'technical' | 'classical' | 'custom'>('academic');
  const [keepOriginalTerms, setKeepOriginalTerms] = useState(true);
  const [customPrompt, setCustomPrompt] = useState('');

  // Online fields
  const [rootUrl, setRootUrl] = useState('');
  const [adapterType, setAdapterType] = useState('auto');
  const [syncMode, setSyncMode] = useState<'on_demand' | 'full'>('on_demand');
  const [ttlHours, setTtlHours] = useState(168);
  const [syncIntervalHours, setSyncIntervalHours] = useState<string>('');
  const [usePlaywright, setUsePlaywright] = useState(false);

  // Offline fields
  const [file, setFile] = useState<File | null>(null);
  const [pdfSplitMode, setPdfSplitMode] = useState<'auto_toc' | 'fixed_pages' | 'single'>('auto_toc');
  const [pdfChunkPages, setPdfChunkPages] = useState(20);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const visibleShelves = shelves.filter((s) => s.scope === scope);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (tab === 'online') {
        const res = await api.post<{ source: Source }>('/api/sources/online', {
          title,
          description,
          scope,
          shelf_id: shelfId || null,
          root_url: rootUrl,
          adapter_type: adapterType,
          use_playwright: usePlaywright,
          sync_mode: syncMode,
          sync_interval_hours: syncIntervalHours ? Number(syncIntervalHours) : null,
          ttl_hours: Number(ttlHours),
          language_mode: languageMode,
          translation_style: translationStyle,
          custom_prompt: customPrompt,
          keep_original_terms: keepOriginalTerms,
          run_initial_sync: true,
        });
        onCreated(res.source);
      } else {
        if (!file) {
          setError('请选择要上传的 PDF、MD、TXT 或压缩包文件');
          setSubmitting(false);
          return;
        }
        const fd = new FormData();
        fd.append('file', file);
        fd.append('scope', scope);
        if (shelfId) fd.append('shelf_id', shelfId);
        if (title.trim()) fd.append('title', title.trim());
        fd.append('description', description);
        fd.append('language_mode', languageMode);
        fd.append('translation_style', translationStyle);
        fd.append('custom_prompt', customPrompt);
        fd.append('keep_original_terms', String(keepOriginalTerms));
        fd.append('pdf_split_mode', pdfSplitMode);
        fd.append('pdf_chunk_pages', String(pdfChunkPages));
        const res = await api.post<{ source: Source; scanned_pdfs?: string[] }>('/api/sources/offline/upload', fd);
        onCreated(res.source, { scannedPdfs: res.scanned_pdfs });
      }
    } catch (err: any) {
      setError(err.message || '创建书源失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center sm:p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="sl-popover rounded-t-3xl sm:rounded-2xl w-full sm:max-w-2xl max-h-[92dvh] flex flex-col overflow-hidden animate-slide-up"
      >
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-[var(--border-subtle)] shrink-0">
          <div>
            <h2 className="text-base font-semibold text-[var(--ink-primary)]">添加新书源</h2>
            <p className="text-xs text-[var(--ink-muted)] mt-0.5">支持线上文档站点同步或本地文档解析入库</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-xl sl-btn-ghost">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 sm:px-6 pt-4 shrink-0">
          <div className="grid grid-cols-2 gap-1.5 bg-[var(--bg-subtle)] p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setTab('online')}
              className={`py-2 text-xs sm:text-sm font-medium rounded-lg flex items-center justify-center gap-2 transition-all ${
                tab === 'online'
                  ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                  : 'text-[var(--ink-secondary)]'
              }`}
            >
              <Globe className="w-4 h-4" />
              <span>线上文档站点</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('offline')}
              className={`py-2 text-xs sm:text-sm font-medium rounded-lg flex items-center justify-center gap-2 transition-all ${
                tab === 'offline'
                  ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                  : 'text-[var(--ink-secondary)]'
              }`}
            >
              <Upload className="w-4 h-4" />
              <span>线下文档 / 压缩包</span>
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto px-5 sm:px-6 py-4 space-y-4 text-sm safe-pb">
          {tab === 'online' ? (
            <>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">站点 URL *</label>
                <input
                  type="url"
                  required
                  value={rootUrl}
                  onChange={(e) => setRootUrl(e.target.value)}
                  placeholder="例如 https://plato.stanford.edu/ 或 https://docs.python.org/3/"
                  className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                />
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {[
                    { label: '斯坦福哲学百科 (SEP)', url: 'https://plato.stanford.edu/', adapter: 'sep', style: 'academic' as const },
                    { label: 'FastAPI 官方文档', url: 'https://fastapi.tiangolo.com/', adapter: 'mkdocs', style: 'technical' as const },
                    { label: 'Read the Docs 示例', url: 'https://docs.readthedocs.io/en/stable/', adapter: 'readthedocs', style: 'technical' as const },
                  ].map((preset) => (
                    <button
                      key={preset.url}
                      type="button"
                      onClick={() => {
                        setRootUrl(preset.url);
                        setAdapterType(preset.adapter);
                        setTranslationStyle(preset.style);
                        if (!title) setTitle(preset.label);
                      }}
                      className="text-[11px] px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--ink-secondary)] transition-colors"
                    >
                      填入：{preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--ink-secondary)]">站点适配器</label>
                  <select
                    value={adapterType}
                    onChange={(e) => setAdapterType(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                  >
                    <option value="auto">自动识别（推荐）</option>
                    <option value="sep">斯坦福哲学百科全书 (SEP)</option>
                    <option value="readthedocs">Read the Docs / Sphinx</option>
                    <option value="mkdocs">MkDocs / Material</option>
                    <option value="docusaurus">Docusaurus / VitePress</option>
                    <option value="generic">通用网页 (Readability)</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--ink-secondary)]">更新策略</label>
                  <select
                    value={syncMode}
                    onChange={(e) => setSyncMode(e.target.value as 'on_demand' | 'full')}
                    className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                  >
                    <option value="on_demand">增量 / 按需更新（访问时动态拉取）</option>
                    <option value="full">全量更新（后台批量抓取全部页面）</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--ink-secondary)]">按需保鲜期 TTL（小时）</label>
                  <input
                    type="number"
                    min={0}
                    max={8760}
                    value={ttlHours}
                    onChange={(e) => setTtlHours(Number(e.target.value))}
                    className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--ink-secondary)]">定时同步周期（小时）</label>
                  <input
                    type="number"
                    min={1}
                    max={8760}
                    value={syncIntervalHours}
                    onChange={(e) => setSyncIntervalHours(e.target.value)}
                    placeholder="留空=仅手动"
                    className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={usePlaywright}
                      onChange={(e) => setUsePlaywright(e.target.checked)}
                      className="rounded accent-indigo-600"
                    />
                    强制 Playwright 渲染
                  </label>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">
                  上传文件（PDF / MD / TXT / .zip / .tar.gz）*
                </label>
                <label className="flex flex-col items-center justify-center gap-2 p-6 rounded-2xl border-2 border-dashed border-[var(--border-default)] hover:border-[var(--accent)] bg-[var(--bg-canvas)] cursor-pointer transition-colors text-center">
                  <div className="w-10 h-10 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center">
                    <FileUp className="w-5 h-5" />
                  </div>
                  <div className="text-sm font-medium text-[var(--ink-primary)]">
                    {file ? file.name : '点击选择本地文件'}
                  </div>
                  <div className="text-xs text-[var(--ink-muted)]">
                    {file
                      ? `${(file.size / 1024 / 1024).toFixed(2)} MB · 点击可重新选择`
                      : '支持单个文档或包含多篇文档的压缩包'}
                  </div>
                  <input
                    type="file"
                    className="hidden"
                    accept=".pdf,.md,.markdown,.txt,.zip,.tar.gz,.tgz"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null;
                      setFile(f);
                      if (f && !title) setTitle(f.name.replace(/\.(pdf|md|markdown|txt|zip|tar\.gz|tgz)$/i, ''));
                    }}
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--ink-secondary)]">PDF 章节拆分策略</label>
                  <select
                    value={pdfSplitMode}
                    onChange={(e) => setPdfSplitMode(e.target.value as any)}
                    className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                  >
                    <option value="auto_toc">优先按 PDF 内置目录大纲拆分（推荐）</option>
                    <option value="fixed_pages">按固定页数分段拆分</option>
                    <option value="single">整本作为单个条目入库</option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[var(--ink-secondary)]">无目录时每段页数</label>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={pdfChunkPages}
                    onChange={(e) => setPdfChunkPages(Number(e.target.value))}
                    className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                  />
                </div>
              </div>
            </>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-3 border-t border-[var(--border-subtle)]">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">书源名称（留空自动提取）</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="书源标题"
                className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">归属空间</label>
                <select
                  value={scope}
                  onChange={(e) => {
                    setScope(e.target.value as 'public' | 'personal');
                    setShelfId('');
                  }}
                  className="w-full px-3 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                >
                  {user.role === 'admin' && <option value="public">公共书库</option>}
                  <option value="personal">个人空间</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--ink-secondary)]">书架</label>
                <select
                  value={shelfId}
                  onChange={(e) => setShelfId(e.target.value)}
                  className="w-full px-3 py-2.5 text-base sm:text-sm rounded-xl sl-input"
                >
                  <option value="">默认书架</option>
                  {visibleShelves.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">原文语种策略</label>
              <select
                value={languageMode}
                onChange={(e) => setLanguageMode(e.target.value as any)}
                className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
              >
                <option value="auto">自动检测（英文 / 文言 / 现代白话）</option>
                <option value="en">强制英文 → 白话文</option>
                <option value="classical_zh">强制文言文 → 现代汉语白话</option>
                <option value="modern_zh">现代汉语（无需翻译）</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">翻译风格预设</label>
              <select
                value={translationStyle}
                onChange={(e) => setTranslationStyle(e.target.value as any)}
                className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
              >
                <option value="academic">学术哲学（严谨流畅）</option>
                <option value="technical">技术文档（准确保留标识符）</option>
                <option value="classical">古籍文言转现代白话</option>
                <option value="custom">自定义 Prompt</option>
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)] cursor-pointer">
            <input
              type="checkbox"
              checked={keepOriginalTerms}
              onChange={(e) => setKeepOriginalTerms(e.target.checked)}
              className="rounded accent-indigo-600"
            />
            关键术语首次出现时用括号保留英文 / 古文原词
          </label>

          {translationStyle === 'custom' && (
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[var(--ink-secondary)]">自定义翻译风格 Prompt</label>
              <textarea
                rows={2}
                value={customPrompt}
                onChange={(e) => setCustomPrompt(e.target.value)}
                placeholder="输入附加翻译指令..."
                className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
              />
            </div>
          )}

          {error && (
            <div className="text-xs text-[var(--status-danger-ink)] bg-[var(--status-danger-bg)] border border-[var(--status-danger-border)] rounded-xl px-3.5 py-2.5">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2.5 pt-3 border-t border-[var(--border-subtle)]">
            <button type="button" onClick={onClose} className="px-4 py-2.5 rounded-xl sl-btn-secondary text-sm font-medium">
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 rounded-xl sl-btn-primary text-sm font-medium disabled:opacity-50"
            >
              {submitting ? '正在导入与索引...' : tab === 'online' ? '创建并索引目录' : '上传并解析入库'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
