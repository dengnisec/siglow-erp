import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { loadReleaseUploadConfig } from './release-upload-config.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(__dirname, '..')
const releaseDir = path.join(root, 'release')
const uploadDir = path.join(releaseDir, 'upload')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = pkg.version

const STABLE_INSTALLER_FILENAME = 'PI-Flow-Setup.exe'

const config = loadReleaseUploadConfig()
const stableName = STABLE_INSTALLER_FILENAME
const versionedName = `PI-Flow-Setup-${version}.exe`
const versionedSrc = path.join(releaseDir, versionedName)

if (!fs.existsSync(versionedSrc)) {
  const candidates = fs
    .readdirSync(releaseDir)
    .filter((name) => name.endsWith('.exe') && name.toLowerCase().includes('setup'))
  if (candidates.length === 0) {
    console.error('未找到安装包，请先运行: npm run pack:installer')
    process.exit(1)
  }
  console.warn(`未找到 ${versionedName}，使用 ${candidates[0]}`)
  fs.copyFileSync(path.join(releaseDir, candidates[0]), versionedSrc)
}

const stableInstallerDest = path.join(uploadDir, stableName)
const manifestSrc = path.join(releaseDir, 'version.json')
const manifestDest = path.join(uploadDir, 'version.json')

fs.mkdirSync(uploadDir, { recursive: true })
fs.copyFileSync(versionedSrc, stableInstallerDest)

if (fs.existsSync(manifestSrc)) {
  fs.copyFileSync(manifestSrc, manifestDest)
} else {
  console.warn('未找到 release/version.json，请先运行: npm run release:manifest')
}

const sizeMb = (fs.statSync(stableInstallerDest).size / 1024 / 1024).toFixed(1)

console.log('')
console.log('=== 坚果云发版文件已就绪（固定文件名，无需每次改名）===')
console.log('')
console.log(`上传目录: ${uploadDir}`)
console.log('')
console.log(`  1. PI-Flow-Setup.exe  (${sizeMb} MB)  → 覆盖坚果云安装包分享文件`)
console.log('  2. version.json                              → 覆盖坚果云 version.json 分享文件')
console.log('')
console.log('分享链接不用改，每次只覆盖这两个文件即可。')
console.log(`  安装包: ${config.installerShareUrl}`)
console.log(`  版本清单: ${config.manifestShareUrl}`)
console.log('')
