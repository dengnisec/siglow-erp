import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { loadReleaseUploadConfig } from './release-upload-config.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

const config = loadReleaseUploadConfig()
const downloadUrl =
  process.env.PI_FLOW_DOWNLOAD_URL?.trim() || config.installerShareUrl

const installerPath = path.join(root, 'release', `PI-Flow-Setup-${pkg.version}.exe`)
const manifest = {
  version: pkg.version,
  downloadUrl,
  publishedAt: new Date().toISOString().slice(0, 10),
  releaseNotes: process.env.PI_FLOW_RELEASE_NOTES?.trim() || '',
}
if (fs.existsSync(installerPath)) {
  manifest.sha256 = crypto.createHash('sha256').update(fs.readFileSync(installerPath)).digest('hex')
} else {
  console.warn(`未找到 ${installerPath}，version.json 不含 sha256，客户端会拒绝安装。`)
}

const outPath = path.join(root, 'release', 'version.json')
fs.mkdirSync(path.dirname(outPath), { recursive: true })
fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
console.log(`已生成 ${outPath}`)
console.log(JSON.stringify(manifest, null, 2))
console.log('\n发版上传: 运行 npm run release:upload 生成 release/upload/ 目录，覆盖坚果云上两个文件即可。')
