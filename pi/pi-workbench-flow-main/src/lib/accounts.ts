import type { WorkbenchRole } from './workbenchRole'
import { getSupabase } from './supabaseClient'

export interface WorkbenchAccount {
  id: string
  email: string
  username: string
  displayName: string
  role: WorkbenchRole
  isSuperAdmin?: boolean
}

function raise(error: { message: string } | null): void {
  if (error) throw new Error(error.message)
}

export async function listAccounts(): Promise<WorkbenchAccount[]> {
  const { data, error } = await getSupabase().rpc('list_accounts')
  raise(error)
  return (data ?? []) as WorkbenchAccount[]
}

export async function createAccount(input: {
  email: string
  password: string
  username: string
  displayName: string
  role: WorkbenchRole
}): Promise<void> {
  const { error } = await getSupabase().rpc('admin_create_user', {
    p_email: input.email.trim(),
    p_password: input.password,
    p_username: input.username.trim().toLowerCase(),
    p_display_name: input.displayName.trim(),
    p_role: input.role,
  })
  raise(error)
}

export async function updateAccount(input: {
  id: string
  displayName: string
  role: WorkbenchRole
  password?: string
}): Promise<void> {
  const { error } = await getSupabase().rpc('admin_update_user', {
    p_id: input.id,
    p_display_name: input.displayName.trim(),
    p_role: input.role,
    p_password: input.password?.trim() ? input.password : null,
  })
  raise(error)
}

export async function deleteAccount(id: string): Promise<void> {
  const { error } = await getSupabase().rpc('admin_delete_user', { p_id: id })
  raise(error)
}
