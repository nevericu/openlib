import React, { useEffect, useState } from 'react';
import { Check, Cpu, KeyRound, Palette, Plus, Shield, Tag as TagIcon, Trash2, Users } from 'lucide-react';
import { api } from '../api/client';
import {
  FONT_SIZE_MAP,
  LINE_HEIGHT_MAP,
  type FontFamilyKey,
  type FontSizeKey,
  type LineHeightKey,
  type ThemeMode,
  usePreferences,
} from '../hooks/usePreferences';
import type { SettingsState, Tag, User } from '../types';
import { OpenLibBrand } from './OpenLibLogo';

interface Props {
  user: User;
  tags: Tag[];
  onTagsChanged: () => void;
}

type RoleKey = 'translation' | 'chat' | 'embedding';
type RoleForm = Record<RoleKey, { base_url: string; api_key: string; model: string; clear_api_key?: boolean }>;

const emptyRoleForm = (): RoleForm => ({
  translation: { base_url: '', api_key: '', model: '' },
  chat: { base_url: '', api_key: '', model: '' },
  embedding: { base_url: '', api_key: '', model: '' },
});

const ROLE_LABELS: Record<RoleKey, { title: string; hint: string }> = {
  translation: { title: '翻译模型（英文 / 文言文 → 现代白话）', hint: '如 deepseek-chat、gpt-4o-mini、qwen2.5:14b' },
  chat: { title: '问答与摘要模型（RAG / 摘要）', hint: '如 gpt-4o、deepseek-reasoner、claude-sonnet' },
  embedding: { title: '向量模型（sqlite-vec 语义检索）', hint: '如 text-embedding-3-small、bge-m3、nomic-embed-text' },
};

const TAG_SWATCHES = ['#4338ca', '#0f766e', '#b45309', '#be123c', '#7e22ce', '#2563eb'];

