import React, { useEffect, useState } from 'react';
import { MessageSquare, Plus, Send, Trash2 } from 'lucide-react';
import { api, consumeSSE } from '../api/client';
import type { Citation, RagMessage, RagSession, Shelf, Source } from '../types';
import { renderMarkdownRich } from '../utils/render';

interface Props {
  shelves: Shelf[];
  sources: Source[];
  initialScope?: { scope_type: 'all' | 'shelf' | 'source' | 'entry'; scope_id?: string | null; title?: string } | null;
  onJumpToCitation: (entryId: string, blockId: string) => void;
}

export const RagChatView: React.FC<Props> = ({ shelves, sources, initialScope, onJumpToCitation }) => {
  const [sessions, setSessions] = useState<RagSession[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<RagMessage[]>([]);
  const [question, setQuestion] = useState('');
  const [streaming, setStreaming] = useState(false);

  const [newScopeType, setNewScopeType] = useState<'all' | 'shelf' | 'source'>('all');
  const [newScopeId, setNewScopeId] = useState<string>('');

  const loadSessions = async () => {
    const res = await api.get<{ sessions: RagSession[] }>('/api/rag/sessions');
    setSessions(res.sessions);
    if (!activeId && res.sessions.length > 0) {
      selectSession(res.sessions[0].id);
    }
  };

  const selectSession = async (sid: string) => {
    setActiveId(sid);
    const res = await api.get<{ session: RagSession; messages: RagMessage[] }>(`/api/rag/sessions/${sid}`);
    setMessages(res.messages);
  };

  const createSession = async (scopeType: 'all' | 'shelf' | 'source' | 'entry', scopeId?: string | null, title?: string) => {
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
    setSessions((prev) => [res.session, ...prev]);
    setActiveId(res.session.id);
    setMessages([]);
    return res.session.id;
  };

  useEffect(() => {
    if (initialScope) {
      createSession(initialScope.scope_type, initialScope.scope_id, initialScope.title).then(() => loadSessions());
    } else {
      loadSessions();
    }
  }, [initialScope?.scope_id, initialScope?.scope_type]);

  const handleDelete = async (sid: string) => {
    await api.delete(`/api/rag/sessions/${sid}`);
    setSessions((prev) => prev.filter((s) => s.id !== sid));
    if (activeId === sid) {
      setActiveId(null);
      setMessages([]);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!question.trim() || streaming) return;
    let sid = activeId;
    if (!sid) {
      sid = await createSession(newScopeType, newScopeId || null);
    }
    const q = question.trim();
    setQuestion('');
    const uMsg: RagMessage = { id: `u-${Date.now()}`, role: 'user', content_md: q, citations: [], created_at: new Date().toISOString() };
    const aId = `a-${Date.now()}`;
    const aMsg: RagMessage = { id: aId, role: 'assistant', content_md: '', citations: [], created_at: new Date().toISOString() };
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
            setMessages((prev) => prev.map((m) => (m.id === aId ? { ...m, content_md: m.content_md + payload.content } : m)));
          } else if (ev === 'error') {
            setMessages((prev) => prev.map((m) => (m.id === aId ? { ...m, content_md: `⚠️ ${payload.message}` } : m)));
            setStreaming(false);
          } else if (ev === 'done') {
            setStreaming(false);
          }
        },
        onError: (err) => {
          setMessages((prev) => prev.map((m) => (m.id === aId ? { ...m, content_md: `⚠️ ${err.message}` } : m)));
          setStreaming(false);
        },
      }
    );
  };

  const activeSession = sessions.find((s) => s.id === activeId);

  return (
    <div className="h-full flex overflow-hidden">
      {/* Sessions Sidebar */}
      <div className="w-72 border-r border-[#e6dfd3] bg-white flex flex-col shrink-0">
        <div className="p-4 border-b border-[#eee8dc] space-y-2.5">
          <div className="text-sm font-semibold text-[#1f1d1a]">新建范围问答</div>
          <select
            value={newScopeType}
            onChange={(e) => {
              setNewScopeType(e.target.value as any);
              setNewScopeId('');
            }}
            className="w-full px-2.5 py-1.5 text-xs border border-[#dfd8cb] rounded-lg bg-white"
          >
            <option value="all">全部可见书库（公共+个人）</option>
            <option value="shelf">指定书架范围</option>
            <option value="source">指定书源范围</option>
          </select>
          {newScopeType === 'shelf' && (
            <select
              value={newScopeId}
              onChange={(e) => setNewScopeId(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs border border-[#dfd8cb] rounded-lg bg-white"
            >
              <option value="">选择书架...</option>
              {shelves.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          )}
          {newScopeType === 'source' && (
            <select
              value={newScopeId}
              onChange={(e) => setNewScopeId(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs border border-[#dfd8cb] rounded-lg bg-white"
            >
              <option value="">选择书源...</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>{s.title}</option>
              ))}
            </select>
          )}
          <button
            onClick={() => createSession(newScopeType, newScopeId || null)}
            disabled={newScopeType !== 'all' && !newScopeId}
            className="w-full py-2 rounded-lg bg-[#2c357a] hover:bg-[#232b64] text-white text-xs font-medium flex items-center justify-center gap-1.5 disabled:opacity-40"
          >
            <Plus className="w-3.5 h-3.5" /> 新建会话
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {sessions.map((s) => (
            <div
              key={s.id}
              onClick={() => selectSession(s.id)}
              className={`px-3 py-2 rounded-lg cursor-pointer flex items-center justify-between gap-2 text-xs ${
                activeId === s.id ? 'bg-[#eef0fb] text-[#2c357a] font-medium' : 'hover:bg-[#f3efe8] text-[#4b463e]'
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
                className="opacity-60 hover:opacity-100 hover:text-red-600"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Chat Area */}
      <div className="flex-1 flex flex-col overflow-hidden bg-[#faf8f5]">
        <div className="px-6 py-3.5 bg-white border-b border-[#e6dfd3] flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#1f1d1a]">{activeSession?.title || '跨书库 AI 问答（混合 RAG）'}</h2>
            <p className="text-[11px] text-[#7c7469]">基于 SQLite FTS5 + sqlite-vec 双语混合检索，严格附带原文内容块级可点击引用</p>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {messages.length === 0 ? (
            <div className="max-w-xl mx-auto text-center py-16 text-sm text-[#7c7469]">
              输入你想探讨的学术、哲学、技术或古籍问题，系统将检索书库中的原文与译文内容块并生成带精确引用的回答。
            </div>
          ) : (
            <div className="max-w-3xl mx-auto space-y-4">
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`p-4 rounded-2xl ${
                    m.role === 'user'
                      ? 'bg-[#2c357a] text-white ml-12'
                      : 'bg-white border border-[#e6dfd3] shadow-2xs mr-6'
                  }`}
                >
                  {m.role === 'user' ? (
                    <div className="text-sm whitespace-pre-wrap">{m.content_md}</div>
                  ) : (
                    <>
                      <div
                        className="prose-block text-sm leading-relaxed"
                        dangerouslySetInnerHTML={{ __html: renderMarkdownRich(m.content_md || '思考与检索中...') }}
                      />
                      {m.citations && m.citations.length > 0 && (
                        <div className="mt-3 pt-3 border-t border-[#eee8dc] space-y-1.5">
                          <div className="text-[11px] font-medium text-[#7c7469]">引用来源（点击直达对应内容块）：</div>
                          <div className="flex flex-wrap gap-1.5">
                            {m.citations.map((c) => (
                              <button
                                key={`${c.block_id}-${c.index}`}
                                onClick={() => onJumpToCitation(c.entry_id, c.block_id)}
                                className="text-left px-2.5 py-1 rounded-lg bg-[#faf8f5] hover:bg-[#eef0fb] border border-[#dfd8cb] text-xs transition"
                              >
                                <span className="font-semibold text-[#2c357a]">[{c.index}]</span>{' '}
                                <span className="text-[#1f1d1a]">{c.source_title}</span>
                                <span className="text-[#7c7469]"> / {c.entry_title}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <form onSubmit={handleSend} className="p-4 bg-white border-t border-[#e6dfd3]">
          <div className="max-w-3xl mx-auto flex gap-2">
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="例如：康德的绝对命令是如何论证的？或者对比两份文档对异步 IO 的说明..."
              className="flex-1 px-4 py-2.5 text-sm border border-[#dfd8cb] rounded-xl focus:outline-none focus:border-[#3b4cca]"
            />
            <button
              type="submit"
              disabled={streaming || !question.trim()}
              className="px-5 py-2.5 rounded-xl bg-[#2c357a] hover:bg-[#232b64] text-white text-sm font-medium flex items-center gap-1.5 disabled:opacity-50"
            >
              <Send className="w-4 h-4" /> 发送
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
