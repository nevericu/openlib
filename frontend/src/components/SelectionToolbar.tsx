import React, { useEffect, useState } from 'react';
import { Check, Copy, Highlighter, MessageSquare, Sparkles, X } from 'lucide-react';

interface Props {
  quote: string;
  rect: { top: number; left: number; bottom: number; centerX: number };
  onQuickLookup: () => void;
  onAskAi: () => void;
  onAnnotate: () => void;
  onClose: () => void;
}

export const SelectionToolbar: React.FC<Props> = ({
  quote,
  rect,
  onQuickLookup,
  onAskAi,
  onAnnotate,
  onClose,
}) => {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(quote);
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
        onClose();
      }, 650);
    } catch {
      onClose();
    }
  };

  // Desktop clamped positioning above selection (or below if near top)
  const isDesktop = typeof window !== 'undefined' && window.innerWidth >= 640;
  const barW = 286;
  const barH = 44;
  const desktopStyle: React.CSSProperties | undefined = isDesktop
    ? {
        top: rect.top > barH + 20 ? rect.top - barH - 10 : Math.min(window.innerHeight - barH - 16, rect.bottom + 10),
        left: Math.min(window.innerWidth - barW - 12, Math.max(12, rect.centerX - barW / 2)),
      }
    : undefined;

  return (
    <div
      role="toolbar"
      aria-label="划词快捷工具条"
      style={desktopStyle}
      onMouseDown={(e) => {
        // Keep browser text selection visually alive while clicking toolbar buttons
        e.preventDefault();
        e.stopPropagation();
      }}
      className="fixed z-50 bottom-[74px] left-1/2 -translate-x-1/2 sm:translate-x-0 sm:bottom-auto sl-popover rounded-2xl px-1.5 py-1.5 flex items-center gap-0.5 text-xs animate-slide-up select-none"
    >
      <button
        type="button"
        onClick={onQuickLookup}
        className="px-2.5 py-1.5 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] hover:bg-[var(--accent)] hover:text-white font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap"
        title="划词速查：语境精译、专有名词与历史事件查证"
      >
        <Sparkles className="w-3.5 h-3.5 shrink-0" />
        <span>速查</span>
      </button>

      <button
        type="button"
        onClick={onAskAi}
        className="px-2.5 py-1.5 rounded-xl sl-btn-ghost text-[var(--ink-primary)] font-medium flex items-center gap-1.5 whitespace-nowrap"
        title="带选中语境在右侧问答抽屉追问"
      >
        <MessageSquare className="w-3.5 h-3.5 shrink-0 text-[var(--accent-text)]" />
        <span>提问</span>
      </button>

      <button
        type="button"
        onClick={onAnnotate}
        className="px-2.5 py-1.5 rounded-xl sl-btn-ghost text-[var(--ink-primary)] font-medium flex items-center gap-1.5 whitespace-nowrap"
        title="添加多色高亮与 Markdown 批注"
      >
        <Highlighter className="w-3.5 h-3.5 shrink-0 text-amber-500" />
        <span>批注</span>
      </button>

      <span className="w-px h-4 bg-[var(--border-subtle)] mx-0.5" />

      <button
        type="button"
        onClick={handleCopy}
        className="px-2 py-1.5 rounded-xl sl-btn-ghost text-[var(--ink-secondary)] flex items-center gap-1 whitespace-nowrap"
        title="复制选中文本"
      >
        {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
        <span>{copied ? '已复制' : '复制'}</span>
      </button>

      <button
        type="button"
        onClick={onClose}
        className="p-1.5 rounded-xl sl-btn-ghost text-[var(--ink-muted)]"
        aria-label="关闭划词工具条"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
