import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, Edit3, Trash2, X } from 'lucide-react';
import type { Annotation } from '../types';
import { renderMarkdownRich } from '../utils/render';
import { isModifiedMouseEvent } from '../utils/router';

interface Props {
  annotations: Annotation[];
  focusEditId?: string | null;
  onClearFocusEdit: () => void;
  onJumpToBlock: (blockId: string) => void;
  onOpenEntry: (entryId: string, blockId?: string | null) => void;
  onUpdateAnnotation: (
    annotationId: string,
    patch: { color: Annotation['color']; note_md: string }
  ) => Promise<void>;
  onDeleteAnnotation: (annotationId: string) => Promise<void>;
}

const COLORS: Annotation['color'][] = ['yellow', 'green', 'blue', 'pink'];

export const ReaderAnnotationsDrawer: React.FC<Props> = ({
  annotations,
  focusEditId,
  onClearFocusEdit,
  onJumpToBlock,
  onOpenEntry,
  onUpdateAnnotation,
  onDeleteAnnotation,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editNote, setEditNote] = useState('');
  const [editColor, setEditColor] = useState<Annotation['color']>('yellow');
  const [saving, setSaving] = useState(false);

  const orphanedAnns = annotations.filter((a) => Boolean(a.is_orphaned));
  const activeAnns = annotations.filter((a) => !a.is_orphaned);

  const beginEdit = (ann: Annotation) => {
    setEditingId(ann.id);
    setEditNote(ann.note_md || '');
    setEditColor(ann.color || 'yellow');
  };

  useEffect(() => {
    if (!focusEditId) return;
    const found = annotations.find((a) => a.id === focusEditId);
    if (found) {
      beginEdit(found);
      setTimeout(() => {
        document.getElementById(`ann-card-${found.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);
    }
    onClearFocusEdit();
  }, [focusEditId, annotations]);

  const handleSave = async (annId: string) => {
    if (saving) return;
    setSaving(true);
    try {
      await onUpdateAnnotation(annId, { color: editColor, note_md: editNote.trim() });
      setEditingId(null);
    } finally {
      setSaving(false);
    }
  };

  const handleNoteClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    const internal = target.closest('a[data-internal-entry]') as HTMLElement | null;
    if (internal) {
      if (isModifiedMouseEvent(e)) {
        e.stopPropagation();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const eid = internal.getAttribute('data-internal-entry');
      if (eid) onOpenEntry(eid);
      return;
    }
    if (target.closest('a[href]')) {
      e.stopPropagation();
    }
  };

  const renderCard = (ann: Annotation, isOrphaned: boolean) => {
    const isEditing = editingId === ann.id;
    return (
      <div
        key={ann.id}
        id={`ann-card-${ann.id}`}
        className={`p-3.5 rounded-2xl border space-y-2 transition-colors ${
          isOrphaned
            ? 'bg-[var(--status-warn-bg)] border-[var(--status-warn-border)]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--accent-border)] cursor-pointer'
        }`}
        onClick={() => {
          if (!isOrphaned && !isEditing && ann.block_id) {
            onJumpToBlock(ann.block_id);
          }
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--ink-secondary)]">
            <span className={`w-2.5 h-2.5 rounded-full swatch-${ann.color}`} />
            <span>
              {isOrphaned
                ? `原摘录（${ann.side === 'original' ? '原文侧' : '译文侧'}）`
                : ann.side === 'original'
                ? '原文侧'
                : '译文侧'}
            </span>
          </span>

          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
            {!isEditing && (
              <button
                type="button"
                onClick={() => beginEdit(ann)}
                className="p-1 rounded text-[var(--ink-muted)] hover:text-[var(--accent-text)]"
                title="编辑批注与高亮色"
              >
                <Edit3 className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => onDeleteAnnotation(ann.id)}
              className="p-1 rounded text-[var(--ink-muted)] hover:text-red-500"
              title="删除批注"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <blockquote
          className={`border-l-2 pl-2.5 text-[var(--ink-secondary)] line-clamp-3 leading-relaxed ${
            isOrphaned ? 'border-amber-400' : 'border-[var(--border-strong)]'
          }`}
        >
          {ann.quote_text}
        </blockquote>

        {isEditing ? (
          <div className="space-y-2.5 pt-1" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2">
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setEditColor(c)}
                  className={`w-5 h-5 rounded-full swatch-${c} border-2 transition-transform ${
                    editColor === c ? 'border-[var(--ink-primary)] scale-110' : 'border-transparent'
                  }`}
                  aria-label={`高亮色 ${c}`}
                />
              ))}
            </div>
            <textarea
              rows={5}
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              placeholder="支持 Markdown 与链接..."
              className="w-full p-2.5 text-base sm:text-xs rounded-xl sl-input resize-y"
              autoFocus
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setEditingId(null)}
                className="px-2.5 py-1 rounded-lg sl-btn-secondary text-[11px] inline-flex items-center gap-1"
              >
                <X className="w-3 h-3" />
                <span>取消</span>
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSave(ann.id)}
                className="px-3 py-1 rounded-lg sl-btn-primary text-[11px] font-medium inline-flex items-center gap-1 disabled:opacity-50"
              >
                <Check className="w-3 h-3" />
                <span>{saving ? '保存中...' : '保存'}</span>
              </button>
            </div>
          </div>
        ) : ann.note_md ? (
          <div
            onClick={handleNoteClick}
            className="prose-block text-[12.5px] text-[var(--ink-primary)] pt-1 leading-[1.7] border-t border-[var(--border-subtle)]/70"
            dangerouslySetInnerHTML={{ __html: renderMarkdownRich(ann.note_md) }}
          />
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
      <p className="text-[var(--ink-muted)] leading-relaxed">
        在正文或代码块划选文字，可直接「批注」，或将「速查 / 提问」结果一键存为 Markdown 批注。
      </p>

      {orphanedAnns.length > 0 && (
        <div className="space-y-2.5">
          <div className="font-semibold text-[var(--status-warn-ink)] flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5" /> 原文已变更 · 悬空批注 ({orphanedAnns.length})
          </div>
          {orphanedAnns.map((ann) => renderCard(ann, true))}
        </div>
      )}

      {activeAnns.length === 0 && orphanedAnns.length === 0 ? (
        <div className="text-center py-12 text-[var(--ink-muted)]">暂无批注记录</div>
      ) : (
        <div className="space-y-3">{activeAnns.map((ann) => renderCard(ann, false))}</div>
      )}
    </div>
  );
};
