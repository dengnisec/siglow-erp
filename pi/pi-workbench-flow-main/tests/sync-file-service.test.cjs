const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const { SyncFileService, atomicWriteJson, withFileLock } = require('../electron/syncFileService.cjs')

async function fixture(options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-sync-'))
  const userDataPath = path.join(root, 'user')
  const folderPath = path.join(root, 'shared')
  await fs.mkdir(folderPath, { recursive: true })
  const service = new SyncFileService({ userDataPath, pollIntervalMs: 20, debounceMs: 10, ...options })
  return { root, userDataPath, folderPath, service }
}

async function removeFixture(value) {
  value.service.stopWatcher()
  await fs.rm(value.root, { recursive: true, force: true })
}

async function waitFor(predicate, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('condition timed out')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function snapshot(workspaceId, deviceId, revision) {
  return {
    format: 'pi-workbench-flow-sync', version: 1, workspaceId, deviceId,
    author: 'Peer', revision, createdAt: new Date().toISOString(), tables: {}, deletionLogs: [],
  }
}

test('settings and state use validated defaults and persist normalized values', async () => {
  const f = await fixture()
  try {
    const defaults = await f.service.getSettings()
    assert.equal(defaults.folderPath, '')
    assert.match(defaults.deviceId, /^[0-9a-f-]{36}$/i)
    assert.equal(defaults.scanIntervalSeconds, 30)

    const saved = await f.service.saveSettings({
      folderPath: f.folderPath, deviceId: defaults.deviceId, author: '  Alice  ', scanIntervalSeconds: 1,
    })
    assert.deepEqual(saved, { folderPath: f.folderPath, deviceId: defaults.deviceId, author: 'Alice', scanIntervalSeconds: 5 })
    assert.deepEqual(await f.service.getState(), {
      ownRevision: 0, processedRevisions: {}, baselines: {}, localDeletedKeys: [], lastMergedAt: null,
    })
    await assert.rejects(f.service.saveSettings({ deviceId: '../outside' }), /settings/i)
    await assert.rejects(f.service.saveSettings({ deviceId: '' }), /settings/i)
    await assert.rejects(f.service.saveSettings({ extra: true }), /settings/i)
    await assert.rejects(f.service.updateState({ ownRevision: -1 }), /state/i)
    await assert.rejects(f.service.updateState({ extra: true }), /state/i)
    await assert.rejects(f.service.updateState({ localDeletedKeys: [1] }), /state/i)
    await assert.rejects(f.service.updateState({ processedRevisions: { peer: -1 } }), /state/i)
    await assert.rejects(f.service.updateState({ baselines: { peer: { revision: 1, hashes: { key: 2 } } } }), /state/i)
  } finally { await removeFixture(f) }
})

test('malformed settings JSON is rejected strictly', async () => {
  const f = await fixture()
  try {
    await fs.mkdir(path.join(f.userDataPath, 'sync'), { recursive: true })
    await fs.writeFile(path.join(f.userDataPath, 'sync', 'settings.json'), '{bad')
    await assert.rejects(f.service.getSettings(), /settings.*JSON/i)
  } finally { await removeFixture(f) }
})

test('atomicWriteJson preserves old file and removes temp file when replacement fails', async () => {
  const f = await fixture()
  try {
    const target = path.join(f.root, 'value.json')
    await fs.writeFile(target, '{"old":true}')
    const failingFs = { ...fs, rename: async () => { throw new Error('rename failed') } }
    await assert.rejects(atomicWriteJson(target, { old: false }, failingFs), /rename failed/)
    assert.equal(await fs.readFile(target, 'utf8'), '{"old":true}')
    assert.deepEqual((await fs.readdir(f.root)).filter((name) => name.includes('.tmp-')), [])
  } finally { await removeFixture(f) }
})

test('workspace password create, join, verify and revision-checked change', async () => {
  const f = await fixture()
  try {
    await f.service.saveSettings({ folderPath: f.folderPath, author: 'Alice', scanIntervalSeconds: 30 })
    const created = await f.service.createWorkspace('secret')
    assert.equal(created.configRevision, 1)
    assert.equal(await f.service.verifyPassword('secret'), true)
    assert.equal(await f.service.joinWorkspace('wrong'), false)
    const joined = await f.service.joinWorkspace('secret')
    assert.equal(joined.workspaceId, created.workspaceId)
    assert.equal('passwordRecord' in joined, false)
    await assert.rejects(f.service.createWorkspace('again'), /already exists/i)
    await assert.rejects(f.service.changePassword('wrong', 'new', 1), /password/i)
    await assert.rejects(f.service.changePassword('secret', 'new', 0), /revision/i)
    const changed = await f.service.changePassword('secret', 'new', 1)
    assert.equal(changed.configRevision, 2)
    assert.equal('passwordRecord' in created, false)
    assert.equal('passwordRecord' in changed, false)
    assert.equal(await f.service.verifyPassword('new'), true)
  } finally { await removeFixture(f) }
})

test('workspace creation and password changes serialize config compare-and-swap', async () => {
  const f = await fixture()
  try {
    await f.service.saveSettings({ folderPath: f.folderPath, author: '', scanIntervalSeconds: 30 })
    const creates = await Promise.allSettled([
      f.service.createWorkspace('first'),
      f.service.createWorkspace('second'),
    ])
    assert.equal(creates.filter((result) => result.status === 'fulfilled').length, 1)
    assert.equal(creates.filter((result) => result.status === 'rejected').length, 1)
    const config = await f.service.readConfig()
    const oldPassword = await f.service.verifyPassword('first') ? 'first' : 'second'
    const changes = await Promise.allSettled([
      f.service.changePassword(oldPassword, 'next-a', config.configRevision),
      f.service.changePassword(oldPassword, 'next-b', config.configRevision),
    ])
    assert.equal(changes.filter((result) => result.status === 'fulfilled').length, 1)
    assert.equal(changes.filter((result) => result.status === 'rejected').length, 1)
    assert.equal((await f.service.readConfig()).configRevision, config.configRevision + 1)
  } finally { await removeFixture(f) }
})

test('stale locks are reclaimed and an old owner cannot remove a replacement lock', async () => {
  const f = await fixture()
  try {
    const lock = path.join(f.root, 'config.lock')
    await fs.writeFile(lock, JSON.stringify({ nonce: 'stale', createdAt: 0 }))
    assert.equal(await withFileLock(lock, async () => 'ok', { leaseMs: 1, retryMs: 1 }), 'ok')
    await withFileLock(lock, async () => {
      await fs.unlink(lock)
      await fs.writeFile(lock, JSON.stringify({ nonce: 'new-owner', createdAt: Date.now() }))
    }, { leaseMs: 1000, retryMs: 1 })
    assert.equal(JSON.parse(await fs.readFile(lock, 'utf8')).nonce, 'new-owner')
  } finally { await removeFixture(f) }
})

test('state updates and publishes serialize without losing concurrent changes', async () => {
  const f = await fixture()
  try {
    const settings = await f.service.saveSettings({ folderPath: f.folderPath, author: '', scanIntervalSeconds: 30 })
    const config = await f.service.createWorkspace('secret')
    await Promise.all([
      f.service.updateState({ processedRevisions: { peer: 4 } }),
      f.service.updateState({ lastMergedAt: 'now' }),
    ])
    assert.deepEqual((await f.service.getState()).processedRevisions, { peer: 4 })
    assert.equal((await f.service.getState()).lastMergedAt, 'now')
    const results = await Promise.allSettled([
      f.service.publish(snapshot(config.workspaceId, settings.deviceId, 1)),
      f.service.publish(snapshot(config.workspaceId, settings.deviceId, 1)),
    ])
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  } finally { await removeFixture(f) }
})

test('getState recovers ownRevision from a successfully written local snapshot', async () => {
  const f = await fixture()
  try {
    const settings = await f.service.saveSettings({ folderPath: f.folderPath, author: '', scanIntervalSeconds: 30 })
    const config = await f.service.createWorkspace('secret')
    await fs.writeFile(path.join(f.folderPath, 'devices', `${settings.deviceId}.pi-sync.json`), JSON.stringify(snapshot(config.workspaceId, settings.deviceId, 7)))
    assert.equal((await new SyncFileService({ userDataPath: f.userDataPath }).getState()).ownRevision, 7)
  } finally { await removeFixture(f) }
})

test('snapshot and backup resource limits reject oversized, deep and excessive input', async () => {
  const f = await fixture({ limits: { maxJsonBytes: 1024, maxDepth: 4, maxItems: 1 } })
  try {
    const settings = await f.service.saveSettings({ folderPath: f.folderPath, author: '', scanIntervalSeconds: 30 })
    const config = await f.service.createWorkspace('secret')
    const largePath = path.join(f.folderPath, 'devices', 'large.pi-sync.json')
    await fs.writeFile(largePath, ' '.repeat(1025))
    const scanned = await f.service.scan()
    assert.match(scanned.errors[0].message, /large|size|limit/i)
    const tooMany = snapshot(config.workspaceId, settings.deviceId, 1)
    tooMany.deletionLogs = [{}, {}]
    await assert.rejects(f.service.publish(tooMany), /limit/i)
    const malformed = snapshot(config.workspaceId, settings.deviceId, 1)
    malformed.tables = { products: [{ id: 1 }] }
    await assert.rejects(f.service.publish(malformed), /snapshot|record/i)
    await assert.rejects(f.service.writeBackup({ a: { b: { c: { d: { e: 1 } } } } }), /depth|limit/i)
  } finally { await removeFixture(f) }
})

test('publish requires matching identity and increasing revision then updates state', async () => {
  const f = await fixture()
  try {
    const settings = await f.service.saveSettings({ folderPath: f.folderPath, author: 'Alice', scanIntervalSeconds: 30 })
    const config = await f.service.createWorkspace('secret')
    await assert.rejects(f.service.publish(snapshot('wrong', settings.deviceId, 1)), /workspace/i)
    await assert.rejects(f.service.publish(snapshot(config.workspaceId, 'other', 1)), /device/i)
    await f.service.publish(snapshot(config.workspaceId, settings.deviceId, 1))
    assert.equal((await f.service.getState()).ownRevision, 1)
    await assert.rejects(f.service.publish(snapshot(config.workspaceId, settings.deviceId, 1)), /revision/i)
    assert.equal((await f.service.getState()).ownRevision, 1)
  } finally { await removeFixture(f) }
})

test('scan ignores own file, reports bad files, wrong workspaces, rollback and returns new revisions', async () => {
  const f = await fixture()
  try {
    const settings = await f.service.saveSettings({ folderPath: f.folderPath, author: 'Alice', scanIntervalSeconds: 30 })
    const config = await f.service.createWorkspace('secret')
    const devices = path.join(f.folderPath, 'devices')
    await fs.writeFile(path.join(devices, `${settings.deviceId}.pi-sync.json`), JSON.stringify(snapshot(config.workspaceId, settings.deviceId, 99)))
    await fs.writeFile(path.join(devices, 'peer.pi-sync.json'), JSON.stringify(snapshot(config.workspaceId, 'peer', 2)))
    await fs.writeFile(path.join(devices, 'wrong.pi-sync.json'), JSON.stringify(snapshot('wrong', 'wrong', 3)))
    await fs.writeFile(path.join(devices, 'bad.pi-sync.json'), '{bad')

    const first = await f.service.scan()
    assert.deepEqual(first.snapshots.map((item) => [item.deviceId, item.revision]), [['peer', 2]])
    assert.equal(first.errors.length, 2)
    await f.service.updateState({ processedRevisions: { peer: 2 } })
    assert.equal((await f.service.scan()).snapshots.length, 0)
    await fs.writeFile(path.join(devices, 'peer.pi-sync.json'), JSON.stringify(snapshot(config.workspaceId, 'peer', 1)))
    const rollback = await f.service.scan()
    assert.equal(rollback.snapshots.length, 0)
    assert.equal(rollback.errors.some((error) => /revision/i.test(error.message)), true)
  } finally { await removeFixture(f) }
})

test('readSnapshot accepts only device IDs returned by scan and blocks traversal', async () => {
  const f = await fixture()
  try {
    await f.service.saveSettings({ folderPath: f.folderPath, author: '', scanIntervalSeconds: 30 })
    const config = await f.service.createWorkspace('secret')
    await fs.writeFile(path.join(f.folderPath, 'devices', 'peer.pi-sync.json'), JSON.stringify(snapshot(config.workspaceId, 'peer', 1)))
    await assert.rejects(f.service.readSnapshot('../pi-sync-config'), /not available|device/i)
    await f.service.scan()
    assert.equal((await f.service.readSnapshot('peer')).revision, 1)
    await assert.rejects(f.service.readSnapshot('../peer'), /not available|device/i)
  } finally { await removeFixture(f) }
})

test('readSnapshot rejects a file changed after scan until it is scanned again', async () => {
  const f = await fixture()
  try {
    await f.service.saveSettings({ folderPath: f.folderPath, author: '', scanIntervalSeconds: 30 })
    const config = await f.service.createWorkspace('secret')
    const peerPath = path.join(f.folderPath, 'devices', 'peer.pi-sync.json')
    await fs.writeFile(peerPath, JSON.stringify(snapshot(config.workspaceId, 'peer', 1)))
    await f.service.scan()
    await fs.writeFile(peerPath, JSON.stringify(snapshot(config.workspaceId, 'other', 2)))
    await assert.rejects(f.service.readSnapshot('peer'), /changed|rescan|device/i)
    await fs.writeFile(peerPath, JSON.stringify(snapshot(config.workspaceId, 'peer', 1)))
    await f.service.scan()
    await fs.writeFile(peerPath, JSON.stringify(snapshot(config.workspaceId, 'peer', 2)))
    await assert.rejects(f.service.readSnapshot('peer'), /changed|rescan/i)
    await f.service.scan()
    assert.equal((await f.service.readSnapshot('peer')).revision, 2)
  } finally { await removeFixture(f) }
})

test('writeBackup only writes generated files inside the backup directory', async () => {
  const f = await fixture()
  try {
    const filePath = await f.service.writeBackup({ safe: true })
    assert.equal(path.dirname(filePath), path.join(f.userDataPath, 'sync', 'backups'))
    assert.match(path.basename(filePath), /^backup-\d{4}-\d{2}-\d{2}T/)
    assert.deepEqual(JSON.parse(await fs.readFile(filePath, 'utf8')), { safe: true })
  } finally { await removeFixture(f) }
})

test('watcher deduplicates a revision and stop prevents later callbacks', async () => {
  const f = await fixture()
  try {
    await f.service.saveSettings({ folderPath: f.folderPath, author: '', scanIntervalSeconds: 30 })
    const config = await f.service.createWorkspace('secret')
    let calls = 0
    f.service.startWatcher(() => { calls += 1 })
    await fs.writeFile(path.join(f.folderPath, 'devices', 'peer.pi-sync.json'), JSON.stringify(snapshot(config.workspaceId, 'peer', 1)))
    await waitFor(() => calls === 1)
    assert.equal(calls, 1)
    f.service.stopWatcher()
    await fs.writeFile(path.join(f.folderPath, 'devices', 'peer.pi-sync.json'), JSON.stringify(snapshot(config.workspaceId, 'peer', 2)))
    await f.service.runWatchScan(() => { calls += 1 }, f.service.generation)
    assert.equal(calls, 1)
  } finally { await removeFixture(f) }
})

test('stopped watcher does not allocate resources after slow settings resolves', async () => {
  const resources = []
  const f = await fixture({ watchFactory: () => { const value = { close: () => { value.closed = true }, closed: false }; resources.push(value); return value } })
  try {
    let resolveSettings
    let calls = 0
    f.service.getSettings = () => {
      calls += 1
      if (calls === 1) return new Promise((resolve) => { resolveSettings = resolve })
      return Promise.resolve({ folderPath: f.folderPath, deviceId: 'device', author: '', scanIntervalSeconds: 5 })
    }
    f.service.startWatcher(() => {})
    f.service.restartWatcher(() => {})
    await waitFor(() => resources.length === 1)
    resolveSettings({ folderPath: f.folderPath, deviceId: 'device', author: '', scanIntervalSeconds: 5 })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(resources.length, 1)
  } finally { await removeFixture(f) }
})

test('watch scan is single-flight and notification keys include workspace', async () => {
  const f = await fixture()
  try {
    let active = 0
    let maxActive = 0
    let release
    f.service.scan = async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => { release = resolve })
      active -= 1
      return { snapshots: [{ workspaceId: 'one', deviceId: 'peer', revision: 1 }], errors: [] }
    }
    f.service.stopped = false
    f.service.generation = 1
    const first = f.service.runWatchScan(() => {}, 1)
    const second = f.service.runWatchScan(() => {}, 1)
    await waitFor(() => Boolean(release))
    release()
    await Promise.all([first, second])
    assert.equal(maxActive, 1)
    let calls = 0
    f.service.scan = async () => ({ snapshots: [{ workspaceId: 'two', deviceId: 'peer', revision: 1 }], errors: [] })
    await f.service.runWatchScan(() => { calls += 1 }, 1)
    assert.equal(calls, 1)
  } finally { await removeFixture(f) }
})
