export type SyncTableName =
  | 'products'
  | 'inventory'
  | 'demands'
  | 'piHeaders'
  | 'piLines'
  | 'seaShipments'
  | 'seaShipmentLines'
  | 'mappings'
  | 'skuAliases'
  | 'templates'
  | 'exchangeSettings'
  | 'currencySettings'

export interface SyncRecord {
  id: string
  value: unknown
  hash: string
}

export interface SyncSnapshot {
  format: 'pi-workbench-flow-sync'
  version: 1
  workspaceId: string
  deviceId: string
  author: string
  revision: number
  createdAt: string
  tables: Record<SyncTableName, SyncRecord[]>
  deletionLogs: unknown[]
}

export interface SyncConflict {
  table: SyncTableName
  id: string
  localValue: unknown
  remoteValue: unknown
  localHash: string
  remoteHash: string
}

export interface SourceBaseline {
  revision: number
  hashes: Record<string, string>
}

export interface SyncRecordRef {
  table: SyncTableName
  id: string
  record: SyncRecord
}

export interface MergePlan {
  additions: SyncRecordRef[]
  remoteUpdates: SyncRecordRef[]
  conflicts: SyncConflict[]
  ignored: SyncRecordRef[]
  nextBaseline: SourceBaseline
}
