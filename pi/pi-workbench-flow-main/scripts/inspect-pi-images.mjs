import fs from 'fs'
import { inflateRawSync } from 'zlib'

const filePath =
  process.argv[2] ||
  String.raw`C:\Users\Administrator\Nutstore\1\siglow资料库\002. 订单\XW26041501-球泡&橱柜灯&大面板\PI-XLZZ26040604.xlsx`

function readZipEntries(buffer) {
  const entries = new Map()
  let offset = 0
  while (offset < buffer.length - 4) {
    const sig = buffer.readUInt32LE(offset)
    if (sig !== 0x04034b50) break
    const compMethod = buffer.readUInt16LE(offset + 8)
    const compSize = buffer.readUInt32LE(offset + 18)
    const nameLen = buffer.readUInt16LE(offset + 26)
    const extraLen = buffer.readUInt16LE(offset + 28)
    const name = buffer.subarray(offset + 30, offset + 30 + nameLen).toString('utf8')
    const dataStart = offset + 30 + nameLen + extraLen
    const data = buffer.subarray(dataStart, dataStart + compSize)
    let raw = data
    if (compMethod === 8) raw = inflateRawSync(data)
    entries.set(name, raw)
    offset = dataStart + compSize
  }
  return entries
}

const buf = fs.readFileSync(filePath)
const zip = readZipEntries(buf)

const rels = zip.get('xl/_rels/cellimages.xml.rels')?.toString('utf8') ?? ''
console.log('cellimages rels:\n', rels)

const cellImages = zip.get('xl/cellimages.xml')?.toString('utf8') ?? ''
const ids = [...cellImages.matchAll(/name="(ID_[A-F0-9]+)"/gi)]
console.log('\nImage IDs count:', ids.length)
console.log('Sample IDs:', ids.slice(0, 5).map((m) => m[1]))

// count unique rId embeds per image id
for (const m of ids.slice(0, 3)) {
  const id = m[1]
  const chunk = cellImages.slice(m.index, m.index + 800)
  const embed = chunk.match(/r:embed="(rId\d+)"/)?.[1]
  const target = rels.match(new RegExp(`Id="${embed}"[^>]*Target="([^"]+)"`))?.[1]
  console.log(id, '->', embed, '->', target)
}

// count rows with data
import XLSX from 'xlsx'
const wb = XLSX.read(buf, { type: 'buffer', cellDates: true })
const ws = wb.Sheets[wb.SheetNames[0]]
let dataRows = 0
for (let r = 15; r < 200; r++) {
  const code = ws['B' + (r + 1)]?.v
  if (code && String(code).trim()) dataRows++
  else if (r > 20 && !code) break
}
console.log('\nData rows from B column:', dataRows)
