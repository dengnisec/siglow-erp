import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const root = process.cwd()
const releaseDir = path.join(root, 'release', 'ean')
const desktopDir = path.join(os.homedir(), 'Desktop')
const version = '1.0.0'

const unpackedDir = path.join(releaseDir, 'win-unpacked')
const unpackedExe = path.join(unpackedDir, 'Siglow EAN管理.exe')

if (!fs.existsSync(unpackedDir) || !fs.existsSync(unpackedExe)) {
  console.error('未找到 EAN 桌面版，请先运行 npm run build:ean-desktop')
  process.exit(1)
}

const desktopAppDir = path.join(desktopDir, `Siglow EAN管理_v${version}`)
if (fs.existsSync(desktopAppDir)) {
  fs.rmSync(desktopAppDir, { recursive: true, force: true })
}
fs.cpSync(unpackedDir, desktopAppDir, { recursive: true })

const desktopExe = path.join(desktopAppDir, 'Siglow EAN管理.exe')
console.log(`已部署 Siglow EAN管理 桌面版 v${version}`)
console.log(`启动路径: ${desktopExe}`)
console.log('')
console.log('说明：请使用文件夹内的 exe 启动，与 PI 工作台相同。')
console.log('需要本机已安装 Python 3，首次运行会自动使用打包的后端文件。')

for (const old of fs.readdirSync(desktopDir).filter((f) => f.startsWith('Siglow EAN') && f.endsWith('.lnk'))) {
  try {
    fs.unlinkSync(path.join(desktopDir, old))
    console.log(`已删除旧快捷方式: ${old}`)
  } catch {
    console.warn(`无法删除旧快捷方式 ${old}`)
  }
}
