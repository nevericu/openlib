import React, { useState } from 'react';
import { Archive, CheckCircle2, Download, FileDown, FileUp, Upload } from 'lucide-react';
import { api } from '../api/client';
import type { Source, User } from '../types';

interface Props {
  user: User;
  sources: Source[];
  onImported: () => void;
}

export const TransferView: React.FC<Props> = ({ user, sources, onImported }) => {
  const [conflictMode, setConflictMode] = useState<'skip' | 'overwrite' | 'copy'>('skip');
  const [file, setFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState('');

  const [mdSourceId, setMdSourceId] = useState(sources[0]?.id || '');
  const [mdMode, setMdMode] = useState<'bilingual' | 'original' | 'translated'>('bilingual');

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setImporting(true);
    setError('');
    setResult(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('conflict_mode', conflictMode);
      const res = await api.post('/api/transfer/import/archive', fd);
      setResult(res);
      onImported();
    } catch (err: any) {
      setError(err.message || '导入失败');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--ink-primary)]">数据导入与导出</h1>
          <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
            归档包（.zip）打包结构化 SQLite 记录与配套附件，剥离可再生向量索引以保持轻量化，导入后自动后台重建向量索引。
          </p>
        </div>

        {/* Export Archive */}
        <section className="sl-card p-5 sm:p-6 rounded-2xl space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
              <Archive className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-semibold text-[15px] text-[var(--ink-primary)]">导出可还原归档包 (.zip)</h2>
              <p className="text-xs text-[var(--ink-muted)]">支持完整迁移、公共书库分发或个人空间备份</p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row flex-wrap gap-2.5">
            {user.role === 'admin' && (
              <>
                <a
                  href="/api/transfer/export/archive?export_scope=full"
                  className="px-4 py-2.5 rounded-xl sl-btn-primary text-xs font-medium inline-flex items-center justify-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  <span>导出整库完整归档（管理员）</span>
                </a>
                <a
                  href="/api/transfer/export/archive?export_scope=public"
                  className="px-4 py-2.5 rounded-xl sl-btn-secondary text-xs font-medium inline-flex items-center justify-center gap-2"
                >
                  <Download className="w-4 h-4" />
                  <span>仅导出公共书库归档</span>
                </a>
              </>
            )}
            <a
              href="/api/transfer/export/archive?export_scope=personal"
              className="px-4 py-2.5 rounded-xl sl-btn-secondary text-xs font-medium inline-flex items-center justify-center gap-2"
            >
              <Download className="w-4 h-4" />
              <span>导出我的个人空间归档</span>
            </a>
          </div>
        </section>

        {/* Import Archive */}
        <section className="sl-card p-5 sm:p-6 rounded-2xl space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
              <Upload className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-semibold text-[15px] text-[var(--ink-primary)]">导入归档包 (.zip)</h2>
              <p className="text-xs text-[var(--ink-muted)]">从备份或他人分享的归档包快速恢复书源与批注</p>
            </div>
          </div>

          <form onSubmit={handleImport} className="space-y-4 text-sm">
            <label className="flex flex-col items-center justify-center gap-2 p-6 rounded-2xl border-2 border-dashed border-[var(--border-default)] hover:border-[var(--accent)] bg-[var(--bg-canvas)] cursor-pointer transition-colors text-center">
              <FileUp className="w-6 h-6 text-[var(--accent-text)]" />
              <div className="text-sm font-medium text-[var(--ink-primary)]">
                {file ? file.name : '点击选择 .zip 归档包文件'}
              </div>
              <div className="text-xs text-[var(--ink-muted)]">
                {file ? `${(file.size / 1024 / 1024).toFixed(2)} MB · 点击可更换文件` : '仅支持 SmartLibrary 导出的 .zip 归档包'}
              </div>
              <input
                type="file"
                accept=".zip"
                className="hidden"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
              />
            </label>

            <div className="space-y-2">
              <div className="text-xs font-medium text-[var(--ink-secondary)]">遇同名 / 重复书源时的冲突策略：</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {[
                  { id: 'skip', label: '跳过已有', desc: '保留本地现有内容' },
                  { id: 'overwrite', label: '覆盖更新', desc: '使用归档数据更新' },
                  { id: 'copy', label: '保留副本', desc: '作为新书源独立导入' },
                ].map((m) => {
                  const active = conflictMode === m.id;
                  return (
                    <label
                      key={m.id}
                      className={`p-3 rounded-xl border cursor-pointer transition-all flex items-start gap-2.5 ${
                        active
                          ? 'bg-[var(--accent-soft)] border-[var(--accent-border)]'
                          : 'bg-[var(--bg-canvas)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="conflict"
                        checked={active}
                        onChange={() => setConflictMode(m.id as any)}
                        className="mt-0.5 accent-indigo-600"
                      />
                      <div>
                        <div className="text-xs font-semibold text-[var(--ink-primary)]">{m.label}</div>
                        <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">{m.desc}</div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            <button
              type="submit"
              disabled={!file || importing}
              className="w-full sm:w-auto px-6 py-2.5 rounded-xl sl-btn-primary text-sm font-medium disabled:opacity-45"
            >
              {importing ? '正在导入归档并恢复附件...' : '开始导入归档包'}
            </button>
          </form>

          {error && (
            <div className="text-xs text-[var(--status-danger-ink)] bg-[var(--status-danger-bg)] border border-[var(--status-danger-border)] p-3.5 rounded-xl">
              {error}
            </div>
          )}

          {result && (
            <div className="text-xs bg-[var(--status-success-bg)] border border-[var(--status-success-border)] text-[var(--status-success-ink)] p-4 rounded-2xl space-y-1.5">
              <div className="font-semibold flex items-center gap-1.5 text-sm">
                <CheckCircle2 className="w-4 h-4" />
                <span>导入完成</span>
              </div>
              <div>
                新建书源：{result.created_sources} · 覆盖：{result.overwritten_sources} · 副本：{result.copied_sources} · 跳过：{result.skipped_sources}
              </div>
              <div>
                导入条目：{result.imported_entries} · 批注：{result.imported_annotations} · 恢复附件：{result.restored_blobs}
              </div>
              {result.embedding_job_id && (
                <div>已自动派发后台任务重建向量索引（任务 ID：{result.embedding_job_id.slice(0, 8)}）。</div>
              )}
            </div>
          )}
        </section>

        {/* Export Bilingual Markdown */}
        <section className="sl-card p-5 sm:p-6 rounded-2xl space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
              <FileDown className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-semibold text-[15px] text-[var(--ink-primary)]">导出双语 Markdown 成果</h2>
              <p className="text-xs text-[var(--ink-muted)]">方便导入 Obsidian、Notion 或静态文档工具继续整理</p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs">
            <select
              value={mdSourceId}
              onChange={(e) => setMdSourceId(e.target.value)}
              className="sm:col-span-5 px-3.5 py-2.5 text-base sm:text-xs rounded-xl sl-input"
            >
              <option value="">选择要导出的书源...</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
            <select
              value={mdMode}
              onChange={(e) => setMdMode(e.target.value as any)}
              className="sm:col-span-4 px-3.5 py-2.5 text-base sm:text-xs rounded-xl sl-input"
            >
              <option value="bilingual">中英 / 古今双语对照</option>
              <option value="translated">仅现代汉语译文</option>
              <option value="original">仅原文</option>
            </select>
            {mdSourceId ? (
              <a
                href={`/api/transfer/export/markdown/source/${mdSourceId}?mode=${mdMode}`}
                className="sm:col-span-3 px-4 py-2.5 rounded-xl sl-btn-primary text-xs font-medium flex items-center justify-center gap-1.5"
              >
                <Download className="w-4 h-4" />
                <span>下载 .zip</span>
              </a>
            ) : (
              <button
                type="button"
                disabled
                className="sm:col-span-3 px-4 py-2.5 rounded-xl sl-btn-primary text-xs font-medium opacity-40"
              >
                请先选择书源
              </button>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
