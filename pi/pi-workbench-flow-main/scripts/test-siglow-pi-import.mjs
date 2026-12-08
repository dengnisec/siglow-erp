import { readFileSync } from 'fs'
import { inflateRawSync } from 'zlib'
import XLSX from 'xlsx'

const filePath =
  process.argv[2] ||
  String.raw`C:\Users\Administrator\Nutstore\1\siglow资料库\002. 订单\XW26041501-球泡&橱柜灯&大面板\PI-XLZZ26040604.xlsx`

function readZipEntries(buffer) {
  const entries = new Map()
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
  const bytes = buffer
  let offset = 0
  while (offset + 4 <= bytes.length) {
    const sig = view.getUint32(offset, true)
    if (sig !== 0x04034b50) break
    const compMethod = view.getUint16(offset + 8, true)
    const compSize = view.getUint32(offset + 18, true)
    const nameLen = view.getUint16(offset + 26, true)
    const extraLen = view.getUint16(offset + 28, true)
    const name = new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + nameLen))
    const dataStart = offset + 30 + nameLen + extraLen
    const compressed = bytes.subarray(dataStart, dataStart + compSize)
    const raw = compMethod === 0 ? compressed : inflateRawSync(compressed)
    entries.set(name.replace(/\\/g, '/'), raw)
    offset = dataStart + compSize
  }
  return entries
}

const buf = readFileSync(filePath)
const zip = readZipEntries(buf)
const xml = new TextDecoder().decode(zip.get('xl/cellimages.xml'))
const rels = new TextDecoder().decode(zip.get('xl/_rels/cellimages.xml.rels'))
const relMap = new Map()
for (const m of rels.matchAll(/Id="(rId\d+)"[^>]*Target="([^"]+)"/g)) {
  const t = m[2].replace(/^\//, '')
  relMap.set(m[1], t.startsWith('xl/') ? t : `xl/${t}`)
}
let imageIds = 0
for (const block of xml.split(/<etc:cellImage>/)) {
  const id = block.match(/name="(ID_[A-F0-9]+)"/i)?.[1]
  const embed = block.match(/r:embed="(rId\d+)"/)?.[1]
  if (id && embed && relMap.get(embed)) imageIds++
}

const wb = XLSX.read(buf, { type: 'buffer', cellDates: true })
const ws = wb.Sheets['Sheet1']
let lines = 0
for (let r = 15; r < 200; r++) {
  const code = ws['B' + (r + 1)]?.v
  if (String(ws['A' + (r + 1)]?.v ?? '').toUpperCase().startsWith('TOTAL')) break
  if (/^\d{4,}$/.test(String(code ?? '').trim())) lines++
}

console.log('Zip image IDs mapped:', imageIds)
console.log('Product lines:', lines)
console.log('J6:', ws.J6?.v)
console.log('J7:', ws.J7?.v)
console.log('Seller F9:', ws.F9?.v)
