import XLSX from 'xlsx'
import fs from 'fs'

const filePath = process.argv[2] || String.raw`c:\Users\Administrator\Desktop\List202606101252.xlsx`

if (!fs.existsSync(filePath)) {
  console.error('File not found:', filePath)
  process.exit(1)
}

const buf = fs.readFileSync(filePath)
const wb = XLSX.read(buf, { type: 'buffer', cellDates: true })
console.log('Sheets:', wb.SheetNames)

for (const name of wb.SheetNames) {
  const ws = wb.Sheets[name]
  const ref = ws['!ref']
  if (!ref) continue
  const range = XLSX.utils.decode_range(ref)
  console.log('\n=== Sheet:', name, 'range:', ref)

  for (let r = range.s.r; r <= Math.min(range.e.r, 30); r++) {
    const row = []
    for (let c = range.s.c; c <= Math.min(range.e.c, 15); c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })]
      if (!cell) {
        row.push('')
        continue
      }
      const v = cell.v instanceof Date ? cell.v.toISOString().slice(0, 10) : String(cell.v ?? cell.w ?? '').slice(0, 40)
      row.push(v)
    }
    if (row.some((x) => x)) console.log('R' + (r + 1) + ':', row.join(' | '))
  }
}

// json headers first row
const ws = wb.Sheets[wb.SheetNames[0]]
const json = XLSX.utils.sheet_to_json(ws, { defval: '', header: 1, raw: false })
console.log('\nFirst 5 rows as array:')
json.slice(0, 8).forEach((r, i) => console.log(i, r))
