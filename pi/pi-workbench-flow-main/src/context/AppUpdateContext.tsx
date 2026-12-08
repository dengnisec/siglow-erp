import { createContext, useContext, type ReactNode } from 'react'
import { useAppUpdateCheck } from '../hooks/useAppUpdateCheck'

type AppUpdateContextValue = ReturnType<typeof useAppUpdateCheck>

const AppUpdateContext = createContext<AppUpdateContextValue | null>(null)

export function AppUpdateProvider({ children }: { children: ReactNode }) {
  const value = useAppUpdateCheck({ checkOnMount: true })
  return <AppUpdateContext.Provider value={value}>{children}</AppUpdateContext.Provider>
}

export function useAppUpdateContext(): AppUpdateContextValue {
  const ctx = useContext(AppUpdateContext)
  if (!ctx) {
    throw new Error('useAppUpdateContext must be used within AppUpdateProvider')
  }
  return ctx
}

export function useOptionalAppUpdateContext(): AppUpdateContextValue | null {
  return useContext(AppUpdateContext)
}
