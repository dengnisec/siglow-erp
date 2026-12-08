import type {
  MergePlan,
  SourceBaseline,
  SyncConflict,
  SyncRecord,
  SyncRecordRef,
  SyncSnapshot,
  SyncTableName,
} from './types.ts'

export type { MergePlan, SourceBaseline, SyncRecordRef } from './types.ts'

export function buildMergePlan(input: {
  remote: SyncSnapshot
  localTables: Record<SyncTableName, SyncRecord[]>
  previousBaseline?: SourceBaseline
  localDeletedKeys: ReadonlySet<string>
}): MergePlan {
  const additions: SyncRecordRef[] = []
  const remoteUpdates: SyncRecordRef[] = []
  const conflicts: SyncConflict[] = []
  const ignored: SyncRecordRef[] = []
  const hashes: Record<string, string> = {}

  for (const [table, remoteRecords] of Object.entries(input.remote.tables) as [SyncTableName, SyncRecord[]][]) {
    const localById = new Map(input.localTables[table].map((record) => [record.id, record]))
    for (const remoteRecord of remoteRecords) {
      const key = `${table}:${remoteRecord.id}`
      hashes[key] = remoteRecord.hash
      const reference = { table, id: remoteRecord.id, record: remoteRecord }

      if (input.localDeletedKeys.has(key)) {
        ignored.push(reference)
        continue
      }

      const localRecord = localById.get(remoteRecord.id)
      if (!localRecord) {
        additions.push(reference)
        continue
      }
      if (localRecord.hash === remoteRecord.hash) continue

      const baselineHash = input.previousBaseline?.hashes[key]
      if (baselineHash === undefined) {
        conflicts.push(toConflict(table, localRecord, remoteRecord))
      } else if (remoteRecord.hash === baselineHash) {
        ignored.push(reference)
      } else if (localRecord.hash === baselineHash) {
        remoteUpdates.push(reference)
      } else {
        conflicts.push(toConflict(table, localRecord, remoteRecord))
      }
    }
  }

  return {
    additions,
    remoteUpdates,
    conflicts,
    ignored,
    nextBaseline: { revision: input.remote.revision, hashes },
  }
}

function toConflict(table: SyncTableName, local: SyncRecord, remote: SyncRecord): SyncConflict {
  return {
    table,
    id: remote.id,
    localValue: local.value,
    remoteValue: remote.value,
    localHash: local.hash,
    remoteHash: remote.hash,
  }
}
