import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const root = process.cwd()
const releaseDir = path.join(root, 'release')
const desktopDir = path.join(os.homedir(), 'Desktop')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = pkg.version

if (!fs.existsSync(releaseDir)) {
  console.error('release 目录不存在，请先运行 npm run build:desktop')
  process.exit(1)
}

const unpackedDir = path.join(releaseDir, 'win-unpacked')
const unpackedExe = path.join(unpackedDir, 'PI工作台.exe')

if (!fs.existsSync(unpackedDir) || !fs.existsSync(unpackedExe)) {
  console.error('未找到 win-unpacked 目录，请先运行 npm run build:desktop')
  process.exit(1)
}

const desktopAppDir = path.join(desktopDir, `PI-Workbench-v${version}`)

function copyDir(src, dest) {
  fs.rmSync(dest, { recursive: true, force: true })
  fs.cpSync(src, dest, { recursive: true })
}

copyDir(unpackedDir, desktopAppDir)

const desktopExe = path.join(desktopAppDir, 'PI工作台.exe')
console.log(`已部署桌面版 v${version}`)
console.log(`启动: ${desktopExe}`)
console.log('')
console.log('请双击上述文件夹内的 PI工作台.exe 启动。')

for (const old of fs.readdirSync(desktopDir)) {
  if (old === `PI-Workbench-v${version}`) continue
  if (old.startsWith('PI-Workbench-v') || old === 'PIv1.1.0' || old.startsWith('PI工作台')) {
    const oldPath = path.join(desktopDir, old)
    try {
      if (fs.statSync(oldPath).isDirectory()) {
        fs.rmSync(oldPath, { recursive: true, force: true })
        console.log(`已删除旧文件夹: ${old}`)
      } else if (old.endsWith('.exe')) {
        fs.unlinkSync(oldPath)
        console.log(`已删除旧 exe: ${old}`)
      }
    } catch {
      console.warn(`无法删除 ${old}，请先关闭程序后手动删除`)
    }
  }
}
