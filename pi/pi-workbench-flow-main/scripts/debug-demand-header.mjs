import fs from 'fs'
import XLSX from 'xlsx'
import { isListDemandWorkbook } from '../src/lib/listDemandImport.ts'

const filePath = process.argv[2] || String.raw`c:\Users\Administrator\Desktop\List202606101252.xlsx`
const buf = fs.readFileSync(filePath)
const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)

const wb = XLSX.read(ab, { type: 'array' })
console.log('SheetNames:', wb.SheetNames)
for (const name of wb.SheetNames) {
  const ws = wb.Sheets[name]
  console.log(name, 'ref:', ws?.['!ref'])
  if (ws) {
    for (let c = 0; c <= 6; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r: 0, c })]
      console.log(' ', c, cell?.v)
    }
  }
}

console.log('isListDemandWorkbook:', isListDemandWorkbook(ab))
