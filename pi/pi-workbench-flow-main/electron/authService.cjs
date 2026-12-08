const fsp = require('node:fs/promises')
const path = require('node:path')
const { hashPassword, verifyPassword: verifyPasswordHash } = require('./syncPassword.cjs')

const ACCOUNTS_FILE = 'pi-workbench-accounts.json'
const SESSION_FILE = 'session.json'
const USERNAME_RE = /^[a-zA-Z0-9_.-]{2,32}$/
const ROLES = new Set(['admin', 'domestic', 'overseas'])

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeUsername(username) {
  return String(username || '').trim().toLowerCase()
}

function validateRole(role) {
  if (!ROLES.has(role)) throw new Error('Invalid account role')
}

function validateAccountPayload(account) {
  const username = normalizeUsername(account.username)
  if (!USERNAME_RE.test(username)) throw new Error('用户名须为 2–32 位字母、数字、下划线、点或连字符')
  const displayName = String(account.displayName || '').trim() || username
  validateRole(account.role)
  return { username, displayName, role: account.role }
}

function publicAccountView(account) {
  return {
    username: account.username,
    displayName: account.displayName,
    role: account.role,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  }
}

class AuthService {
  constructor({ userDataPath, getSyncFolderPath }) {
    if (!userDataPath) throw new Error('userDataPath is required')
    this.userDataPath = userDataPath
    this.getSyncFolderPath = typeof getSyncFolderPath === 'function' ? getSyncFolderPath : async () => ''
    this.authDir = path.join(userDataPath, 'auth')
    this.session = null
    this.sessionLoaded = false
  }

  async ensureAuthDir() {
    await fsp.mkdir(this.authDir, { recursive: true })
  }

  async resolveAccountsPath() {
    const syncFolder = String((await this.getSyncFolderPath()) || '').trim()
    if (syncFolder) return path.join(syncFolder, ACCOUNTS_FILE)
    await this.ensureAuthDir()
    return path.join(this.authDir, ACCOUNTS_FILE)
  }

  sessionPath() {
    return path.join(this.authDir, SESSION_FILE)
  }