export const SettingsView: React.FC<Props> = ({ user, tags, onTagsChanged }) => {
  const { prefs, updatePrefs } = usePreferences();

  const [state, setState] = useState<SettingsState | null>(null);
  const [sysForm, setSysForm] = useState<RoleForm>(emptyRoleForm());
  const [userForm, setUserForm] = useState<RoleForm>(emptyRoleForm());
  const [notice, setNotice] = useState('');

  // Admin user management
  const [users, setUsers] = useState<User[]>([]);
  const [allowReg, setAllowReg] = useState(true);
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<'user' | 'admin'>('user');

  // Personal tags
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState('#4338ca');

  const load = async () => {
    const res = await api.get<SettingsState>('/api/settings');
    setState(res);
    setAllowReg(res.allow_registration);
    if (res.system_llm) {
      setSysForm({
        translation: { base_url: res.system_llm.translation.base_url, api_key: '', model: res.system_llm.translation.model },
        chat: { base_url: res.system_llm.chat.base_url, api_key: '', model: res.system_llm.chat.model },
        embedding: { base_url: res.system_llm.embedding.base_url, api_key: '', model: res.system_llm.embedding.model },
      });
    }
    setUserForm({
      translation: { base_url: res.user_llm_override.translation.base_url, api_key: '', model: res.user_llm_override.translation.model },
      chat: { base_url: res.user_llm_override.chat.base_url, api_key: '', model: res.user_llm_override.chat.model },
      embedding: { base_url: res.user_llm_override.embedding.base_url, api_key: '', model: res.user_llm_override.embedding.model },
    });
    if (user.role === 'admin') {
      const ures = await api.get<{ users: User[]; allow_registration: boolean }>('/api/auth/users');
      setUsers(ures.users);
      setAllowReg(ures.allow_registration);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(''), 3500);
  };

  const saveSysLlm = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.put('/api/settings/system-llm', sysForm);
    flash('系统默认 LLM / Embedding 配置已保存');
    await load();
  };

  const saveUserLlm = async (e: React.FormEvent) => {
    e.preventDefault();
    await api.put('/api/settings/user-llm', userForm);
    flash('个人 LLM 覆盖配置已保存');
    await load();
  };

  const toggleReg = async () => {
    const res = await api.put<{ allow_registration: boolean }>('/api/auth/registration', {
      allow_registration: !allowReg,
    });
    setAllowReg(res.allow_registration);
    flash(res.allow_registration ? '已开放新用户自主注册' : '已关闭公开注册');
  };

  const createUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUsername.trim() || !newPassword.trim()) return;
    await api.post('/api/auth/users', { username: newUsername.trim(), password: newPassword, role: newRole });
    setNewUsername('');
    setNewPassword('');
    flash('用户已创建');
    await load();
  };

  const deleteUser = async (uid: string) => {
    if (!confirm('确定删除该用户及其个人空间数据吗？')) return;
    await api.delete(`/api/auth/users/${uid}`);
    await load();
  };

  const addTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTagName.trim()) return;
    await api.post('/api/tags', { name: newTagName.trim(), color: newTagColor });
    setNewTagName('');
    onTagsChanged();
  };

  const deleteTag = async (tid: string) => {
    await api.delete(`/api/tags/${tid}`);
    onTagsChanged();
  };

  const renderRoleInputs = (
    form: RoleForm,
    setForm: React.Dispatch<React.SetStateAction<RoleForm>>,
    maskedMap: SettingsState['system_llm'] | SettingsState['user_llm_override']
  ) => (
    <div className="space-y-3.5">
      {(['translation', 'chat', 'embedding'] as RoleKey[]).map((role) => {
        const masked = maskedMap?.[role];
        return (
          <div
            key={role}
            className="p-4 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)] space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[13px] font-semibold text-[var(--ink-primary)]">{ROLE_LABELS[role].title}</div>
              {masked?.has_api_key && (
                <span className="text-[11px] font-medium text-[var(--status-success-ink)] bg-[var(--status-success-bg)] border border-[var(--status-success-border)] px-2.5 py-0.5 rounded-full">
                  已存 Key: {masked.api_key_masked}
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-[var(--ink-muted)]">API Base URL</label>
                <input
                  value={form[role].base_url}
                  onChange={(e) => setForm({ ...form, [role]: { ...form[role], base_url: e.target.value } })}
                  placeholder="https://api.openai.com/v1"
                  className="w-full px-3 py-2 text-base sm:text-xs rounded-xl sl-input"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-[var(--ink-muted)]">API Key</label>
                <input
                  type="password"
                  value={form[role].api_key}
                  onChange={(e) => setForm({ ...form, [role]: { ...form[role], api_key: e.target.value } })}
                  placeholder={masked?.has_api_key ? '留空保持当前 Key' : '本地 Ollama 可留空'}
                  className="w-full px-3 py-2 text-base sm:text-xs rounded-xl sl-input"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px] font-medium text-[var(--ink-muted)]">模型名称</label>
                <input
                  value={form[role].model}
                  onChange={(e) => setForm({ ...form, [role]: { ...form[role], model: e.target.value } })}
                  placeholder={ROLE_LABELS[role].hint}
                  className="w-full px-3 py-2 text-base sm:text-xs rounded-xl sl-input"
                />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-7">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* Header & System Capabilities */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold tracking-tight text-[var(--ink-primary)]">系统与个人设置</h1>
            <p className="text-sm text-[var(--ink-secondary)]">自定义阅读排版、模型接入、标签体系与多用户权限。</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-medium border ${
                state?.vec_available
                  ? 'bg-[var(--status-success-bg)] text-[var(--status-success-ink)] border-[var(--status-success-border)]'
                  : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)] border-[var(--border-subtle)]'
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              sqlite-vec: {state?.vec_available ? '已启用' : '未启用'}
              {state?.embedding_dim ? ` · ${state.embedding_dim}d` : ''}
            </span>
          </div>
        </div>

        {notice && (
          <div className="text-xs font-medium px-4 py-3 rounded-2xl bg-[var(--status-success-bg)] border border-[var(--status-success-border)] text-[var(--status-success-ink)]">
            {notice}
          </div>
        )}

        {/* Reading Appearance & Typography Preferences */}
        <section className="sl-card p-5 sm:p-6 rounded-2xl space-y-5">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
              <Palette className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-semibold text-[15px] text-[var(--ink-primary)]">阅读外观与排版偏好</h2>
              <p className="text-xs text-[var(--ink-muted)]">实时生效并自动同步至当前账号，在阅读页右上角 Aa 菜单也可随时调整</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="space-y-2">
              <div className="text-xs font-medium text-[var(--ink-secondary)]">界面与阅读主题</div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'light', label: '简白', bg: '#FCFCFA', fg: '#18181B', ring: '#D4D4D8' },
                    { id: 'sepia', label: '暖纸', bg: '#FAF6ED', fg: '#2A241C', ring: '#D5C7AE' },
                    { id: 'dark', label: '深色', bg: '#11141B', fg: '#F1F3F7', ring: '#334155' },
                  ] as { id: ThemeMode; label: string; bg: string; fg: string; ring: string }[]
                ).map((t) => {
                  const active = prefs.theme === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => updatePrefs({ theme: t.id })}
                      style={{ backgroundColor: t.bg, color: t.fg, borderColor: active ? 'var(--accent)' : t.ring }}
                      className="py-2.5 px-3 rounded-xl border-2 text-xs font-medium flex items-center justify-center gap-1.5 transition-all"
                    >
                      {active && <Check className="w-3.5 h-3.5" />}
                      <span>{t.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-[var(--ink-secondary)]">正文字体</div>
              <div className="grid grid-cols-2 gap-1.5 bg-[var(--bg-subtle)] p-1 rounded-xl">
                {(
                  [
                    { id: 'serif', label: '衬线书卷 (Serif)', cls: 'font-serif-read' },
                    { id: 'sans', label: '现代无衬线 (Sans)', cls: 'font-sans-read' },
                  ] as { id: FontFamilyKey; label: string; cls: string }[]
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => updatePrefs({ fontFamily: f.id })}
                    className={`py-2 rounded-lg text-xs font-medium transition-all ${f.cls} ${
                      prefs.fontFamily === f.id
                        ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                        : 'text-[var(--ink-secondary)]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[var(--ink-secondary)]">默认字号</span>
                <span className="text-[var(--ink-muted)] tabular-nums">{FONT_SIZE_MAP[prefs.fontSize].px}</span>
              </div>
              <div className="grid grid-cols-4 gap-1 bg-[var(--bg-subtle)] p-1 rounded-xl">
                {(['sm', 'md', 'lg', 'xl'] as FontSizeKey[]).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => updatePrefs({ fontSize: sz })}
                    className={`py-2 rounded-lg text-xs font-medium transition-all ${
                      prefs.fontSize === sz
                        ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                        : 'text-[var(--ink-secondary)]'
                    }`}
                  >
                    {FONT_SIZE_MAP[sz].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-[var(--ink-secondary)]">行距呼吸感</div>
              <div className="grid grid-cols-3 gap-1 bg-[var(--bg-subtle)] p-1 rounded-xl">
                {(['normal', 'relaxed', 'loose'] as LineHeightKey[]).map((lh) => (
                  <button
                    key={lh}
                    type="button"
                    onClick={() => updatePrefs({ lineHeight: lh })}
                    className={`py-2 rounded-lg text-xs font-medium transition-all ${
                      prefs.lineHeight === lh
                        ? 'bg-[var(--bg-surface)] text-[var(--ink-primary)] shadow-xs'
                        : 'text-[var(--ink-secondary)]'
                    }`}
                  >
                    {LINE_HEIGHT_MAP[lh].label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Admin: System Default LLM */}
        {user.role === 'admin' && state?.system_llm && (
          <form onSubmit={saveSysLlm} className="sl-card p-5 sm:p-6 rounded-2xl space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
                  <Shield className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="font-semibold text-[15px] text-[var(--ink-primary)]">系统默认模型配置（管理员）</h2>
                  <p className="text-xs text-[var(--ink-muted)]">全站共享默认模型，所有成员均可自动继承</p>
                </div>
              </div>
              <button type="submit" className="px-4 py-2 rounded-xl sl-btn-primary text-xs font-medium shrink-0">
                保存系统配置
              </button>
            </div>
            {renderRoleInputs(sysForm, setSysForm, state.system_llm)}
          </form>
        )}

        {/* Personal LLM Override */}
        {state && (
          <form onSubmit={saveUserLlm} className="sl-card p-5 sm:p-6 rounded-2xl space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
                  <KeyRound className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="font-semibold text-[15px] text-[var(--ink-primary)]">个人模型覆盖配置（选填）</h2>
                  <p className="text-xs text-[var(--ink-muted)]">留空字段自动继承系统默认模型；填写后仅对你本人调用生效</p>
                </div>
              </div>
              <button type="submit" className="px-4 py-2 rounded-xl sl-btn-primary text-xs font-medium shrink-0">
                保存个人覆盖
              </button>
            </div>
            {renderRoleInputs(userForm, setUserForm, state.user_llm_override)}
          </form>
        )}

        {/* Personal Tags Management */}
        <section className="sl-card p-5 sm:p-6 rounded-2xl space-y-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
              <TagIcon className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-semibold text-[15px] text-[var(--ink-primary)]">我的标签管理</h2>
              <p className="text-xs text-[var(--ink-muted)]">为书源和条目打标签，支持在检索页按标签快速过滤</p>
            </div>
          </div>

          <form onSubmit={addTag} className="flex flex-col sm:flex-row gap-2.5">
            <input
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              placeholder="新建标签名（如 康德、分布式、精读）"
              className="flex-1 px-3.5 py-2.5 text-base sm:text-sm rounded-xl sl-input"
            />
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-subtle)]">
                {TAG_SWATCHES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setNewTagColor(c)}
                    className={`w-5 h-5 rounded-full transition-transform ${
                      newTagColor === c ? 'scale-115 ring-2 ring-offset-1 ring-[var(--ink-primary)]' : ''
                    }`}
                    style={{ backgroundColor: c }}
                    aria-label={`选择颜色 ${c}`}
                  />
                ))}
              </div>
              <button
                type="submit"
                className="flex-1 sm:flex-none px-4 py-2.5 rounded-xl sl-btn-primary text-xs font-medium flex items-center justify-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                <span>添加标签</span>
              </button>
            </div>
          </form>

          {tags.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {tags.map((t) => (
                <span
                  key={t.id}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--ink-primary)]"
                >
                  <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: t.color }} />
                  <span>#{t.name}</span>
                  <button
                    onClick={() => deleteTag(t.id)}
                    className="text-[var(--ink-muted)] hover:text-red-500 transition-colors"
                    aria-label={`删除标签 ${t.name}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </section>

        {/* Admin User Management */}
        {user.role === 'admin' && (
          <section className="sl-card p-5 sm:p-6 rounded-2xl space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center shrink-0">
                  <Users className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="font-semibold text-[15px] text-[var(--ink-primary)]">多用户管理（管理员）</h2>
                  <p className="text-xs text-[var(--ink-muted)]">创建成员账号并控制是否开放自主注册</p>
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs text-[var(--ink-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowReg}
                  onChange={toggleReg}
                  className="rounded accent-indigo-600"
                />
                允许新用户自主注册
              </label>
            </div>

            <form onSubmit={createUser} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 text-xs">
              <input
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="新用户名"
                className="sm:col-span-4 px-3.5 py-2.5 text-base sm:text-xs rounded-xl sl-input"
              />
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="初始密码（至少6位）"
                className="sm:col-span-4 px-3.5 py-2.5 text-base sm:text-xs rounded-xl sl-input"
              />
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as any)}
                className="sm:col-span-2 px-3 py-2.5 text-base sm:text-xs rounded-xl sl-input"
              >
                <option value="user">普通用户</option>
                <option value="admin">管理员</option>
              </select>
              <button type="submit" className="sm:col-span-2 py-2.5 rounded-xl sl-btn-primary font-medium">
                创建账号
              </button>
            </form>

            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-2xl overflow-hidden bg-[var(--bg-canvas)]">
              {users.map((u) => (
                <div key={u.id} className="px-4 py-3 flex items-center justify-between text-sm">
                  <div className="flex items-center gap-2.5">
                    <span className="font-medium text-[var(--ink-primary)]">{u.username}</span>
                    <span
                      className={`text-[11px] font-medium px-2.5 py-0.5 rounded-full ${
                        u.role === 'admin'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                          : 'bg-[var(--bg-subtle)] text-[var(--ink-secondary)]'
                      }`}
                    >
                      {u.role === 'admin' ? '管理员' : '普通用户'}
                    </span>
                  </div>
                  {u.id !== user.id && (
                    <button
                      onClick={() => deleteUser(u.id)}
                      className="text-xs text-[var(--status-danger-ink)] hover:underline"
                    >
                      删除
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* About OpenLib */}
        <section className="sl-card p-5 sm:p-6 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <OpenLibBrand
            size="md"
            subtitle="多用户双语智能书库 · 原生混合语义检索 · 离线归档"
          />
          <div className="flex items-center gap-2 text-xs text-[var(--ink-muted)] shrink-0">
            <span className="px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-secondary)] font-medium">
              v0.1.0
            </span>
          </div>
        </section>
      </div>
    </div>
  );
};
