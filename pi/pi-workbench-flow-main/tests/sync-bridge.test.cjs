const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const { registerSyncIpc, createTrustedUrlCheck, installNavigationGuard } = require('../electron/syncIpc.cjs')

test('sync IPC invokes trusted senders and rejects malicious senders', async () => {
  const handlers = new Map()
  const ipcMain = { handle: (channel, handler) => handlers.set(channel, handler) }
  const service = {
    getSettings: async () => ({ folderPath: '', deviceId: 'device', author: '', scanIntervalSeconds: 30 }),
    updateState: async (value) => value,
  }
  registerSyncIpc({
    ipcMain, service, dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
    isTrustedSender: createTrustedUrlCheck({ isDev: true, indexPath: 'unused' }), restartWatcher: () => {},
  })
  const trusted = { senderFrame: { url: 'http://localhost:5173/' } }
  const malicious = { senderFrame: { url: 'https://evil.example/' } }
  assert.equal((await handlers.get('sync:getSettings')(trusted)).deviceId, 'device')
  assert.throws(() => handlers.get('sync:getSettings')(malicious), /untrusted/i)
  assert.deepEqual(await handlers.get('sync:updateState')(trusted, { ownRevision: 1 }), { ownRevision: 1 })
})

test('navigation guard prevents an external current-window navigation', () => {
  let listener
  const webContents = { on: (_name, callback) => { listener = callback } }
  installNavigationGuard(webContents, createTrustedUrlCheck({ isDev: true, indexPath: 'unused' }))
  let prevented = false
  listener({ preventDefault: () => { prevented = true } }, 'https://evil.example/')
  assert.equal(prevented, true)
})

test('main registers the complete sync IPC surface', () => {
  const source = fs.readFileSync(path.join(root, 'electron', 'syncIpc.cjs'), 'utf8')
  for (const channel of [
    'sync:getSettings', 'sync:chooseFolder', 'sync:saveSettings', 'sync:createWorkspace',
    'sync:joinWorkspace', 'sync:verifyPassword', 'sync:changePassword', 'sync:publish',
    'sync:scan', 'sync:readSnapshot', 'sync:writeBackup', 'sync:getState', 'sync:updateState',
    'sync:scanPackages', 'sync:readPackage', 'sync:markPackageImported',
  ]) {
    assert.match(source, new RegExp(`handle\\('${channel.replace(':', '\\:')}'`))
  }
  const main = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8')
  assert.match(main, /before-quit/)
  assert.match(main, /sync:updateAvailable/)
  assert.match(source, /selectedSyncFolder/)
})

test('preload and DesktopApi expose typed sync methods and update subscription', () => {
  const preload = fs.readFileSync(path.join(root, 'electron', 'preload.cjs'), 'utf8')
  const types = fs.readFileSync(path.join(root, 'src', 'vite-env.d.ts'), 'utf8')
  for (const method of [
    'getSettings', 'chooseFolder', 'saveSettings', 'createWorkspace', 'joinWorkspace',
    'verifyPassword', 'changePassword', 'publish', 'scan', 'readSnapshot', 'writeBackup',
    'getState', 'updateState', 'scanPackages', 'readPackage', 'markPackageImported', 'onUpdateAvailable',
  ]) {
    assert.match(preload, new RegExp(`${method}:`))
    assert.match(types, new RegExp(`${method}:`))
  }
  const syncTypes = types.slice(types.indexOf('interface DesktopSyncApi'))
  assert.doesNotMatch(syncTypes, /\bany\b/)
})
