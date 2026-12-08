const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const { hashPassword, verifyPassword: verifyPasswordHash } = require('./syncPassword.cjs')

const CONFIG_FORMAT = 'pi-workbench-flow-sync-config'
const SNAPSHOT_FORMAT = 'pi-workbench-flow-sync'
const SYNC_PACKAGE_PREFIX = 'PI工作台同步包_'
const SYNC_PACKAGE_SUFFIX = '.json'
const VERSION = 1
const DEFAULT_LIMITS = { maxJsonBytes: 256 * 1024 * 1024, maxDepth: 32, maxItems: 250000 }
const TABLE_NAMES = new Set(['products', 'inventory', 'demands', 'piHeaders', 'piLines', 'seaShipments', 'seaShipmentLines', 'mappings', 'skuAliases', 'templates', 'exchangeSettings', 'currencySettings'])
const DEFAULT_STATE = {
  ownRevision: 0,
  processedRevisions: {},
  baselines: {},
  localDeletedKeys: [],
  lastMergedAt: null,
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function requireExactKeys(value, keys, label) {
  if (!isObject(value) || Object.keys(value).some((key) => !keys.includes(key))) {
    throw new Error(`Invalid ${label}`)
  }
}

async function withFileLock(lockPath, callback, options = {}) {
  const leaseMs = options.leaseMs ?? 30000
  const retryMs = options.retryMs ?? 10
  await fsp.mkdir(path.dirname(lockPath), { recursive: true })
  const deadline = Date.now() + 5000
  const nonce = crypto.randomUUID()
  let handle
  while (!handle) {
    try {
      handle = await fsp.open(lockPath, 'wx')
      await handle.writeFile(JSON.stringify({ nonce, createdAt: Date.now() }), 'utf8')
      await handle.sync()
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      try {
        const record = JSON.parse(await fsp.readFile(lockPath, 'utf8'))
        if (!Number.isFinite(record.createdAt) || Date.now() - record.createdAt > leaseMs) {
          const stalePath = `${lockPath}.stale-${nonce}`
          await fsp.rename(lockPath, stalePath)
          await fsp.unlink(stalePath)
          continue
        }
      } catch { /* another contender changed the lock */ }
      if (Date.now() >= deadline) throw new Error('Workspace config is locked')
      await new Promise((resolve) => setTimeout(resolve, retryMs))
    }
  }
  try {
    return await callback()
  } finally {
    await handle.close()
    const releasePath = `${lockPath}.release-${nonce}`
    try {
      await fsp.rename(lockPath, releasePath)
      const record = JSON.parse(await fsp.readFile(releasePath, 'utf8'))
      if (record.nonce === nonce) await fsp.unlink(releasePath)
      else await fsp.rename(releasePath, lockPath)
    } catch { /* best effort; never delete an unverified lock */ }
  }
}

async function atomicWriteJson(filePath, value, fsOps = fsp) {
  await fsOps.mkdir(path.dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  try {
    const handle = await fsOps.open(tempPath, 'w')
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await fsOps.rename(tempPath, filePath)
  } catch (error) {
    try { await fsOps.unlink(tempPath) } catch { /* best effort */ }
    throw error
  }
}

async function readJson(filePath, label, missingValue) {
  let text
  try {
    text = await fsp.readFile(filePath, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT' && missingValue !== undefined) return missingValue
    throw error
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${label} contains malformed JSON`)
  }
}

function validateSettings(value) {
  requireExactKeys(value, ['folderPath', 'deviceId', 'author', 'scanIntervalSeconds'], 'settings')
  const folderPath = value.folderPath === undefined ? '' : value.folderPath
  const author = value.author === undefined ? '' : value.author
  const deviceId = value.deviceId === undefined ? crypto.randomUUID() : value.deviceId
  const interval = value.scanIntervalSeconds === undefined ? 30 : value.scanIntervalSeconds
  if (typeof folderPath !== 'string' || typeof author !== 'string' ||
      typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(deviceId) ||
      !Number.isFinite(interval) || interval <= 0) {
    throw new Error('Invalid settings')
  }
  return {
    folderPath: folderPath.trim(),
    deviceId: deviceId.trim(),
    author: author.trim(),
    scanIntervalSeconds: Math.max(5, Math.floor(interval)),
  }
}

function validateRevisionMap(value, label) {
  if (!isObject(value) || Object.values(value).some((revision) => !Number.isSafeInteger(revision) || revision < 0)) {
    throw new Error(`Invalid state ${label}`)
  }
}

function validateState(value) {
  requireExactKeys(value, ['ownRevision', 'processedRevisions', 'baselines', 'localDeletedKeys', 'lastMergedAt'], 'state')
  if (!Number.isSafeInteger(value.ownRevision) || value.ownRevision < 0 ||
      !isObject(value.baselines) || !Array.isArray(value.localDeletedKeys) ||
      value.localDeletedKeys.some((key) => typeof key !== 'string') ||
      (value.lastMergedAt !== null && typeof value.lastMergedAt !== 'string')) {
    throw new Error('Invalid state')
  }
  validateRevisionMap(value.processedRevisions, 'processedRevisions')
  for (const baseline of Object.values(value.baselines)) {
    requireExactKeys(baseline, ['revision', 'hashes'], 'state baseline')
    if (!Number.isSafeInteger(baseline.revision) || baseline.revision < 0 || !isObject(baseline.hashes) ||
        Object.values(baseline.hashes).some((hash) => typeof hash !== 'string')) {
      throw new Error('Invalid state baseline')
    }
  }
  return value
}

function validateConfig(value) {
  if (!isObject(value) || value.format !== CONFIG_FORMAT || value.version !== VERSION ||
      typeof value.workspaceId !== 'string' || !value.workspaceId || !isObject(value.passwordRecord) ||
      !Number.isSafeInteger(value.configRevision) || value.configRevision < 1 || typeof value.updatedAt !== 'string') {
    throw new Error('Invalid workspace config')
  }
  return value
}

function configSummary(config) {
  return { workspaceId: config.workspaceId, configRevision: config.configRevision, updatedAt: config.updatedAt }
}

function validateSnapshot(value, expectedWorkspaceId) {
  if (!isObject(value) || value.format !== SNAPSHOT_FORMAT || value.version !== VERSION ||
      value.workspaceId !== expectedWorkspaceId || typeof value.deviceId !== 'string' || !value.deviceId ||
      !Number.isSafeInteger(value.revision) || value.revision < 1 || typeof value.author !== 'string' ||
      typeof value.createdAt !== 'string' || !isObject(value.tables) || !Array.isArray(value.deletionLogs)) {
    throw new Error(value?.workspaceId !== expectedWorkspaceId ? 'Wrong workspace' : 'Invalid snapshot format')
  }
  return value
}

function assertResourceLimits(value, limits, label = 'JSON') {
  let bytes
  try { bytes = Buffer.byteLength(JSON.stringify(value)) } catch { throw new Error(`${label} is not serializable`) }
  if (bytes > limits.maxJsonBytes) throw new Error(`${label} size limit exceeded`)
  const visit = (item, depth) => {
    if (depth > limits.maxDepth) throw new Error(`${label} depth limit exceeded`)
    if (item && typeof item === 'object') for (const child of Object.values(item)) visit(child, depth + 1)
  }
  visit(value, 0)
}

function validateSnapshotLimits(value, limits) {
  assertResourceLimits(value, limits, 'Snapshot')
  if (value.deletionLogs.length > limits.maxItems ||
      Object.values(value.tables).some((records) => !Array.isArray(records) || records.length > limits.maxItems)) {
    throw new Error('Snapshot item limit exceeded')
  }
  for (const [table, records] of Object.entries(value.tables)) {
    if (!TABLE_NAMES.has(table) || records.some((record) => !isObject(record) || typeof record.id !== 'string' ||
        typeof record.hash !== 'string' || !Object.hasOwn(record, 'value'))) {
      throw new Error('Invalid snapshot record')
    }
  }
}

class SyncFileService {
  constructor({ userDataPath, pollIntervalMs, debounceMs = 150, limits = {}, watchFactory = fs.watch }) {
    if (typeof userDataPath !== 'string' || !userDataPath) throw new Error('userDataPath is required')
    this.syncDir = path.join(userDataPath, 'sync')
    this.settingsPath = path.join(this.syncDir, 'settings.json')
    this.statePath = path.join(this.syncDir, 'state.json')
    this.packageStatePath = path.join(this.syncDir, 'package-import-state.json')
    this.backupsPath = path.join(this.syncDir, 'backups')
    this.pollIntervalMs = pollIntervalMs
    this.debounceMs = debounceMs
    this.limits = { ...DEFAULT_LIMITS, ...limits }
    this.watchFactory = watchFactory
    this.stateQueue = Promise.resolve()
    this.allowedDevices = new Map()
    this.notifiedRevisions = {}
    this.notifiedPackages = {}
    this.watcher = null
    this.timer = null
    this.debounceTimer = null
    this.stopped = true
    this.generation = 0
    this.scanInFlight = null
  }

  async getSettings() {
    const raw = await readJson(this.settingsPath, 'settings', {})
    const settings = validateSettings(raw)
    if (!raw.deviceId) await atomicWriteJson(this.settingsPath, settings)
    return settings
  }

  async saveSettings(value) {
    requireExactKeys(value, ['folderPath', 'deviceId', 'author', 'scanIntervalSeconds'], 'settings')
    if (Object.hasOwn(value, 'deviceId') && !value.deviceId) throw new Error('Invalid settings')
    const previous = await this.getSettings()
    const settings = validateSettings({ ...previous, ...value })
    await atomicWriteJson(this.settingsPath, settings)
    return settings
  }

  async getState() {
    const raw = await readJson(this.statePath, 'state', { ...DEFAULT_STATE })
    const state = validateState(raw)
    try {
      const settings = await this.getSettings()
      if (!settings.folderPath) return state
      const config = validateConfig(JSON.parse(await this.readBoundedText(path.join(settings.folderPath, 'pi-sync-config.json'), 'workspace config')))
      const localPath = path.join(settings.folderPath, 'devices', `${settings.deviceId}.pi-sync.json`)
      const text = await this.readBoundedText(localPath, 'local snapshot')
      const local = validateSnapshot(JSON.parse(text), config.workspaceId)
      if (local.deviceId === settings.deviceId && local.revision > state.ownRevision) {
        const recovered = { ...state, ownRevision: local.revision }
        await atomicWriteJson(this.statePath, recovered)
        return recovered
      }
    } catch { /* absent or invalid recovery source */ }
    return state
  }

  async updateState(patch) {
    requireExactKeys(patch, ['ownRevision', 'processedRevisions', 'baselines', 'localDeletedKeys', 'lastMergedAt'], 'state update')
    return this.withStateLock(async () => {
      const next = { ...await this.getState(), ...patch }
      validateState(next)
      await atomicWriteJson(this.statePath, next)
      return next
    })
  }

  withStateLock(callback) {
    const result = this.stateQueue.then(callback, callback)
    this.stateQueue = result.catch(() => {})
    return result
  }

  async readBoundedText(filePath, label) {
    const stat = await fsp.stat(filePath)
    if (stat.size > this.limits.maxJsonBytes) throw new Error(`${label} size limit exceeded`)
    return fsp.readFile(filePath, 'utf8')
  }

  async paths() {
    const settings = await this.getSettings()
    if (!settings.folderPath) throw new Error('Sync folder is not configured')
    return {
      settings,
      config: path.join(settings.folderPath, 'pi-sync-config.json'),
      devices: path.join(settings.folderPath, 'devices'),
    }
  }

  async readConfig() {
    const { config } = await this.paths()
    let value
    try { value = JSON.parse(await this.readBoundedText(config, 'workspace config')) } catch (error) {
      if (/limit/i.test(error.message)) throw error
      throw new Error('workspace config contains malformed JSON')
    }
    return validateConfig(value)
  }

  async createWorkspace(password) {
    const { config, devices } = await this.paths()
    return withFileLock(`${config}.lock`, async () => {
      try {
        await fsp.access(config)
        throw new Error('Workspace already exists')
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      const value = {
        format: CONFIG_FORMAT,
        version: VERSION,
        workspaceId: crypto.randomUUID(),
        passwordRecord: await hashPassword(password),
        configRevision: 1,
        updatedAt: new Date().toISOString(),
      }
      await fsp.mkdir(devices, { recursive: true })
      await atomicWriteJson(config, value)
      return configSummary(value)
    })
  }

  async verifyPassword(password) {
    const config = await this.readConfig()
    return verifyPasswordHash(password, config.passwordRecord)
  }

  async joinWorkspace(password) {
    const config = await this.readConfig()
    return await verifyPasswordHash(password, config.passwordRecord) ? configSummary(config) : false
  }

  async changePassword(oldPassword, newPassword, expectedRevision) {
    const { config: configPath } = await this.paths()
    return withFileLock(`${configPath}.lock`, async () => {
      const config = await this.readConfig()
      if (config.configRevision !== expectedRevision) throw new Error('Workspace config revision mismatch')
      if (!await verifyPasswordHash(oldPassword, config.passwordRecord)) throw new Error('Incorrect password')
      const next = {
        ...config,
        passwordRecord: await hashPassword(newPassword),
        configRevision: config.configRevision + 1,
        updatedAt: new Date().toISOString(),
      }
      await atomicWriteJson(configPath, next)
      return configSummary(next)
    })
  }

  async publish(snapshot) {
    assertResourceLimits(snapshot, this.limits, 'Snapshot')
    return this.withStateLock(async () => {
      const { settings, devices } = await this.paths()
      const config = await this.readConfig()
      validateSnapshot(snapshot, config.workspaceId)
      validateSnapshotLimits(snapshot, this.limits)
      if (snapshot.deviceId !== settings.deviceId) throw new Error('Snapshot device does not match settings')
      const state = await this.getState()
      if (snapshot.revision <= state.ownRevision) throw new Error('Snapshot revision must increase')
      await atomicWriteJson(path.join(devices, `${settings.deviceId}.pi-sync.json`), snapshot)
      await atomicWriteJson(this.statePath, { ...state, ownRevision: snapshot.revision })
      return { revision: snapshot.revision }
    })
  }

  async scan() {
    const { settings, devices } = await this.paths()
    const config = await this.readConfig()
    const state = await this.getState()
    const snapshots = []
    const errors = []
    this.allowedDevices.clear()
    let files = []
    try {
      files = await fsp.readdir(devices)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    for (const file of files.filter((name) => name.endsWith('.pi-sync.json'))) {
      const deviceId = file.slice(0, -'.pi-sync.json'.length)
      if (deviceId === settings.deviceId) continue
      try {
        const text = await this.readBoundedText(path.join(devices, file), `device ${deviceId}`)
        let parsed
        try { parsed = JSON.parse(text) } catch { throw new Error(`device ${deviceId} contains malformed JSON`) }
        const value = validateSnapshot(parsed, config.workspaceId)
        validateSnapshotLimits(value, this.limits)
        if (value.deviceId !== deviceId) throw new Error('Device filename does not match snapshot')
        const processed = state.processedRevisions[deviceId] || 0
        if (value.revision < processed) throw new Error('Device revision rollback')
        if (value.revision > processed) {
          snapshots.push({ workspaceId: value.workspaceId, deviceId, revision: value.revision, author: value.author, createdAt: value.createdAt })
          this.allowedDevices.set(deviceId, {
            revision: value.revision,
            workspaceId: value.workspaceId,
            fingerprint: crypto.createHash('sha256').update(text).digest('hex'),
          })
        }
      } catch (error) {
        errors.push({ file, deviceId, message: error instanceof Error ? error.message : String(error) })
      }
    }
    return { snapshots, errors }
  }

  async readSnapshot(deviceId) {
    if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(deviceId) || !this.allowedDevices.has(deviceId)) {
      throw new Error('Device snapshot is not available')
    }
    const { devices } = await this.paths()
    const config = await this.readConfig()
    const permission = this.allowedDevices.get(deviceId)
    const text = await this.readBoundedText(path.join(devices, `${deviceId}.pi-sync.json`), `device ${deviceId}`)
    const fingerprint = crypto.createHash('sha256').update(text).digest('hex')
    if (fingerprint !== permission.fingerprint) {
      this.allowedDevices.delete(deviceId)
      throw new Error('Device snapshot changed; rescan required')
    }
    let parsed
    try { parsed = JSON.parse(text) } catch { throw new Error('Device snapshot changed; rescan required') }
    const value = validateSnapshot(parsed, config.workspaceId)
    if (value.deviceId !== deviceId || value.revision !== permission.revision || value.workspaceId !== permission.workspaceId) {
      this.allowedDevices.delete(deviceId)
      throw new Error('Device snapshot changed; rescan required')
    }
    return value
  }

  async writeBackup(value) {
    assertResourceLimits(value, this.limits, 'Backup')
    const timestamp = new Date().toISOString().replace(/:/g, '-')
    const filePath = path.join(this.backupsPath, `backup-${timestamp}-${crypto.randomBytes(3).toString('hex')}.json`)
    await atomicWriteJson(filePath, value)
    return filePath
  }

  parseSyncPackageExportedAt(fileName) {
    if (!fileName.startsWith(SYNC_PACKAGE_PREFIX) || !fileName.endsWith(SYNC_PACKAGE_SUFFIX)) return ''
    return fileName.slice(SYNC_PACKAGE_PREFIX.length, -SYNC_PACKAGE_SUFFIX.length)
  }

  packageFingerprint(stat) {
    return `${stat.mtimeMs}:${stat.size}`
  }

  async packageContentFingerprint(filePath) {
    const text = await fsp.readFile(filePath, 'utf8')
    return crypto.createHash('sha256').update(text).digest('hex')
  }

  contentFingerprint(text) {
    return crypto.createHash('sha256').update(text).digest('hex')
  }

  async getPackageImportState() {
    const raw = await readJson(this.packageStatePath, 'package import state', { imported: {} })
    if (!isObject(raw) || !isObject(raw.imported)) return { imported: {} }
    return { imported: raw.imported }
  }

  async markSyncPackageImported(filePath, fingerprint) {
    const resolved = path.resolve(filePath)
    const state = await this.getPackageImportState()
    state.imported[resolved] = {
      fingerprint,
      importedAt: new Date().toISOString(),
    }
    await atomicWriteJson(this.packageStatePath, state)
    return state
  }

  async scanSyncPackages() {
    const settings = await this.getSettings()
    const folderPath = settings.folderPath?.trim() || ''
    if (!folderPath) {
      return { folderPath: '', packages: [], pendingCount: 0 }
    }

    let names = []
    try {
      names = await fsp.readdir(folderPath)
    } catch {
      return { folderPath, packages: [], pendingCount: 0 }
    }

    const importState = await this.getPackageImportState()
    const packages = []
    for (const name of names) {
      if (!name.startsWith(SYNC_PACKAGE_PREFIX) || !name.endsWith(SYNC_PACKAGE_SUFFIX)) continue
      const filePath = path.join(folderPath, name)
      let stat
      try {
        stat = await fsp.stat(filePath)
      } catch {
        continue
      }
      if (!stat.isFile()) continue
      let fingerprint
      try {
        fingerprint = await this.packageContentFingerprint(filePath)
      } catch {
        continue
      }
      const imported = importState.imported[path.resolve(filePath)]
      const isPending = !imported || imported.fingerprint !== fingerprint
      packages.push({
        fileName: name,
        filePath: path.resolve(filePath),
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        fingerprint,
        isPending,
        exportedAt: this.parseSyncPackageExportedAt(name),
      })
    }

    packages.sort((a, b) => a.mtimeMs - b.mtimeMs || a.exportedAt.localeCompare(b.exportedAt))

    const pendingCount = packages.filter((item) => item.isPending).length
    return { folderPath, packages, pendingCount }
  }

  async readSyncPackage(filePath) {
    const settings = await this.getSettings()
    if (!settings.folderPath?.trim()) throw new Error('Sync folder is not configured')
    const resolved = path.resolve(filePath)
    const root = path.resolve(settings.folderPath)
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
      throw new Error('Invalid sync package path')
    }
    const baseName = path.basename(resolved)
    if (!baseName.startsWith(SYNC_PACKAGE_PREFIX) || !baseName.endsWith(SYNC_PACKAGE_SUFFIX)) {
      throw new Error('Not a sync package file')
    }
    return this.readBoundedText(resolved, 'sync package')
  }

  startWatcher(callback) {
    if (typeof callback !== 'function') throw new Error('Watcher callback is required')
    this.stopWatcher()
    this.stopped = false
    const generation = this.generation
    const schedule = () => {
      if (this.stopped) return
      clearTimeout(this.debounceTimer)
      this.debounceTimer = setTimeout(async () => {
        if (this.stopped) return
        await this.runWatchScan(callback, generation)
      }, this.debounceMs)
    }
    void this.getSettings().then((settings) => {
      if (this.stopped || generation !== this.generation) return
      if (!settings.folderPath?.trim()) return
      try { this.watcher = this.watchFactory(settings.folderPath.trim(), schedule) } catch { /* polling remains active */ }
      this.timer = setInterval(schedule, this.pollIntervalMs || settings.scanIntervalSeconds * 1000)
      schedule()
    }).catch(() => {})
  }

  stopWatcher() {
    this.generation += 1
    this.stopped = true
    if (this.watcher) this.watcher.close()
    if (this.timer) clearInterval(this.timer)
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.watcher = null
    this.timer = null
    this.debounceTimer = null
  }

  restartWatcher(callback) {
    this.stopWatcher()
    this.startWatcher(callback)
  }

  runWatchScan(callback, generation) {
    if (this.scanInFlight) return this.scanInFlight
    this.scanInFlight = (async () => {
      if (this.stopped || generation !== this.generation) return
      let snapshots = []
      let errors = []
      let packages = []
      let pendingCount = 0

      try {
        const result = await this.scan()
        snapshots = result.snapshots.filter(({ workspaceId, deviceId, revision }) =>
          (this.notifiedRevisions[`${workspaceId}:${deviceId}`] || 0) < revision)
        errors = result.errors
      } catch { /* offline and incomplete files do not block the app */ }

      try {
        const packageResult = await this.scanSyncPackages()
        packages = packageResult.packages.filter((item) => item.isPending)
        pendingCount = packageResult.pendingCount
      } catch { /* ignore */ }

      if (this.stopped || generation !== this.generation) return

      const freshPackages = packages.filter(
        (item) => this.notifiedPackages[item.filePath] !== item.fingerprint,
      )
      if (freshPackages.length > 0) {
        for (const item of freshPackages) this.notifiedPackages[item.filePath] = item.fingerprint
      }

      if (snapshots.length > 0) {
        for (const item of snapshots) this.notifiedRevisions[`${item.workspaceId}:${item.deviceId}`] = item.revision
      }

      if (snapshots.length > 0 || freshPackages.length > 0) {
        callback({
          snapshots,
          errors,
          packages: freshPackages,
          pendingCount,
        })
      }
    })().finally(() => { this.scanInFlight = null })
    return this.scanInFlight
  }
}

module.exports = {
  SyncFileService,
  atomicWriteJson,
  withFileLock,
  DEFAULT_LIMITS,
  CONFIG_FORMAT,
  SNAPSHOT_FORMAT,
  VERSION,
}
