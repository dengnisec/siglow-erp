import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { PiProcessStepId } from '../components/PiProcessNav'
import { getSupabase, supabaseConfigError } from '../lib/supabaseClient'
import {
  WORKBENCH_ROLE_LABELS,
  canEditStep as checkEditStep,
  canEditSystemConfig as checkEditSystemConfig,
  type WorkbenchRole,
} from '../lib/workbenchRole'

export interface WorkbenchAuthSession {
  userId: string
  email: string
  username: string
  displayName: string
  role: WorkbenchRole
  isSuperAdmin: boolean
}

interface WorkbenchRoleContextValue {
  ready: boolean
  configError: string | null
  session: WorkbenchAuthSession | null
  role: WorkbenchRole
  username: string
  displayName: string
  roleLabel: string
  canEditStep: (step: PiProcessStepId) => boolean
  canEditSystemConfig: boolean
  isSuperAdmin: boolean
  login: (email: string, password: string) => Promise<void>
  logout: () => Promise<void>
  refreshSession: () => Promise<void>
}

const WorkbenchRoleContext = createContext<WorkbenchRoleContextValue | null>(null)

const ROLES = new Set<WorkbenchRole>(['admin', 'domestic', 'overseas'])

function translateAuthError(message: string): string {
  if (/invalid login credentials/i.test(message)) return '邮箱或密码错误'
  if (/email not confirmed/i.test(message)) return '邮箱尚未确认'
  return message
}

async function readProfile(userId: string, email: string): Promise<WorkbenchAuthSession | null> {
  const { data, error } = await getSupabase()
    .from('profiles')
    .select('username, display_name, role, is_super_admin')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data || !ROLES.has(data.role as WorkbenchRole)) return null
  return {
    userId,
    email,
    username: String(data.username ?? ''),
    displayName: String(data.display_name ?? ''),
    role: data.role as WorkbenchRole,
    isSuperAdmin: Boolean(data.is_super_admin),
  }
}

export function WorkbenchRoleProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false)
  const [session, setSession] = useState<WorkbenchAuthSession | null>(null)
  const configError = supabaseConfigError()

  const refreshSession = useCallback(async () => {
    if (configError) {
      setSession(null)
      setReady(true)
      return
    }
    const { data, error } = await getSupabase().auth.getSession()
    if (error) throw new Error(error.message)
    const user = data.session?.user
    if (!user) {
      setSession(null)
      setReady(true)
      return
    }
    const profile = await readProfile(user.id, user.email ?? '')
    setSession(profile)
    setReady(true)
  }, [configError])

  useEffect(() => {
    if (configError) {
      setReady(true)
      return
    }
    const { data } = getSupabase().auth.onAuthStateChange((_event, next) => {
      if (!next?.user) {
        setSession(null)
        setReady(true)
        return
      }
      void readProfile(next.user.id, next.user.email ?? '')
        .then((profile) => {
          setSession(profile)
          setReady(true)
        })
        .catch(() => {
          setSession(null)
          setReady(true)
        })
    })
    void refreshSession().catch(() => {
      setSession(null)
      setReady(true)
    })
    return () => {
      data.subscription.unsubscribe()
    }
  }, [configError, refreshSession])

  const login = useCallback(async (email: string, password: string) => {
    if (configError) throw new Error(configError)
    const { data, error } = await getSupabase().auth.signInWithPassword({
      email: email.trim(),
      password,
    })
    if (error) throw new Error(translateAuthError(error.message))
    const user = data.user
    if (!user) throw new Error('登录失败')

    let profile = await readProfile(user.id, user.email ?? email.trim())
    if (!profile) {
      const { data: hasAdmin, error: hasError } = await getSupabase().rpc('has_admin')
      if (hasError) throw new Error(hasError.message)
      if (!hasAdmin) {
        const { error: claimError } = await getSupabase().rpc('claim_first_admin')
        if (claimError) throw new Error(claimError.message)
        profile = await readProfile(user.id, user.email ?? email.trim())
      }
    }
    if (!profile) {
      await getSupabase().auth.signOut()
      throw new Error('账号尚未分配角色，请联系管理员在系统设置中授权')
    }
    setSession(profile)
  }, [configError])

  const logout = useCallback(async () => {
    if (!configError) await getSupabase().auth.signOut()
    setSession(null)
  }, [configError])

  const value = useMemo<WorkbenchRoleContextValue>(
    () => ({
      ready,
      configError,
      session,
      role: session?.role ?? 'domestic',
      username: session?.username ?? '',
      displayName: session?.displayName ?? '',
      roleLabel: session ? WORKBENCH_ROLE_LABELS[session.role] : '',
      canEditStep: (step) => (session ? checkEditStep(session.role, step) : false),
      canEditSystemConfig: session ? checkEditSystemConfig(session.role) : false,
      isSuperAdmin: session?.isSuperAdmin ?? false,
      login,
      logout,
      refreshSession,
    }),
    [ready, configError, session, login, logout, refreshSession],
  )

  return <WorkbenchRoleContext.Provider value={value}>{children}</WorkbenchRoleContext.Provider>
}

export function useWorkbenchRole(): WorkbenchRoleContextValue {
  const context = useContext(WorkbenchRoleContext)
  if (!context) {
    throw new Error('useWorkbenchRole must be used within WorkbenchRoleProvider')
  }
  return context
}
