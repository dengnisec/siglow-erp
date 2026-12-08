import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import pngToIco from 'png-to-ico'

const root = process.cwd()
const source = path.join(root, 'build', 'icon-source.png')
const buildDir = path.join(root, 'build')
const publicDir = path.join(root, 'public')

if (!fs.existsSync(source)) {
  console.error('缺少 build/icon-source.png')
  process.exit(1)
}

const sizes = [16, 24, 32, 48, 64, 128, 256]
const pngBuffers = []

for (const size of sizes) {
  const buf = await sharp(source)
    .resize(size, size, {
      fit: 'contain',
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    })
    .png()
    .toBuffer()
  pngBuffers.push(buf)
}

const ico = await pngToIco(pngBuffers)
fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico)

const favicon32 = await sharp(source)
  .resize(32, 32, {
    fit: 'contain',
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  })
  .png()
  .toBuffer()

const favicon192 = await sharp(source)
  .resize(192, 192, {
    fit: 'contain',
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  })
  .png()
  .toBuffer()

fs.writeFileSync(path.join(publicDir, 'favicon.png'), favicon32)
fs.writeFileSync(path.join(publicDir, 'apple-touch-icon.png'), favicon192)

const assetsDir = path.join(root, 'src', 'assets')
fs.mkdirSync(assetsDir, { recursive: true })

// 顶部栏用图形标（裁切文字，避免重复显示 PALMEEDOR）
const emblemHeight = Math.round(617 * 0.58)
await sharp(source)
  .extract({ left: 0, top: 0, width: 1024, height: emblemHeight })
  .resize(128, 128, {
    fit: 'contain',
    background: { r: 255, g: 255, b: 255, alpha: 0 },
  })
  .png()
  .toFile(path.join(assetsDir, 'logo-mark.png'))

await sharp(source)
  .resize(320, null, { fit: 'inside' })
  .png()
  .toFile(path.join(assetsDir, 'logo-full.png'))

console.log('已生成 build/icon.ico、public/favicon.png、src/assets/logo-mark.png')
