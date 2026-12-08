import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execSync } from 'node:child_process'

const root = process.cwd()
const releaseDir = path.join(root, 'release')
const desktopDir = path.join(os.homedir(), 'Desktop')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const version = pkg.version

const unpackedDir = path.join(releaseDir, 'win-unpacked')
const unpackedExe = path.join(unpackedDir, 'PI工作台.exe')

if (!fs.existsSync(unpackedExe)) {
  console.error('未找到打包结果，请先运行: npm run pack:desktop')
  process.exit(1)
}

const folderName = `PI-Workbench-v${version}`
const stagingDir = path.join(releaseDir, folderName)
const readmePath = path.join(stagingDir, '使用说明.txt')
const zipPath = path.join(desktopDir, `${folderName}.zip`)

fs.rmSync(stagingDir, { recursive: true, force: true })
fs.cpSync(unpackedDir, stagingDir, { recursive: true })

fs.writeFileSync(
  readmePath,
  `PI 工作台 v${version} — 使用说明
================================

【安装】
1. 解压本 zip 到任意位置（建议：D:\\Programs\\PI-Workbench-v${version}）
2. 不要只复制 PI工作台.exe，必须保留整个文件夹及其中所有文件

【启动】
双击文件夹内的「PI工作台.exe」

【数据存放】
程序数据保存在：文档\\PI工作台\\数据
与程序文件夹分开，卸载程序不会自动删除业务数据

【备份】
点击左上角 Logo → 系统设置 → 备份 / 恢复

【常见问题】
- 双击没反应 / 闪退：确认是否解压了完整文件夹，而不是单独一个 exe
- 杀毒软件拦截：添加信任后重试
- 需要更新：用新版本 zip 解压到新文件夹，在系统设置中恢复备份即可

`,
  'utf8',
)

fs.rmSync(zipPath, { force: true })
execSync(
  `powershell -NoProfile -Command "Compress-Archive -Path '${stagingDir.replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force"`,
  { stdio: 'inherit' },
)

const sizeMb = (fs.statSync(zipPath).size / 1024 / 1024).toFixed(1)
console.log('')
console.log(`已生成分发包: ${zipPath} (${sizeMb} MB)`)
console.log('')
console.log('发给同事: 把 zip 通过微信/邮件/网盘发送，对方解压后双击 PI工作台.exe')
