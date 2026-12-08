import { createClient, type SupabaseClient } from '@supabase/supabase-js'

let client: SupabaseClient | null = null

export function supabaseConfigError(): string | null {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim()
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim()
  if (!url || !key) {
    return '缺少 VITE_SUPABASE_URL 或 VITE_SUPABASE_ANON_KEY。请复制 .env.example 为 .env 后填写 anon key。'
  }
  return null
}

export function getSupabase(): SupabaseClient {
  const configError = supabaseConfigError()
  if (configError) throw new Error(configError)
  if (!client) {
    client = createClient(
      import.meta.env.VITE_SUPABASE_URL.trim(),
      import.meta.env.VITE_SUPABASE_ANON_KEY.trim(),
      {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
      },
    )
  }
  return client
}
