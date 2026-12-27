import React, { useEffect, useState } from 'react';
import { BookOpen, Lock, ShieldCheck, UserPlus } from 'lucide-react';
import { api } from '../api/client';
import type { User } from '../types';

interface Props {
  onAuthed: (user: User) => void;
}

export const AuthPage: React.FC<Props> = ({ onAuthed }) => {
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

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#f6f2ea] px-4">
      <div className="w-full max-w-md bg-white border border-[#e6dfd3] rounded-2xl shadow-sm p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-11 h-11 rounded-xl bg-[#2c357a] text-white flex items-center justify-center">
            <BookOpen className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-[#1f1d1a]">SmartLibrary</h1>
            <p className="text-xs text-[#6d665c]">多用户双语智能书库 · 线上同步 · SQLite RAG</p>
          </div>
        </div>

        {!hasUsers && (
          <div className="mb-5 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex gap-2.5">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
            <span>
              首次初始化：当前尚无用户账号，首个注册的用户将自动成为<strong>系统管理员</strong>，负责管理公共书库与默认模型配置。
            </span>
          </div>
        )}

        <div className="flex gap-1 bg-[#f3efe8] p-1 rounded-lg mb-5">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError('');
            }}
            className={`flex-1 py-1.5 text-sm font-medium rounded-md transition ${
              mode === 'login' ? 'bg-white text-[#1f1d1a] shadow-xs' : 'text-[#6d665c] hover:text-[#1f1d1a]'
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
              className={`flex-1 py-1.5 text-sm font-medium rounded-md transition ${
                mode === 'register' ? 'bg-white text-[#1f1d1a] shadow-xs' : 'text-[#6d665c] hover:text-[#1f1d1a]'
              }`}
            >
              {hasUsers ? '注册新账号' : '创建管理员'}
            </button>
          )}
        </div>

        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#5c564d] mb-1">用户名</label>
            <input
              type="text"
              required
              minLength={2}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="输入用户名"
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-[#dfd8cb] focus:outline-none focus:ring-2 focus:ring-[#3b4cca]/30 focus:border-[#3b4cca]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#5c564d] mb-1">密码（至少 6 位）</label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入密码"
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-[#dfd8cb] focus:outline-none focus:ring-2 focus:ring-[#3b4cca]/30 focus:border-[#3b4cca]"
            />
          </div>

          {error && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 rounded-lg bg-[#2c357a] hover:bg-[#232b64] text-white text-sm font-medium flex items-center justify-center gap-2 transition disabled:opacity-50"
          >
            {mode === 'login' ? <Lock className="w-4 h-4" /> : <UserPlus className="w-4 h-4" />}
            {loading ? '处理中...' : mode === 'login' ? '登录书库' : hasUsers ? '注册并进入' : '创建管理员并进入'}
          </button>
        </form>
      </div>
    </div>
  );
};
