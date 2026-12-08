import { useEffect, useState } from 'react'
import { Plus, Shield, Trash2 } from 'lucide-react'
import { useWorkbenchRole } from '../context/WorkbenchRoleContext'
import { createAccount, deleteAccount, listAccounts, updateAccount, type WorkbenchAccount } from '../lib/accounts'
import { WORKBENCH_ROLE_LABELS, type WorkbenchRole } from '../lib/workbenchRole'
import { Btn } from './DataCard'

const ROLE_OPTIONS: WorkbenchRole[] = ['admin', 'domestic', 'overseas']

const emptyForm = {
  email: '',
  username: '',
  displayName: '',
  role: 'domestic' as WorkbenchRole,
  password: '',
}

export function WorkbenchAccountPanel() {
  const { session, isSuperAdmin } = useWorkbenchRole()
  const [accounts, setAccounts] = useState<WorkbenchAccount[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState(emptyForm)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const editingSuper = Boolean(editingId && accounts.some((account) => account.id === editingId && account.isSuperAdmin))

  const loadAccounts = async () => {
    setAccounts(await listAccounts())
  }

  useEffect(() => {
    if (!isSuperAdmin) return
    void loadAccounts().catch((err) => {
      setAccounts([])
      setError(err instanceof Error ? err.message : '读取账号失败')
    })
  }, [isSuperAdmin])

  const resetForm = () => {
    setEditingId(null)
    setForm(emptyForm)
    setError('')
  }

  const startEdit = (account: WorkbenchAccount) => {
    setEditingId(account.id)
    setForm({
      email: account.email,
      username: account.username,
      displayName: account.displayName,
      role: account.role,
      password: '',
    })
    setError('')
  }

  const handleSave = async () => {
    setBusy(true)
    setError('')
    try {
      if (editingId) {
        await updateAccount({
          id: editingId,
          displayName: form.displayName,
          role: form.role,
          password: form.password || undefined,
        })
      } else {
        await createAccount({
          email: form.email,
          username: form.username,
          displayName: form.displayName,
          role: form.role,
          password: form.password,
        })
      }
      await loadAccounts()
      resetForm()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存账号失败')
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (account: WorkbenchAccount) => {
    if (!window.confirm(`确定删除账号「${account.username}」吗？`)) return
    setBusy(true)
    setError('')
    try {
      await deleteAccount(account.id)
      await loadAccounts()
      if (editingId === account.id) resetForm()
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除账号失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-violet-200 bg-violet-50/70 px-4 py-3 text-sm leading-relaxed text-violet-950">
        <div className="mb-1 flex items-center gap-2 font-medium">
          <Shield size={16} />
          工作台账号与权限
        </div>
        {session ? (
          <p>
            当前登录：<strong>{session.displayName}</strong>（{session.email}）·{' '}
            {session.isSuperAdmin ? '终极管理员' : WORKBENCH_ROLE_LABELS[session.role]}。
          </p>
        ) : null}
        <p className="mt-1">
          国内同事可编辑 PI 管理与海运出运；海外同事可编辑下单需求；其余模块只读。角色由数据库策略强制执行，不依赖本机密码文件。
        </p>
      </div>

      {!isSuperAdmin ? (
        <p className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600">
          仅终极管理员可维护账号、角色和清空数据。首位完成认领的账号是唯一的终极管理员。
        </p>
      ) : (
        <>
          <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-4">
            <h4 className="mb-3 text-sm font-semibold text-slate-800">
              {editingId ? `编辑账号 · ${form.username}` : '新增账号'}
            </h4>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm">
                <span className="mb-1 block text-slate-600">邮箱（登录用）</span>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm((prev) => ({ ...prev, email: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  disabled={busy || Boolean(editingId)}
                />
              </label>
              <label className="text-sm">
                <span className="mb-1 block text-slate-600">用户名</span>
                <input
                  value={form.username}
                  onChange={(e) => setForm((prev) => ({ ...prev, username: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  disabled={busy || Boolean(editingId)}
                />
              </label>
              <label className="text-sm">
                <span className="mb-1 block text-slate-600">显示名称</span>
                <input
                  value={form.displayName}
                  onChange={(e) => setForm((prev) => ({ ...prev, displayName: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  disabled={busy}
                />
              </label>
              <label className="text-sm">
                <span className="mb-1 block text-slate-600">身份权限</span>
                <select
                  value={form.role}
                  onChange={(e) => setForm((prev) => ({ ...prev, role: e.target.value as WorkbenchRole }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  disabled={busy || editingSuper}
                >
                  {ROLE_OPTIONS.map((role) => (
                    <option key={role} value={role}>
                      {WORKBENCH_ROLE_LABELS[role]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm sm:col-span-2">
                <span className="mb-1 block text-slate-600">
                  {editingId ? '新密码（留空则不修改）' : '登录密码'}
                </span>
                <input
                  type="password"
                  value={form.password}
                  onChange={(e) => setForm((prev) => ({ ...prev, password: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  disabled={busy}
                />
              </label>
            </div>
            {error ? <p className="mt-2 text-sm text-red-600">{error}</p> : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <Btn onClick={() => void handleSave()} disabled={busy}>
                <Plus size={14} />
                {editingId ? '保存修改' : '添加账号'}
              </Btn>
              {editingId ? (
                <Btn variant="secondary" onClick={resetForm} disabled={busy}>
                  取消编辑
                </Btn>
              ) : null}
            </div>
          </div>

          <div className="overflow-hidden rounded-lg border border-slate-200">
            <table className="min-w-full text-sm">
              <thead className="bg-slate-50 text-left text-slate-600">
                <tr>
                  <th className="px-3 py-2 font-medium">邮箱</th>
                  <th className="px-3 py-2 font-medium">用户名</th>
                  <th className="px-3 py-2 font-medium">显示名称</th>
                  <th className="px-3 py-2 font-medium">权限</th>
                  <th className="px-3 py-2 font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((account) => (
                  <tr key={account.id} className="border-t border-slate-100">
                    <td className="px-3 py-2">{account.email}</td>
                    <td className="px-3 py-2 font-medium">{account.username}</td>
                    <td className="px-3 py-2">{account.displayName}</td>
                    <td className="px-3 py-2">
                      {account.isSuperAdmin ? '终极管理员' : WORKBENCH_ROLE_LABELS[account.role]}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className="text-indigo-600 hover:underline"
                          onClick={() => startEdit(account)}
                          disabled={busy}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 text-red-600 hover:underline disabled:opacity-50"
                          onClick={() => void handleDelete(account)}
                          disabled={busy || account.id === session?.userId || account.isSuperAdmin}
                          title={
                            account.isSuperAdmin
                              ? '不能删除终极管理员'
                              : account.id === session?.userId
                                ? '不能删除当前登录账号'
                                : undefined
                          }
                        >
                          <Trash2 size={14} />
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {accounts.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-slate-500">暂无账号，请在上方添加。</p>
            ) : null}
          </div>
        </>
      )}
    </div>
  )
}
