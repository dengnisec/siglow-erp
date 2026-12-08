import { useState } from 'react'
import { Download, Loader2, LogIn, RefreshCw } from 'lucide-react'
import logoMark from '../assets/logo-mark.png'
import { useAppUpdateContext } from '../context/AppUpdateContext'
import { useWorkbenchRole } from '../context/WorkbenchRoleContext'

function LoginUpdateNotice() {
  const {
    checking,
    result,
    hasUpdate,
    isUpdating,
    installState,
    runCheck,
    downloadUpdate,
    isDesktop,
  } = useAppUpdateContext()

  if (!isDesktop) return null

  const statusText =
    installState.phase === 'resolving'
      ? '准备下载…'
      : installState.phase === 'downloading'
        ? installState.percent != null
          ? `下载中 ${installState.percent}%`
          : '下载中…'
        : installState.phase === 'installing'
          ? '正在安装，即将重启…'
          : null

  return (
    <div className="mb-4 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium text-slate-800">当前版本 v{__APP_VERSION__}</p>
          {isUpdating && result ? (
            <p className="mt-1 text-sky-800">
              正在更新到 v{result.latestVersion}
              {statusText ? ` · ${statusText}` : ''}
            </p>
          ) : hasUpdate && result ? (
            <p className="mt-1 text-amber-800">
              发现新版本 v{result.latestVersion}，登录前即可更新
            </p>
          ) : checking ? (
            <p className="mt-1 text-slate-500">正在检查更新…</p>
          ) : result?.error ? (
            <p className="mt-1 text-red-700">{result.error}</p>
          ) : (
            <p className="mt-1 text-slate-500">已是最新版本，或可手动检查</p>
          )}
          {installState.phase === 'error' && installState.error ? (
            <p className="mt-1 text-red-700">{installState.error}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-col gap-2">
          {hasUpdate && result?.downloadUrl ? (
            <button
              type="button"
              onClick={() => void downloadUpdate()}
              disabled={isUpdating}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-60"
            >
              {isUpdating ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {isUpdating ? '更新中' : '立即更新'}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void runCheck()}
            disabled={checking || isUpdating}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-60"
          >
            <RefreshCw size={14} className={checking ? 'animate-spin' : ''} />
            {checking ? '检查中' : '检查更新'}
          </button>
        </div>
      </div>
    </div>
  )
}

function AuthShell({
  title,
  subtitle,
  children,
}: {
  title: string
  subtitle: string
  children: React.ReactNode
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-100 p-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-lg">
        <div className="mb-6 flex items-center gap-3">
          <img src={logoMark} alt="" className="h-12 w-12 object-contain" />
          <div>
            <h1 className="text-xl font-semibold text-slate-800">PI 流程工作台</h1>
            <p className="text-sm text-slate-500">{subtitle}</p>
          </div>
        </div>
        <LoginUpdateNotice />
        <h2 className="mb-4 text-lg font-semibold text-slate-800">{title}</h2>
        {children}
      </div>
    </div>
  )
}

function LoginForm() {
  const { login } = useWorkbenchRole()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await login(email, password)
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthShell title="账号登录" subtitle="使用管理员分配的邮箱与密码">
      <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
        <label className="block text-sm">
          <span className="mb-1 block text-slate-600">邮箱</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2"
            autoComplete="username"
            required
          />
        </label>
        <label className="block text-sm">
          <span className="mb-1 block text-slate-600">密码</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2"
            autoComplete="current-password"
            required
          />
        </label>
        {error ? <p className="text-sm text-red-600">{error}</p> : null}
        <button
          type="submit"
          disabled={busy}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
        >
          <LogIn size={16} />
          {busy ? '登录中…' : '登录'}
        </button>
      </form>
      <p className="mt-4 text-xs leading-relaxed text-slate-500">
        数据保存在 Supabase，同事的修改会自动出现。若还没有终极管理员，请先在 Supabase 控制台创建用户，再用该邮箱登录，系统会把该账号设为唯一的终极管理员。
      </p>
    </AuthShell>
  )
}

export function LoginGate({ children }: { children: React.ReactNode }) {
  const { ready, session, configError } = useWorkbenchRole()

  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100 text-slate-500">
        正在加载登录状态…
      </div>
    )
  }

  if (configError) {
    return (
      <AuthShell title="尚未配置云端数据库" subtitle="需要 Supabase 地址和 anon key">
        <p className="text-sm leading-relaxed text-slate-600">{configError}</p>
      </AuthShell>
    )
  }

  if (!session) return <LoginForm />
  return children
}
