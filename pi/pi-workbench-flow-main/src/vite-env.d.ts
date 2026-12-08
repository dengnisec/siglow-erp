/// <reference types="vite/client" />

declare const __APP_VERSION__: string

interface AppUpdateInstallProgress {
  phase: 'resolving' | 'downloading' | 'installing' | 'error'
  percent?: number | null
  received?: number
  total?: number
  error?: string
}

interface AppUpdateCheckResult {
  currentVersion: string
  latestVersion: string
  hasUpdate: boolean
  downloadUrl?: string
  sha256?: string
  releaseNotes?: string
  publishedAt?: string
  manifestUrl?: string
  checkedAt: string
  error?: string
  notConfigured?: boolean
}

type DesktopSyncTableName =
  | 'products' | 'inventory' | 'demands' | 'piHeaders' | 'piLines'
  | 'seaShipments' | 'seaShipmentLines' | 'mappings' | 'skuAliases'
  | 'templates' | 'exchangeSettings' | 'currencySettings'

interface DesktopSyncRecord {
  id: string
  value: unknown
  hash: string
}

interface DesktopSyncSnapshot {
  format: 'pi-workbench-flow-sync'
  version: 1
  workspaceId: string
  deviceId: string
  author: string
  revision: number
  createdAt: string
  tables: Record<DesktopSyncTableName, DesktopSyncRecord[]>
  deletionLogs: unknown[]
}

interface DesktopSyncSettings {
  folderPath: string
  deviceId: string
  author: string
  scanIntervalSeconds: number
}

interface DesktopSyncState {
  ownRevision: number
  processedRevisions: Record<string, number>
  baselines: Record<string, unknown>
  localDeletedKeys: string[]
  lastMergedAt: string | null
}

interface DesktopWorkspaceSummary {
  workspaceId: string
  configRevision: number
  updatedAt: string
}

interface DesktopSyncScanItem {
  deviceId: string
  revision: number
  author: string
  createdAt: string
}

interface DesktopSyncScanError {
  file: string
  deviceId: string
  message: string
}

interface DesktopSyncScanResult {
  snapshots: DesktopSyncScanItem[]
  errors: DesktopSyncScanError[]
  packages?: DesktopSyncPackageItem[]
  pendingCount?: number
}

interface DesktopSyncPackageItem {
  fileName: string
  filePath: string
  mtimeMs: number
  size: number
  fingerprint: string
  isPending: boolean
  exportedAt: string
}

interface DesktopSyncPackageScanResult {
  folderPath: string
  packages: DesktopSyncPackageItem[]
  pendingCount: number
}

interface DesktopSyncApi {
  getSettings: () => Promise<DesktopSyncSettings>
  chooseFolder: () => Promise<string | null>
  saveSettings: (settings: Partial<DesktopSyncSettings>) => Promise<DesktopSyncSettings>
  createWorkspace: (password: string) => Promise<DesktopWorkspaceSummary>
  joinWorkspace: (password: string) => Promise<DesktopWorkspaceSummary | false>
  verifyPassword: (password: string) => Promise<boolean>
  changePassword: (payload: {
    oldPassword: string
    newPassword: string
    expectedRevision: number
  }) => Promise<DesktopWorkspaceSummary>
  publish: (snapshot: DesktopSyncSnapshot) => Promise<{ revision: number }>
  scan: () => Promise<DesktopSyncScanResult>
  readSnapshot: (deviceId: string) => Promise<DesktopSyncSnapshot>
  writeBackup: (value: Record<string, unknown>) => Promise<string>
  getState: () => Promise<DesktopSyncState>
  updateState: (state: Partial<DesktopSyncState>) => Promise<DesktopSyncState>
  scanPackages: () => Promise<DesktopSyncPackageScanResult>
  readPackage: (filePath: string) => Promise<string>
  markPackageImported: (payload: { filePath: string; fingerprint: string }) => Promise<unknown>
  onUpdateAvailable: (callback: (update: DesktopSyncScanResult) => void) => () => void
}

interface WorkbenchAuthSession {
  username: string
  displayName: string
  role: WorkbenchRole
}

interface WorkbenchAccountSummary {
  username: string
  displayName: string
  role: WorkbenchRole
  createdAt?: string
  updatedAt?: string
}

interface WorkbenchAuthApi {
  needsBootstrap: () => Promise<boolean>
  listLoginUsers: () => Promise<WorkbenchAccountSummary[]>
  getSession: () => Promise<WorkbenchAuthSession | null>
  login: (username: string, password: string) => Promise<WorkbenchAuthSession>
  logout: () => Promise<null>
  bootstrapAdmin: (payload: {
    username: string
    displayName?: string
    password: string
    role?: WorkbenchRole
  }) => Promise<WorkbenchAuthSession>
  listAccounts: () => Promise<WorkbenchAccountSummary[]>
  saveAccount: (payload: {
    username: string
    displayName?: string
    role: WorkbenchRole
    password?: string
    existingUsername?: string
  }) => Promise<WorkbenchAccountSummary[]>
  deleteAccount: (username: string) => Promise<WorkbenchAccountSummary[]>
  getAccountsPath: () => Promise<string>
}

type WorkbenchRole = 'admin' | 'domestic' | 'overseas'

interface DesktopApi {
  isDesktop: true
  getDataPath: () => Promise<string>
  openDataFolder: () => Promise<string>
  saveSyncPackage: (
    jsonText: string,
    suggestedName: string,
  ) => Promise<{ savedPath: string; localBackupPath: string }>
  getSharedImageFolder: () => Promise<string>
  writeSharedImage: (payload: {
    sku: string
    productCode: string
    dataUrl: string
  }) => Promise<string>
  resolveSharedImageUrl: (relativeRef: string) => Promise<string>
  findSharedImageRef: (payload: { sku: string; productCode: string }) => Promise<string | null>
  migrateSharedImage: (payload: {
    sku: string
    productCode: string
    productImage: string
  }) => Promise<string>
  checkAppUpdate: () => Promise<AppUpdateCheckResult>
  openDownloadUrl: () => Promise<string>
  downloadAndInstallUpdate: (payload: {
    latestVersion: string
  }) => Promise<{ ok: boolean }>
  onUpdateInstallProgress: (callback: (progress: AppUpdateInstallProgress) => void) => () => void
  auth: WorkbenchAuthApi
  sync: DesktopSyncApi
}

interface Window {
  desktop?: DesktopApi
}
