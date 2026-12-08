import fs from 'fs'
import { inflateRawSync } from 'zlib'

const filePath =
  process.argv[2] ||
  String.raw`C:\Users\Administrator\Nutstore\1\siglow资料库\002. 订单\XW26041501-球泡&橱柜灯&大面板\PI-XLZZ26040604.xlsx`

function readZipEntries(buffer) {
  const entries = []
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
    entries.push({ name, raw, size: raw.length })
    offset = dataStart + compSize
  }
  return entries
}

const buf = fs.readFileSync(filePath)
const entries = readZipEntries(buf)
console.log('Total zip entries:', entries.length)
for (const e of entries) {
  if (/image|media|cell|disp|drawing|rels/i.test(e.name)) {
    console.log(e.name, e.size)
    if (/\.xml$/i.test(e.name) && e.size < 50000) {
      console.log(e.raw.toString('utf8').slice(0, 2000))
      console.log('---')
    }
  }
}
