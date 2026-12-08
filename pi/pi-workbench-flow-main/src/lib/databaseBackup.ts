import { db } from '../db'
import { DEFAULT_EXCHANGE_RATES } from './exchangeRate'
import { DEFAULT_CURRENCY_SETTINGS } from './currencySettings'
import type {
  CurrencySettings,
  ExchangeRateSettings,
  ImportTemplate,
  InventoryItem,
  OrderDemand,
  PIHeader,
  PILine,
  ProductMaster,
  SeaShipment,
  SeaShipmentLine,
  SupplierProductMapping,
  SkuAliasMapping,
} from '../types'

export const BACKUP_FORMAT = 'pi-workbench-flow-backup' as const
export const BACKUP_VERSION = 1

const ACTIVE_PI_KEY = 'pi-workbench-flow-activePiId'
const STATUS_SCOPE_KEY = 'pi-workbench-flow-statusScope'
const MANUAL_BINDINGS_KEY = 'pi-workbench-flow-manualBindings'
const EXCHANGE_SETTINGS_ID = 'default'
const CURRENCY_SETTINGS_ID = 'default'

export interface DatabaseBackupPreferences {
  activePiId: string | null
  statusScope: string | null
  manualBindings: Record<string, string>
}

export interface DatabaseBackupFile {
  format: typeof BACKUP_FORMAT
  version: number
  appVersion: string
  exportedAt: string
  preferences: DatabaseBackupPreferences
  data: {
    products: ProductMaster[]
    inventory: InventoryItem[]
    demands: OrderDemand[]
    piHeaders: PIHeader[]
    piLines: PILine[]
    seaShipments: SeaShipment[]
    seaShipmentLines: SeaShipmentLine[]
    mappings: SupplierProductMapping[]
    skuAliases?: SkuAliasMapping[]
    templates: ImportTemplate[]
    exchangeSettings: ExchangeRateSettings
    currencySettings: CurrencySettings
  }
  stats: {
    products: number
    inventory: number
    demands: number
    piHeaders: number
    piLines: number
    seaShipments: number
    seaShipmentLines: number
  }
}

export interface BackupSummary {
  exportedAt: string
  stats: DatabaseBackupFile['stats']
  savedPath?: string
  localBackupPath?: string
}

export type DatabaseImportMode = 'replace' | 'merge'

function loadManualBindingsRecord(): Record<string, string> {
  try {
    const raw = sessionStorage.getItem(MANUAL_BINDINGS_KEY)
    if (!raw) return {}
    return JSON.parse(raw) as Record<string, string>
  } catch {
    return {}
  }
}

export function validateBackupFile(data: unknown): asserts data is DatabaseBackupFile {
  if (!data || typeof data !== 'object') {
    throw new Error('备份文件格式无效')
  }
  const backup = data as Partial<DatabaseBackupFile>
  if (backup.format !== BACKUP_FORMAT) {
    throw new Error('不是 PI 工作台备份文件')
  }
  if (backup.version !== BACKUP_VERSION) {
    throw new Error(`不支持的备份版本：${backup.version ?? '未知'}`)
  }
  if (!backup.data || typeof backup.data !== 'object') {
    throw new Error('备份文件缺少数据内容')
  }
}

export async function collectDatabaseBackup(appVersion: string): Promise<DatabaseBackupFile> {
  const [
    products,
    inventory,
    demands,
    piHeaders,
    piLines,
    seaShipments,
    seaShipmentLines,
    mappings,
    skuAliases,
    templates,
    exchangeStored,
    currencyStored,
  ] = await Promise.all([
    db.products.toArray(),
    db.inventory.toArray(),
    db.demands.toArray(),
    db.piHeaders.toArray(),
    db.piLines.toArray(),
    db.seaShipments.toArray(),
    db.seaShipmentLines.toArray(),
    db.mappings.toArray(),
    db.skuAliases.toArray(),
    db.templates.toArray(),
    db.exchangeSettings.get(EXCHANGE_SETTINGS_ID),
    db.currencySettings.get(CURRENCY_SETTINGS_ID),
  ])

  const exchangeSettings = exchangeStored
    ? (({ id: _id, ...rest }) => rest)(exchangeStored)
    : DEFAULT_EXCHANGE_RATES
  const currencySettings = currencyStored
    ? (({ id: _id, ...rest }) => rest)(currencyStored)
    : DEFAULT_CURRENCY_SETTINGS

  const stats = {
    products: products.length,
    inventory: inventory.length,
    demands: demands.length,
    piHeaders: piHeaders.length,
    piLines: piLines.length,
    seaShipments: seaShipments.length,
    seaShipmentLines: seaShipmentLines.length,
  }

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    appVersion,
    exportedAt: new Date().toISOString(),
    preferences: {
      activePiId: sessionStorage.getItem(ACTIVE_PI_KEY),
      statusScope: sessionStorage.getItem(STATUS_SCOPE_KEY),
      manualBindings: loadManualBindingsRecord(),
    },
    data: {
      products,
      inventory,
      demands,
      piHeaders,
      piLines,
      seaShipments,
      seaShipmentLines,
      mappings,
      skuAliases,
      templates,
      exchangeSettings,
      currencySettings,
    },
    stats,
  }
}

export async function applyDatabaseBackup(backup: DatabaseBackupFile): Promise<void> {
  validateBackupFile(backup)
  await db.importBackup(backup.data)

  const { preferences } = backup
  if (preferences.activePiId) {
    sessionStorage.setItem(ACTIVE_PI_KEY, preferences.activePiId)
  } else {
    sessionStorage.removeItem(ACTIVE_PI_KEY)
  }
  if (preferences.statusScope) {
    sessionStorage.setItem(STATUS_SCOPE_KEY, preferences.statusScope)
  } else {
    sessionStorage.removeItem(STATUS_SCOPE_KEY)
  }
  sessionStorage.setItem(MANUAL_BINDINGS_KEY, JSON.stringify(preferences.manualBindings ?? {}))
}

/** 合并：按 ID 覆盖或新增，不删除云端独有记录，失败也不会清空表 */
export async function mergeDatabaseBackup(backup: DatabaseBackupFile): Promise<void> {
  validateBackupFile(backup)
  await db.mergeBackup(backup.data)
}

export function buildSyncPackageFileName(exportedAt: string): string {
  const stamp = exportedAt.slice(0, 19).replace(/[:T]/g, '-')
  return `PI工作台同步包_${stamp}.json`
}

/** 坚果云共享目录固定文件名，每次导出覆盖此文件 */
export const NUTSTORE_SYNC_PACKAGE_FILE_NAME = 'PI工作台同步包_最新.json'

export function serializeBackup(backup: DatabaseBackupFile): string {
  return JSON.stringify(backup, null, 2)
}

export function downloadBackupJson(backup: DatabaseBackupFile): void {
  const blob = new Blob([serializeBackup(backup)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = buildSyncPackageFileName(backup.exportedAt)
  anchor.click()
  URL.revokeObjectURL(url)
}

export async function readBackupFromFile(file: File): Promise<DatabaseBackupFile> {
  const text = await file.text()
  return parseBackupJson(text)
}

export function parseBackupJson(text: string): DatabaseBackupFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('备份文件不是有效的 JSON')
  }
  validateBackupFile(parsed)
  return parsed
}

export function formatBackupStats(stats: DatabaseBackupFile['stats']): string {
  return `产品 ${stats.products} · 需求 ${stats.demands} · PI ${stats.piHeaders}（${stats.piLines} 行）· 海运 ${stats.seaShipments} 柜`
}