  async readAccountsFile() {
    const filePath = await this.resolveAccountsPath()
    let text
    try {
      text = await fsp.readFile(filePath, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') return { filePath, data: { version: 1, accounts: [] } }
      throw error
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error('账号文件格式无效')
    }
    if (!isObject(parsed) || !Array.isArray(parsed.accounts)) {
      throw new Error('账号文件格式无效')
    }
    return { filePath, data: parsed }
  }

  async writeAccountsFile(filePath, data) {
    await fsp.mkdir(path.dirname(filePath), { recursive: true })
    const tempPath = `${filePath}.tmp-${process.pid}`
    try {
      await fsp.writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
      await fsp.rename(tempPath, filePath)
    } catch (error) {
      try {
        await fsp.unlink(tempPath)
      } catch {
        /* ignore */
      }
      throw error
    }
  }

  async needsBootstrap() {
    const { data } = await this.readAccountsFile()
    return data.accounts.length === 0
  }

  async listLoginUsers() {
    const { data } = await this.readAccountsFile()
    return data.accounts.map((account) => publicAccountView(account))
  }

  requireAdminSession() {
    if (!this.session || this.session.role !== 'admin') {
      throw new Error('需要管理员账号登录')
    }
    return this.session
  }

  async loadSessionFromDisk() {
    if (this.sessionLoaded) return this.session
    this.sessionLoaded = true
    await this.ensureAuthDir()
    try {
      const raw = JSON.parse(await fsp.readFile(this.sessionPath(), 'utf8'))
      if (!isObject(raw) || typeof raw.username !== 'string' || typeof raw.role !== 'string') {
        return null
      }
      validateRole(raw.role)
      const { data } = await this.readAccountsFile()
      const account = data.accounts.find((item) => item.username === normalizeUsername(raw.username))
      if (!account) return null
      this.session = {
        username: account.username,
        displayName: account.displayName,
        role: account.role,
      }
      return this.session
    } catch (error) {
      if (error.code === 'ENOENT') return null
      return null
    }
  }

  async persistSession(session) {
    await this.ensureAuthDir()
    if (!session) {
      this.session = null
      try {
        await fsp.unlink(this.sessionPath())
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      return null
    }
    this.session = session
    await fsp.writeFile(
      this.sessionPath(),
      `${JSON.stringify({ username: session.username, role: session.role, displayName: session.displayName, loggedInAt: new Date().toISOString() }, null, 2)}\n`,
      'utf8',
    )
    return session
  }

  async getSession() {
    if (this.session) return this.session
    return this.loadSessionFromDisk()
  }

  async login(username, password) {
    const normalized = normalizeUsername(username)
    if (!normalized) throw new Error('请输入用户名')
    if (!String(password || '')) throw new Error('请输入密码')

    const { data } = await this.readAccountsFile()
    const account = data.accounts.find((item) => item.username === normalized)
    if (!account) throw new Error('用户名或密码错误')

    const ok = await verifyPasswordHash(String(password), account.passwordRecord)
    if (!ok) throw new Error('用户名或密码错误')

    return this.persistSession({
      username: account.username,
      displayName: account.displayName,
      role: account.role,
    })
  }

  async logout() {
    return this.persistSession(null)
  }

  async bootstrapAdmin({ username, displayName, password, role = 'admin' }) {
    const { filePath, data } = await this.readAccountsFile()
    if (data.accounts.length > 0) throw new Error('账号已初始化，请使用管理员登录后管理账号')

    const payload = validateAccountPayload({ username, displayName, role })
    if (payload.role !== 'admin') throw new Error('首个账号必须是管理员')
    if (!String(password || '').trim()) throw new Error('请设置密码')

    const now = new Date().toISOString()
    const account = {
      ...payload,
      passwordRecord: await hashPassword(String(password)),
      createdAt: now,
      updatedAt: now,
    }
    await this.writeAccountsFile(filePath, { version: 1, accounts: [account] })
    return this.persistSession({
      username: account.username,
      displayName: account.displayName,
      role: account.role,
    })
  }

  async saveAccount(payload, options = {}) {
    this.requireAdminSession()
    const { filePath, data } = await this.readAccountsFile()
    const validated = validateAccountPayload(payload)
    const password = String(payload.password || '')
    const existingUsername = normalizeUsername(options.existingUsername || validated.username)
    const duplicate = data.accounts.find(
      (item) => item.username === validated.username && item.username !== existingUsername,
    )
    if (duplicate) throw new Error('用户名已存在')

    const index = data.accounts.findIndex((item) => item.username === existingUsername)
    const now = new Date().toISOString()

    if (index < 0) {
      if (!password.trim()) throw new Error('新建账号必须设置密码')
      data.accounts.push({
        ...validated,
        passwordRecord: await hashPassword(password),
        createdAt: now,
        updatedAt: now,
      })
    } else {
      const current = data.accounts[index]
      data.accounts[index] = {
        ...current,
        username: validated.username,
        displayName: validated.displayName,
        role: validated.role,
        passwordRecord: password.trim() ? await hashPassword(password) : current.passwordRecord,
        updatedAt: now,
      }
    }

    await this.writeAccountsFile(filePath, data)

    if (this.session?.username === existingUsername) {
      const saved = data.accounts.find((item) => item.username === validated.username)
      if (saved) {
        await this.persistSession({
          username: saved.username,
          displayName: saved.displayName,
          role: saved.role,
        })
      }
    }

    return data.accounts.map((account) => publicAccountView(account))
  }

  async deleteAccount(username) {
    this.requireAdminSession()
    const target = normalizeUsername(username)
    if (!target) throw new Error('Invalid username')

    const { filePath, data } = await this.readAccountsFile()
    if (this.session?.username === target && data.accounts.length === 1) {
      throw new Error('不能删除最后一个账号')
    }

    const nextAccounts = data.accounts.filter((item) => item.username !== target)
    if (nextAccounts.length === data.accounts.length) throw new Error('账号不存在')
    if (nextAccounts.length === 0) throw new Error('至少保留一个账号')

    await this.writeAccountsFile(filePath, { ...data, accounts: nextAccounts })

    if (this.session?.username === target) {
      await this.persistSession(null)
    }

    return nextAccounts.map((account) => publicAccountView(account))
  }

  async getAccountsPathForDisplay() {
    return this.resolveAccountsPath()
  }
}

module.exports = { AuthService, ACCOUNTS_FILE }
