import test from 'node:test'
import assert from 'node:assert/strict'

import { buildMergePlan } from '../src/sync/mergePlan.ts'
import type { SyncRecord, SyncSnapshot, SyncTableName } from '../src/sync/types.ts'

const tableNames: SyncTableName[] = [
  'products', 'inventory', 'demands', 'piHeaders', 'piLines', 'seaShipments',
  'seaShipmentLines', 'mappings', 'skuAliases', 'templates', 'exchangeSettings',
  'currencySettings',
]

function tables(products: SyncRecord[] = []): Record<SyncTableName, SyncRecord[]> {
  return Object.fromEntries(tableNames.map((name) => [name, name === 'products' ? products : []])) as Record<SyncTableName, SyncRecord[]>
}

function snapshot(products: SyncRecord[], revision = 2): SyncSnapshot {
  return {
    format: 'pi-workbench-flow-sync', version: 1, workspaceId: 'workspace',
    deviceId: 'remote', author: 'Remote', revision, createdAt: '2026-06-22T00:00:00Z',
    tables: tables(products), deletionLogs: [],
  }
}

const record = (id: string, hash: string): SyncRecord => ({ id, hash, value: { id, hash } })

test('first contact adds a remote-only record', () => {
  const plan = buildMergePlan({ remote: snapshot([record('a', 'remote')]), localTables: tables(), localDeletedKeys: new Set() })

  assert.deepEqual(plan.additions.map(({ table, id }) => [table, id]), [['products', 'a']])
  assert.equal(plan.nextBaseline.hashes['products:a'], 'remote')
})

test('identical local and remote records need no action', () => {
  const plan = buildMergePlan({ remote: snapshot([record('a', 'same')]), localTables: tables([record('a', 'same')]), localDeletedKeys: new Set() })

  assert.deepEqual(plan, { additions: [], remoteUpdates: [], conflicts: [], ignored: [], nextBaseline: { revision: 2, hashes: { 'products:a': 'same' } } })
})

test('remote-only change becomes an automatic update', () => {
  const plan = buildMergePlan({
    remote: snapshot([record('a', 'remote-new')]), localTables: tables([record('a', 'old')]),
    previousBaseline: { revision: 1, hashes: { 'products:a': 'old' } }, localDeletedKeys: new Set(),
  })

  assert.deepEqual(plan.remoteUpdates.map(({ id }) => id), ['a'])
})

test('local-only change is ignored when remote did not change', () => {
  const plan = buildMergePlan({
    remote: snapshot([record('a', 'old')]), localTables: tables([record('a', 'local-new')]),
    previousBaseline: { revision: 1, hashes: { 'products:a': 'old' } }, localDeletedKeys: new Set(),
  })

  assert.deepEqual(plan.ignored.map(({ id }) => id), ['a'])
})

test('different local and remote changes create a conflict', () => {
  const plan = buildMergePlan({
    remote: snapshot([record('a', 'remote-new')]), localTables: tables([record('a', 'local-new')]),
    previousBaseline: { revision: 1, hashes: { 'products:a': 'old' } }, localDeletedKeys: new Set(),
  })

  assert.equal(plan.conflicts.length, 1)
  assert.equal(plan.conflicts[0].localHash, 'local-new')
  assert.equal(plan.conflicts[0].remoteHash, 'remote-new')
})

test('first contact with the same id and different content creates a conflict', () => {
  const plan = buildMergePlan({ remote: snapshot([record('a', 'remote')]), localTables: tables([record('a', 'local')]), localDeletedKeys: new Set() })

  assert.equal(plan.conflicts.length, 1)
})

test('a local tombstone ignores the remote record', () => {
  const plan = buildMergePlan({ remote: snapshot([record('a', 'remote')]), localTables: tables(), localDeletedKeys: new Set(['products:a']) })

  assert.deepEqual(plan.ignored.map(({ id }) => id), ['a'])
})

test('missing remote records never delete local records and baseline advances', () => {
  const plan = buildMergePlan({
    remote: snapshot([], 3), localTables: tables([record('a', 'local')]),
    previousBaseline: { revision: 2, hashes: { 'products:a': 'old' } }, localDeletedKeys: new Set(),
  })

  assert.deepEqual(plan, { additions: [], remoteUpdates: [], conflicts: [], ignored: [], nextBaseline: { revision: 3, hashes: {} } })
})
