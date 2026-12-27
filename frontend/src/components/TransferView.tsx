import React, { useState } from 'react';
import { Archive, Download, FileDown, Upload } from 'lucide-react';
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
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div>
          <h1 className="text-xl font-semibold text-[#1f1d1a]">数据导入与导出</h1>
          <p className="text-xs text-[#6d665c] mt-1">
            归档包（.zip）打包结构化 SQLite 记录与配套 blobs 附件，剥离可再生向量索引以大幅瘦身，导入后自动触发后台向量索引重建。
          </p>
        </div>

        {/* Export Archive */}
        <section className="bg-white p-6 rounded-2xl border border-[#e6dfd3] space-y-4">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Archive className="w-4 h-4 text-[#2c357a]" /> 导出可还原归档包（Archive Bundle .zip）
          </div>
          <div className="flex flex-wrap gap-2.5">
            {user.role === 'admin' && (
              <>
                <a
                  href="/api/transfer/export/archive?export_scope=full"
                  className="px-4 py-2 rounded-xl bg-[#2c357a] hover:bg-[#232b64] text-white text-xs font-medium flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> 导出整库完整归档（管理员）
                </a>
                <a
                  href="/api/transfer/export/archive?export_scope=public"
                  className="px-4 py-2 rounded-xl border border-[#dfd8cb] hover:bg-[#f3efe8] text-xs font-medium flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> 仅导出公共书库归档
                </a>
              </>
            )}
            <a
              href="/api/transfer/export/archive?export_scope=personal"
              className="px-4 py-2 rounded-xl border border-[#dfd8cb] hover:bg-[#f3efe8] text-xs font-medium flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" /> 导出我的个人空间归档（含私有书源/批注/收藏）
            </a>
          </div>
        </section>

        {/* Import Archive */}
        <section className="bg-white p-6 rounded-2xl border border-[#e6dfd3] space-y-4">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Upload className="w-4 h-4 text-[#2c357a]" /> 导入归档包（.zip）
          </div>
          <form onSubmit={handleImport} className="space-y-4 text-sm">
            <input
              type="file"
              accept=".zip"
              onChange={(e) => setFile(e.target.files?.[0] || null)}
              className="w-full p-3 border border-dashed border-[#c9bfa9] rounded-xl bg-[#faf8f5] text-xs"
            />
            <div className="flex items-center gap-4 text-xs">
              <span className="font-medium text-[#5c564d]">遇同名/重复书源时的冲突策略：</span>
              {[
                { id: 'skip', label: '跳过已有' },
                { id: 'overwrite', label: '覆盖更新' },
                { id: 'copy', label: '保留为导入副本' },
              ].map((m) => (
                <label key={m.id} className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="radio"
                    name="conflict"
                    checked={conflictMode === m.id}
                    onChange={() => setConflictMode(m.id as any)}
                  />
                  {m.label}
                </label>
              ))}
            </div>
            <button
              type="submit"
              disabled={!file || importing}
              className="px-5 py-2 rounded-xl bg-[#2c357a] hover:bg-[#232b64] text-white text-xs font-medium disabled:opacity-50"
            >
              {importing ? '正在导入归档并恢复附件...' : '开始导入归档包'}
            </button>
          </form>
          {error && <div className="text-xs text-red-600 bg-red-50 p-3 rounded-lg">{error}</div>}
          {result && (
            <div className="text-xs bg-emerald-50 border border-emerald-200 text-emerald-900 p-3.5 rounded-xl space-y-1">
              <div className="font-semibold">导入完成！</div>
              <div>
                新建书源：{result.created_sources} · 覆盖书源：{result.overwritten_sources} · 副本书源：{result.copied_sources} · 跳过：{result.skipped_sources}
              </div>
              <div>
                导入条目：{result.imported_entries} · 导入批注：{result.imported_annotations} · 恢复附件：{result.restored_blobs}
              </div>
              {result.embedding_job_id && <div>已自动派发后台任务重建向量索引（任务 ID：{result.embedding_job_id.slice(0, 8)}）。</div>}
            </div>
          )}
        </section>

        {/* Export Bilingual Markdown */}
        <section className="bg-white p-6 rounded-2xl border border-[#e6dfd3] space-y-4">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <FileDown className="w-4 h-4 text-[#2c357a]" /> 导出双语 Markdown 成果
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <select
              value={mdSourceId}
              onChange={(e) => setMdSourceId(e.target.value)}
              className="px-3 py-2 border border-[#dfd8cb] rounded-lg bg-white min-w-[240px]"
            >
              <option value="">选择要导出的书源...</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>{s.title}</option>
              ))}
            </select>
            <select
              value={mdMode}
              onChange={(e) => setMdMode(e.target.value as any)}
              className="px-3 py-2 border border-[#dfd8cb] rounded-lg bg-white"
            >
              <option value="bilingual">中英 / 古今双语对照</option>
              <option value="translated">仅现代汉语译文</option>
              <option value="original">仅原文</option>
            </select>
            {mdSourceId && (
              <a
                href={`/api/transfer/export/markdown/source/${mdSourceId}?mode=${mdMode}`}
                className="px-4 py-2 rounded-lg bg-[#2c357a] text-white font-medium flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> 下载 Markdown 包 (.zip)
              </a>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
