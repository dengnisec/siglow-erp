import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const root = process.cwd()
const releaseDir = path.join(root, 'release')
const desktopDir = path.join(os.homedir(), 'Desktop')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = pkg.version

const installerName = `PI-Flow-Setup-${version}.exe`
const installerSrc = path.join(releaseDir, installerName)
const installerDest = path.join(desktopDir, installerName)

if (!fs.existsSync(installerSrc)) {
  const candidates = fs
    .readdirSync(releaseDir)
    .filter((name) => name.endsWith('.exe') && name.toLowerCase().includes('setup'))
  if (candidates.length === 0) {
    console.error('未找到安装包，请先运行: npm run build:installer')
    process.exit(1)
  }
  console.warn(`未找到 ${installerName}，使用 ${candidates[0]}`)
  fs.copyFileSync(path.join(releaseDir, candidates[0]), installerDest)
} else {
  fs.copyFileSync(installerSrc, installerDest)
}

const sizeMb = (fs.statSync(installerDest).size / 1024 / 1024).toFixed(1)

console.log('')
console.log(`已生成安装程序: ${installerDest} (${sizeMb} MB)`)
console.log('')
console.log('发给同事: 发送此安装包，双击运行 → 选择安装路径 → 完成安装')
console.log('安装后可通过桌面或开始菜单「PI流程工作台」启动')

for (const old of fs.readdirSync(desktopDir)) {
  if (old === installerName) continue
  if (/^PI-Flow-Setup-/.test(old) && old.endsWith('.exe')) {
    try {
      fs.unlinkSync(path.join(desktopDir, old))
      console.log(`已删除旧安装包: ${old}`)
    } catch {
      console.warn(`无法删除旧安装包 ${old}`)
    }
  }
}
