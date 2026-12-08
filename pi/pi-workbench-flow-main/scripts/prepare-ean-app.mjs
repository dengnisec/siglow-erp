import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const staging = path.join(root, 'release', 'ean-staging')

const copyItems = [
  'ean_manager',
  'templates',
  'static',
  'requirements.txt',
  'config.json',
]

if (fs.existsSync(staging)) {
  fs.rmSync(staging, { recursive: true, force: true })
}
fs.mkdirSync(staging, { recursive: true })

for (const item of copyItems) {
  const src = path.join(root, item)
  const dest = path.join(staging, item)
  if (!fs.existsSync(src)) {
    console.warn(`跳过缺失项: ${item}`)
    continue
  }
  fs.cpSync(src, dest, { recursive: true })
}

console.log(`EAN 后端已打包到 ${staging}`)
