import * as XLSX from 'xlsx'
import { readFileSync } from 'fs'

const path =
  'c:/Users/Administrator/Nutstore/1/siglow资料库/清关资料 DOCUMENTI PER SDOGANARE/20260429 Documents of 9st Shiment - 1 container/Invoice & Packing List/26XL013-INV&PL-40HQ-ZCSU7941662.xls'

const buffer = readFileSync(path)
const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true })
const ci = wb.Sheets['CI']
const rows = XLSX.utils.sheet_to_json(ci, { header: 1, defval: '' })
console.log('CI rows', rows.length)
console.log('Row 6:', rows[6])
console.log('Row 15:', rows[15])
