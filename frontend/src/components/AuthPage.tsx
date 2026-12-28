import React, { useEffect, useState } from 'react';
import { BookMarked, BookOpen, Lock, Moon, ShieldCheck, Sparkles, Sun, UserPlus } from 'lucide-react';
import { api } from '../api/client';
import { usePreferences } from '../hooks/usePreferences';
import type { User } from '../types';

interface Props {
  onAuthed: (user: User) => void;
}

export const AuthPage: React.FC<Props> = ({ onAuthed }) => {
  const { prefs, cycleTheme } = usePreferences();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [hasUsers, setHasUsers] = useState(true);
  const [allowReg, setAllowReg] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api
      .get<{ has_users: boolean; allow_registration: boolean }>('/api/auth/status')
      .then((res) => {
        setHasUsers(res.has_users);
        setAllowReg(res.allow_registration);
        if (!res.has_users) setMode('register');
      })
      .catch(() => {});
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      const res = await api.post<{ user: User }>(endpoint, { username, password });
      onAuthed(res.user);
    } catch (err: any) {
      setError(err.message || '认证失败');
    } finally {
      setLoading(false);
    }
  };

  const ThemeIcon = prefs.theme === 'dark' ? Moon : prefs.theme === 'sepia' ? BookMarked : Sun;

  return (
    <div className="min-h-dvh relative flex flex-col items-center justify-center bg-[var(--bg-canvas)] text-[var(--ink-primary)] px-4 py-8 overflow-hidden">
      {/* Subtle Ambient Background Accents */}
      <div
        className="pointer-events-none absolute -top-32 left-1/2 -translate-x-1/2 w-[560px] h-[360px] rounded-full blur-3xl opacity-25"
        style={{ background: 'radial-gradient(circle, var(--accent) 0%, transparent 70%)' }}
      />

      {/* Top-right Theme Toggle */}
      <button
        type="button"
        onClick={cycleTheme}
        className="fixed top-4 right-4 z-20 p-2.5 rounded-xl sl-card sl-btn-ghost"
        title="切换外观主题"
      >
        <ThemeIcon className="w-4 h-4" />
      </button>

      <div className="relative z-10 w-full max-w-[420px] sl-card rounded-3xl p-6 sm:p-8 space-y-6 animate-slide-up">
        {/* Brand Header */}
        <div className="space-y-4">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white flex items-center justify-center shadow-md shrink-0">
              <BookOpen className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-[var(--ink-primary)]">SmartLibrary</h1>
              <p className="text-xs text-[var(--ink-muted)] mt-0.5">智能双语书库 · 现代沉浸式阅读与知识问答</p>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {['双语对照阅读', '术语一致翻译', '混合语义检索', '离线归档'].map((feat) => (
              <span
                key={feat}
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)]"
              >
                <Sparkles className="w-2.5 h-2.5 text-[var(--accent-text)]" />
                {feat}
              </span>
            ))}
          </div>
        </div>

        {!hasUsers && (
          <div className="p-3.5 rounded-2xl bg-[var(--status-warn-bg)] border border-[var(--status-warn-border)] text-xs text-[var(--status-warn-ink)] flex gap-2.5 leading-relaxed">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              首次初始化：当前尚无用户账号，首个注册的用户将自动成为<strong>系统管理员</strong>，负责管理公共书库与默认模型配置。
            </span>
          </div>
        )}

        {/* Mode Switcher */}
        <div className="flex gap-1 bg-[var(--bg-subtle)] p-1 rounded-xl">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError('');
            }}
            className={`flex-1 py-2 text-sm font-medium rounded-lg transition-all ${
              mode === 'login'
                ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
            }`}
          >
            登录
          </button>
          {allowReg && (
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError('');
              }}
              className={`flex-1 py-2 text-sm font-medium rounded-lg transition-all ${
                mode === 'register'
                  ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                  : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
              }`}
            >
              {hasUsers ? '注册新账号' : '创建管理员'}
            </button>
          )}
        </div>

        {/* Auth Form */}
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">用户名</label>
            <input
              type="text"
              required
              minLength={2}
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="输入用户名"
              className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[var(--ink-secondary)]">密码（至少 6 位）</label>
            <input
              type="password"
              required
              minLength={6}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入密码"
              className="w-full px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
            />
          </div>

          {error && (
            <div className="text-xs text-[var(--status-danger-ink)] bg-[var(--status-danger-bg)] border border-[var(--status-danger-border)] rounded-xl px-3.5 py-2.5">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 rounded-xl sl-btn-primary text-sm font-medium flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
          >
            {mode === 'login' ? <Lock className="w-4 h-4" /> : <UserPlus className="w-4 h-4" />}
            <span>{loading ? '处理中...' : mode === 'login' ? '登录书库' : hasUsers ? '注册并进入' : '创建管理员并进入'}</span>
          </button>
        </form>
      </div>
    </div>
  );
};
