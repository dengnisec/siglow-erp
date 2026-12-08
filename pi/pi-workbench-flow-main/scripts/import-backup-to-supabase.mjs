/**
 * One-time import of a PI workbench backup or Nutstore sync snapshot into Supabase.
 *
 *   node scripts/import-backup-to-supabase.mjs backup.json
 *   node scripts/import-backup-to-supabase.mjs --merge backup.json
 *
 * Requires SUPABASE_URL (or VITE_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY.
 * Default mode replaces business rows inside one server transaction (import_backup).
 * --merge upserts and does not delete rows that are absent from the file.
 */
import fs from 'fs'
import path from 'path'
import { createClient } from '@supabase/supabase-js'

const TABLE_KEYS = [
  'products',
  'inventory',
  'demands',
  'piHeaders',
  'piLines',
  'seaShipments',
  'seaShipmentLines',
  'mappings',
  'skuAliases',
  'templates',
  'exchangeSettings',
  'currencySettings',
]

function loadEnvFile(file) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue
    if (process.env[key]) continue
    let value = trimmed.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    process.env[key] = value
  }
}

function unwrapRecord(row) {
  if (row && typeof row === 'object' && 'value' in row && 'id' in row) return row.value
  return row
}

function toBackupData(parsed) {
  if (parsed?.format === 'pi-workbench-flow-backup') {
    if (!parsed.data || typeof parsed.data !== 'object') {
      throw new Error('备份文件缺少 data')
    }
    return parsed.data
  }

  if (parsed?.format === 'pi-workbench-flow-sync') {
    const tables = parsed.tables
    if (!tables || typeof tables !== 'object') throw new Error('同步快照缺少 tables')
    const data = {}
    for (const key of TABLE_KEYS) {
      const rows = tables[key]
      if (key === 'exchangeSettings' || key === 'currencySettings') {
        const first = Array.isArray(rows) ? rows[0] : rows
        data[key] = first ? unwrapRecord(first) : null
        continue
      }
      data[key] = Array.isArray(rows) ? rows.map(unwrapRecord) : []
    }
    return data
  }

  if (parsed && typeof parsed === 'object' && (Array.isArray(parsed.products) || Array.isArray(parsed.piHeaders))) {
    return parsed
  }

  throw new Error('无法识别的 JSON：需要 pi-workbench-flow-backup 或 pi-workbench-flow-sync')
}

function readArgs(argv) {
  const merge = argv.includes('--merge')
  const file = argv.find((arg) => arg !== '--merge' && !arg.startsWith('-'))
  if (!file) {
    throw new Error('用法: node scripts/import-backup-to-supabase.mjs [--merge] <backup.json>')
  }
  return { merge, file }
}

async function main() {
  loadEnvFile(path.join(process.cwd(), '.env'))
  const { merge, file } = readArgs(process.argv.slice(2))
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    throw new Error('请在环境变量或 .env 中设置 SUPABASE_URL（或 VITE_SUPABASE_URL）和 SUPABASE_SERVICE_ROLE_KEY')
  }

  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  const data = toBackupData(parsed)
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  const rpc = merge ? 'merge_backup' : 'import_backup'
  const { error } = await client.rpc(rpc, { p_data: data })
  if (error) throw new Error(error.message)

  const counts = TABLE_KEYS.map((name) => {
    const value = data[name]
    const count = Array.isArray(value) ? value.length : value ? 1 : 0
    return `${name}=${count}`
  }).join(' ')
  console.log(`${rpc} 完成 ${path.resolve(file)}`)
  console.log(counts)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
