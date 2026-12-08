import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import pngToIco from 'png-to-ico'

const root = process.cwd()
const buildDir = path.join(root, 'build')
fs.mkdirSync(buildDir, { recursive: true })

const svg = `
<svg width="256" height="256" viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg">
  <rect width="256" height="256" rx="48" fill="#1e3a5f"/>
  <rect x="48" y="72" width="8" height="96" fill="#ffffff"/>
  <rect x="64" y="72" width="4" height="96" fill="#ffffff"/>
  <rect x="76" y="72" width="12" height="96" fill="#ffffff"/>
  <rect x="96" y="72" width="6" height="96" fill="#ffffff"/>
  <rect x="110" y="72" width="10" height="96" fill="#ffffff"/>
  <rect x="128" y="72" width="4" height="96" fill="#ffffff"/>
  <rect x="140" y="72" width="14" height="96" fill="#ffffff"/>
  <rect x="162" y="72" width="6" height="96" fill="#ffffff"/>
  <rect x="176" y="72" width="8" height="96" fill="#ffffff"/>
  <rect x="192" y="72" width="4" height="96" fill="#ffffff"/>
  <rect x="204" y="72" width="10" height="96" fill="#ffffff"/>
  <text x="128" y="206" text-anchor="middle" fill="#93c5fd" font-family="Segoe UI, Arial, sans-serif" font-size="28" font-weight="700">EAN</text>
</svg>
`

const pngSource = path.join(buildDir, 'ean-icon-source.png')
await sharp(Buffer.from(svg)).png().toFile(pngSource)

const sizes = [16, 24, 32, 48, 64, 128, 256]
const pngBuffers = []
for (const size of sizes) {
  const buf = await sharp(pngSource)
    .resize(size, size, { fit: 'contain', background: { r: 30, g: 58, b: 95, alpha: 1 } })
    .png()
    .toBuffer()
  pngBuffers.push(buf)
}

const ico = await pngToIco(pngBuffers)
fs.writeFileSync(path.join(buildDir, 'ean-icon.ico'), ico)
console.log('已生成 build/ean-icon.ico')
