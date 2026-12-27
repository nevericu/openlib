import React, { useEffect, useState } from 'react';
import { KeyRound, Plus, Shield, Tag as TagIcon, Trash2, Users } from 'lucide-react';
import { api } from '../api/client';
import type { SettingsState, Tag, User } from '../types';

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

export const SettingsView: React.FC<Props> = ({ user, tags, onTagsChanged }) => {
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
  const [newTagColor, setNewTagColor] = useState('#3b4cca');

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
    <div className="space-y-4">
      {(['translation', 'chat', 'embedding'] as RoleKey[]).map((role) => {
        const masked = maskedMap?.[role];
        return (
          <div key={role} className="p-4 rounded-xl bg-[#faf8f5] border border-[#eae3d7] space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-[#1f1d1a]">{ROLE_LABELS[role].title}</div>
              {masked?.has_api_key && (
                <span className="text-[11px] text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
                  已存 Key: {masked.api_key_masked}
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
              <input
                value={form[role].base_url}
                onChange={(e) => setForm({ ...form, [role]: { ...form[role], base_url: e.target.value } })}
                placeholder="API Base URL（如 https://api.openai.com/v1）"
                className="px-3 py-2 bg-white border border-[#dfd8cb] rounded-lg"
              />
              <input
                type="password"
                value={form[role].api_key}
                onChange={(e) => setForm({ ...form, [role]: { ...form[role], api_key: e.target.value } })}
                placeholder={masked?.has_api_key ? '留空保持当前 Key，输入则更新' : 'API Key（本地 Ollama 可留空）'}
                className="px-3 py-2 bg-white border border-[#dfd8cb] rounded-lg"
              />
              <input
                value={form[role].model}
                onChange={(e) => setForm({ ...form, [role]: { ...form[role], model: e.target.value } })}
                placeholder={ROLE_LABELS[role].hint}
                className="px-3 py-2 bg-white border border-[#dfd8cb] rounded-lg"
              />
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold text-[#1f1d1a]">系统与个人设置</h1>
            <p className="text-xs text-[#6d665c] mt-0.5">
              SQLite 向量扩展 (`sqlite-vec`)：{state?.vec_available ? '已启用' : '未启用'}
              {state?.embedding_dim ? ` · 当前向量维度 ${state.embedding_dim}` : ''}
            </p>
          </div>
        </div>

        {notice && (
          <div className="text-xs px-4 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800">{notice}</div>
        )}

        {/* Admin: System Default LLM */}
        {user.role === 'admin' && state?.system_llm && (
          <form onSubmit={saveSysLlm} className="bg-white p-6 rounded-2xl border border-[#e6dfd3] space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-sm">
                <Shield className="w-4 h-4 text-[#2c357a]" /> 系统默认模型配置（管理员 · 全站共享）
              </div>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-[#2c357a] text-white text-xs font-medium">
                保存系统模型配置
              </button>
            </div>
            {renderRoleInputs(sysForm, setSysForm, state.system_llm)}
          </form>
        )}

        {/* Personal LLM Override */}
        {state && (
          <form onSubmit={saveUserLlm} className="bg-white p-6 rounded-2xl border border-[#e6dfd3] space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2 font-semibold text-sm">
                  <KeyRound className="w-4 h-4 text-[#2c357a]" /> 个人模型覆盖配置（选填）
                </div>
                <p className="text-xs text-[#7c7469] mt-0.5">留空字段会自动继承系统默认模型；填写后仅对你本人的调用生效。</p>
              </div>
              <button type="submit" className="px-4 py-1.5 rounded-lg bg-[#2c357a] text-white text-xs font-medium">
                保存个人覆盖
              </button>
            </div>
            {renderRoleInputs(userForm, setUserForm, state.user_llm_override)}
          </form>
        )}

        {/* Personal Tags Management */}
        <section className="bg-white p-6 rounded-2xl border border-[#e6dfd3] space-y-4">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <TagIcon className="w-4 h-4 text-[#2c357a]" /> 我的标签管理
          </div>
          <form onSubmit={addTag} className="flex gap-2">
            <input
              value={newTagName}
              onChange={(e) => setNewTagName(e.target.value)}
              placeholder="新建标签名（如 康德、分布式、精读）"
              className="flex-1 px-3 py-2 text-xs border border-[#dfd8cb] rounded-lg"
            />
            <input
              type="color"
              value={newTagColor}
              onChange={(e) => setNewTagColor(e.target.value)}
              className="w-10 h-9 border border-[#dfd8cb] rounded-lg p-1 bg-white"
            />
            <button type="submit" className="px-4 py-2 rounded-lg bg-[#2c357a] text-white text-xs font-medium flex items-center gap-1">
              <Plus className="w-3.5 h-3.5" /> 添加标签
            </button>
          </form>
          <div className="flex flex-wrap gap-2">
            {tags.map((t) => (
              <span
                key={t.id}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs border border-[#dfd8cb] bg-[#faf8f5]"
              >
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: t.color }} />
                #{t.name}
                <button onClick={() => deleteTag(t.id)} className="text-[#8a8275] hover:text-red-600">
                  <Trash2 className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        </section>

        {/* Admin User Management */}
        {user.role === 'admin' && (
          <section className="bg-white p-6 rounded-2xl border border-[#e6dfd3] space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-sm">
                <Users className="w-4 h-4 text-[#2c357a]" /> 多用户管理（管理员）
              </div>
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input type="checkbox" checked={allowReg} onChange={toggleReg} />
                允许新用户自主注册
              </label>
            </div>
            <form onSubmit={createUser} className="grid grid-cols-12 gap-2 text-xs">
              <input
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="新用户名"
                className="col-span-4 px-3 py-2 border border-[#dfd8cb] rounded-lg"
              />
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="初始密码（至少6位）"
                className="col-span-4 px-3 py-2 border border-[#dfd8cb] rounded-lg"
              />
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as any)}
                className="col-span-2 px-2 py-2 border border-[#dfd8cb] rounded-lg bg-white"
              >
                <option value="user">普通用户</option>
                <option value="admin">管理员</option>
              </select>
              <button type="submit" className="col-span-2 bg-[#2c357a] text-white rounded-lg font-medium">
                创建账号
              </button>
            </form>
            <div className="divide-y divide-[#f0eae0] border border-[#eee8dc] rounded-xl">
              {users.map((u) => (
                <div key={u.id} className="px-4 py-2.5 flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-[#1f1d1a]">{u.username}</span>
                    <span className={`px-2 py-0.5 rounded-full ${u.role === 'admin' ? 'bg-indigo-50 text-indigo-700' : 'bg-[#f3efe8] text-[#5c564d]'}`}>
                      {u.role === 'admin' ? '管理员' : '普通用户'}
                    </span>
                  </div>
                  {u.id !== user.id && (
                    <button onClick={() => deleteUser(u.id)} className="text-red-600 hover:underline">
                      删除
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
};
