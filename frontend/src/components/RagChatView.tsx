import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, ExternalLink, Globe, History, MessageSquare, Plus, Send, Trash2, X } from 'lucide-react';
import { api, consumeSSE } from '../api/client';
import type { Citation, RagMessage, RagSession, Shelf, Source } from '../types';
import { renderMarkdownRich } from '../utils/render';
import { handleClientLinkClick, routeToUrl } from '../utils/router';
import { OpenLibLogo } from './OpenLibLogo';

interface Props {
  shelves: Shelf[];
  sources: Source[];
  initialSessionId?: string | null;
  initialScope?: { scope_type: 'all' | 'shelf' | 'source' | 'entry'; scope_id?: string | null; title?: string } | null;
  onSessionChange?: (sessionId: string | null) => void;
  onJumpToCitation: (entryId: string, blockId: string) => void;
}

const STARTER_PROMPTS = [
  '梳理书库中关于核心概念的主要论证脉络',
  '对比不同条目中对同一主题的观点差异',
  '用通俗白话总结关键段落的核心思想',
];

export const RagChatView: React.FC<Props> = ({
  shelves,
  sources,
  initialSessionId,
  initialScope,
  onSessionChange,
  onJumpToCitation,
}) => {
  const [sessions, setSessions] = useState<RagSession[]>([]);
  const [activeId, setActiveId] = useState<string | null>(initialSessionId || null);
  const [messages, setMessages] = useState<RagMessage[]>([]);
  const [question, setQuestion] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [sessionsDrawerOpen, setSessionsDrawerOpen] = useState(false);

  const [newScopeType, setNewScopeType] = useState<'all' | 'shelf' | 'source'>('all');
  const [newScopeId, setNewScopeId] = useState<string>('');
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;
  const handledScopeRef = useRef<string | null>(null);
  const sessionsLoadedRef = useRef(false);
  const lastSyncedSessionRef = useRef<string | null>(null);

  const selectSession = async (sid: string, syncUrl = true) => {
    setActiveId(sid);
    lastSyncedSessionRef.current = sid;
    setSessionsDrawerOpen(false);
    if (syncUrl) {
      onSessionChange?.(sid);
    }
    const res = await api.get<{ session: RagSession; messages: RagMessage[] }>(`/api/rag/sessions/${sid}`);
    setMessages(res.messages);
  };

  const loadSessions = async (preferredId?: string | null) => {
    const res = await api.get<{ sessions: RagSession[] }>('/api/rag/sessions');
    sessionsLoadedRef.current = true;
    setSessions(res.sessions);
    const targetId = preferredId ?? activeIdRef.current;
    if (targetId && res.sessions.some((s) => s.id === targetId)) {
      await selectSession(targetId, false);
    } else if (res.sessions.length > 0) {
      await selectSession(res.sessions[0].id, true);
    } else if (preferredId) {
      setActiveId(null);
      lastSyncedSessionRef.current = null;
      setMessages([]);
      onSessionChange?.(null);
    }
  };

  const createSession = async (
    scopeType: 'all' | 'shelf' | 'source' | 'entry',
    scopeId?: string | null,
    title?: string
  ) => {
    const label =
      title ||
      (scopeType === 'all'
        ? '全可见书库问答'
        : scopeType === 'shelf'
        ? `书架问答：${shelves.find((s) => s.id === scopeId)?.name || ''}`
        : `书源问答：${sources.find((s) => s.id === scopeId)?.title || ''}`);
    const res = await api.post<{ session: RagSession }>('/api/rag/sessions', {
      title: label,
      scope_type: scopeType,
      scope_id: scopeId || null,
    });
    setSessions((prev) => [res.session, ...prev.filter((s) => s.id !== res.session.id)]);
    setActiveId(res.session.id);
    lastSyncedSessionRef.current = res.session.id;
    setMessages([]);
    setSessionsDrawerOpen(false);
    onSessionChange?.(res.session.id);
    return res.session.id;
  };

  useEffect(() => {
    if (initialScope) {
      const scopeKey = `${initialScope.scope_type}:${initialScope.scope_id || ''}:${initialScope.title || ''}`;
      if (handledScopeRef.current === scopeKey) return;
      handledScopeRef.current = scopeKey;
      createSession(initialScope.scope_type, initialScope.scope_id, initialScope.title).then((newId) => {
        api.get<{ sessions: RagSession[] }>('/api/rag/sessions').then((res) => {
          sessionsLoadedRef.current = true;
          setSessions(res.sessions);
          if (newId) setActiveId(newId);
        });
      });
      return;
    }

    handledScopeRef.current = null;
    if (sessionsLoadedRef.current) {
      if (initialSessionId && initialSessionId === lastSyncedSessionRef.current) {
        return;
      }
      if (initialSessionId && initialSessionId !== activeIdRef.current) {
        selectSession(initialSessionId, false);
        return;
      }
      if (!initialSessionId && lastSyncedSessionRef.current === null) {
        return;
      }
    }
    loadSessions(initialSessionId);
  }, [initialScope?.scope_id, initialScope?.scope_type, initialSessionId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleDelete = async (sid: string) => {
    await api.delete(`/api/rag/sessions/${sid}`);
    setSessions((prev) => prev.filter((s) => s.id !== sid));
    if (activeId === sid) {
      setActiveId(null);
      lastSyncedSessionRef.current = null;
      setMessages([]);
      onSessionChange?.(null);
    }
  };

  const askQuestion = async (rawQ: string) => {
    const q = rawQ.trim();
    if (!q || streaming) return;
    let sid = activeId;
    if (!sid) {
      sid = await createSession(newScopeType, newScopeId || null);
    }
    setQuestion('');
    const uMsg: RagMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content_md: q,
      citations: [],
      created_at: new Date().toISOString(),
    };
    const aId = `a-${Date.now()}`;
    const aMsg: RagMessage = {
      id: aId,
      role: 'assistant',
      content_md: '',
      citations: [],
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, uMsg, aMsg]);
    setStreaming(true);

    await consumeSSE(
      `/api/rag/sessions/${sid}/ask`,
      { method: 'POST', body: JSON.stringify({ question: q }) },
      {
        onEvent: (ev, payload) => {
          if (ev === 'citations') {
            const cites: Citation[] = payload.citations || [];
            setMessages((prev) => prev.map((m) => (m.id === aId ? { ...m, citations: cites } : m)));
          } else if (ev === 'delta') {
            setMessages((prev) =>
              prev.map((m) => (m.id === aId ? { ...m, content_md: m.content_md + payload.content } : m))
            );
          } else if (ev === 'error') {
            setMessages((prev) =>
              prev.map((m) => (m.id === aId ? { ...m, content_md: `⚠️ ${payload.message}` } : m))
            );
            setStreaming(false);
          } else if (ev === 'done') {
            setStreaming(false);
          }
        },
        onError: (err) => {
          setMessages((prev) =>
            prev.map((m) => (m.id === aId ? { ...m, content_md: `⚠️ ${err.message}` } : m))
          );
          setStreaming(false);
        },
      }
    );
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    await askQuestion(question);
  };

  const activeSession = sessions.find((s) => s.id === activeId);

  const sessionsSidebarInner = (isMobileDrawer: boolean) => (
    <div className="flex flex-col h-full bg-[var(--bg-surface)]">
      <div className={`border-b border-[var(--border-subtle)] ${isMobileDrawer ? 'safe-pt' : ''}`}>
        <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-sm font-semibold text-[var(--ink-primary)]">新建范围问答</span>
          {isMobileDrawer && (
            <button onClick={() => setSessionsDrawerOpen(false)} className="p-1.5 rounded-lg sl-btn-ghost">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <select
          value={newScopeType}
          onChange={(e) => {
            setNewScopeType(e.target.value as any);
            setNewScopeId('');
          }}
          className="w-full px-3 py-2 text-base sm:text-xs rounded-xl sl-input"
        >
          <option value="all">全部可见书库（公共+个人）</option>
          <option value="shelf">指定书架范围</option>
          <option value="source">指定书源范围</option>
        </select>

        {newScopeType === 'shelf' && (
          <select
            value={newScopeId}
            onChange={(e) => setNewScopeId(e.target.value)}
            className="w-full px-3 py-2 text-base sm:text-xs rounded-xl sl-input"
          >
            <option value="">选择书架...</option>
            {shelves.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}

        {newScopeType === 'source' && (
          <select
            value={newScopeId}
            onChange={(e) => setNewScopeId(e.target.value)}
            className="w-full px-3 py-2 text-base sm:text-xs rounded-xl sl-input"
          >
            <option value="">选择书源...</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
        )}

        <button
          onClick={() => createSession(newScopeType, newScopeId || null)}
          disabled={newScopeType !== 'all' && !newScopeId}
          className="w-full py-2.5 rounded-xl sl-btn-primary text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-40"
        >
          <Plus className="w-4 h-4" />
          <span>新建会话</span>
        </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
        <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
          历史会话 ({sessions.length})
        </div>
        {sessions.length === 0 ? (
          <div className="text-center py-8 text-xs text-[var(--ink-muted)]">暂无历史会话</div>
        ) : (
          sessions.map((s) => {
            const active = activeId === s.id;
            return (
              <div
                key={s.id}
                onClick={() => selectSession(s.id)}
                className={`group px-3 py-2.5 rounded-xl cursor-pointer flex items-center justify-between gap-2 text-[13px] transition-colors ${
                  active
                    ? 'bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <div className="min-w-0 flex items-center gap-2">
                  <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{s.title}</span>
                </div>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDelete(s.id);
                  }}
                  className="p-1 rounded-md opacity-70 lg:opacity-0 lg:group-hover:opacity-100 hover:text-red-500 transition-opacity shrink-0"
                  title="删除会话"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  return (
    <div className="h-full flex overflow-hidden relative bg-[var(--bg-canvas)]">
      {/* Desktop Docked Sessions Sidebar */}
      <aside className="hidden lg:flex w-72 border-r border-[var(--border-subtle)] flex-col shrink-0">
        {sessionsSidebarInner(false)}
      </aside>

      {/* Mobile Slide-over Sessions Drawer */}
      {sessionsDrawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/45 backdrop-blur-[2px] animate-fade-in"
            onClick={() => setSessionsDrawerOpen(false)}
          />
          <aside className="relative z-10 w-[84vw] max-w-[320px] h-full border-r border-[var(--border-subtle)] shadow-2xl animate-slide-in-left">
            {sessionsSidebarInner(true)}
          </aside>
        </div>
      )}

      {/* Chat Stage */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Chat Header */}
        <div className="px-4 sm:px-6 py-3 bg-[var(--bg-header)] backdrop-blur-md border-b border-[var(--border-subtle)] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-[15px] font-semibold text-[var(--ink-primary)] truncate">
              {activeSession?.title || '跨书库 AI 知识问答'}
            </h2>
            <p className="text-[11px] text-[var(--ink-muted)] truncate mt-0.5">
              SQLite FTS5 + sqlite-vec 双语混合检索 · 附带段落级可点击引用
            </p>
          </div>
          <button
            onClick={() => setSessionsDrawerOpen(true)}
            className="lg:hidden px-3 py-1.5 rounded-xl sl-btn-secondary text-xs font-medium flex items-center gap-1.5 shrink-0"
          >
            <History className="w-3.5 h-3.5" />
            <span>会话 ({sessions.length})</span>
          </button>
        </div>

        {/* Messages Stream */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 sm:py-7">
          {messages.length === 0 ? (
            <div className="max-w-xl mx-auto text-center py-8 sm:py-14 space-y-6">
              <div className="relative inline-flex items-center justify-center mx-auto">
                <div
                  className="pointer-events-none absolute inset-0 scale-150 rounded-full blur-2xl opacity-25"
                  style={{ background: 'radial-gradient(circle, #22d3ee 0%, var(--accent) 45%, transparent 72%)' }}
                />
                <OpenLibLogo
                  size={58}
                  className="relative drop-shadow-[0_8px_20px_rgba(79,70,229,0.26)]"
                />
              </div>
              <div className="space-y-2">
                <h3 className="text-lg font-semibold text-[var(--ink-primary)]">向你的双语书库提问</h3>
                <p className="text-sm text-[var(--ink-secondary)] leading-relaxed">
                  系统将检索书库中的原文与白话译文内容块，生成结构化解答，并在每个论断后附带精确的原文跳转引用。
                </p>
              </div>
              <div className="grid grid-cols-1 gap-2 text-left">
                {STARTER_PROMPTS.map((p) => (
                  <button
                    key={p}
                    onClick={() => askQuestion(p)}
                    className="sl-card-interactive px-4 py-3 rounded-2xl text-[13.5px] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] flex items-center gap-2.5"
                  >
                    <BookOpen className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
                    <span>{p}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="max-w-3xl mx-auto space-y-5">
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={
                    m.role === 'user'
                      ? 'flex justify-end'
                      : 'flex justify-start'
                  }
                >
                  <div
                    className={`rounded-2xl px-4 sm:px-5 py-3.5 sm:py-4 max-w-[92%] sm:max-w-[85%] min-w-0 ${
                      m.role === 'user'
                        ? 'bg-[var(--accent)] text-white shadow-xs'
                        : 'sl-card w-full sm:w-auto'
                    }`}
                  >
                    {m.role === 'user' ? (
                      <div className="space-y-1.5">
                        {m.selection?.quote_text && (
                          <div className="text-xs bg-white/15 rounded-lg px-2.5 py-1 border-l-2 border-white/60 line-clamp-2">
                            「{m.selection.quote_text}」
                          </div>
                        )}
                        <div className="text-[14.5px] leading-relaxed whitespace-pre-wrap break-words">{m.content_md}</div>
                      </div>
                    ) : (
                      <>
                        <div
                          className="prose-block text-[15px] leading-[1.82] text-[var(--ink-reading)]"
                          dangerouslySetInnerHTML={{ __html: renderMarkdownRich(m.content_md || '检索与思考中...') }}
                        />
                        {m.citations && m.citations.length > 0 && (
                          <div className="mt-4 pt-3 border-t border-[var(--border-subtle)] space-y-2">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)]">
                              引用来源（点击直达原文块）
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {m.citations.map((c) => (
                                <a
                                  key={`${c.block_id}-${c.index}`}
                                  href={routeToUrl({ view: 'reader', entryId: c.entry_id, blockId: c.block_id })}
                                  onClick={(e) => handleClientLinkClick(e, () => onJumpToCitation(c.entry_id, c.block_id))}
                                  className="text-left px-2.5 py-1.5 rounded-xl bg-[var(--bg-canvas)] hover:bg-[var(--accent-soft)] border border-[var(--border-subtle)] hover:border-[var(--accent-border)] text-xs transition-colors max-w-full"
                                >
                                  <span className="font-semibold text-[var(--accent-text)]">[{c.index}]</span>{' '}
                                  <span className="text-[var(--ink-primary)] font-medium">{c.source_title}</span>
                                  <span className="text-[var(--ink-muted)]"> / {c.entry_title}</span>
                                </a>
                              ))}
                            </div>
                          </div>
                        )}
                        {m.web_sources && m.web_sources.length > 0 && (
                          <div className="mt-3 pt-3 border-t border-[var(--border-subtle)] space-y-2">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)] flex items-center gap-1">
                              <Globe className="w-3 h-3" />
                              <span>联网查证来源</span>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {m.web_sources.map((w) => (
                                <a
                                  key={`${w.index}-${w.url}`}
                                  href={w.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-2.5 py-1.5 rounded-xl bg-[var(--status-success-bg)] border border-[var(--status-success-border)] text-[var(--status-success-ink)] hover:opacity-85 text-xs inline-flex items-center gap-1 max-w-full"
                                >
                                  <span className="font-semibold">[W{w.index}]</span>
                                  <span className="truncate">{w.title}</span>
                                  <ExternalLink className="w-3 h-3 shrink-0" />
                                </a>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        {/* Composer */}
        <form onSubmit={handleSend} className="px-4 sm:px-6 py-3 sm:py-4 bg-[var(--bg-surface)] border-t border-[var(--border-subtle)] shrink-0">
          <div className="max-w-3xl mx-auto flex gap-2">
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="输入想探讨的学术、技术或古籍问题..."
              className="flex-1 px-4 py-2.5 text-base sm:text-sm rounded-xl sl-input"
            />
            <button
              type="submit"
              disabled={streaming || !question.trim()}
              className="px-4 sm:px-5 py-2.5 rounded-xl sl-btn-primary text-sm font-medium flex items-center gap-1.5 disabled:opacity-45 shrink-0"
            >
              <Send className="w-4 h-4" />
              <span className="hidden sm:inline">发送</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
