import XLSX from 'xlsx'
import fs from 'fs'

const filePath =
  process.argv[2] ||
  String.raw`C:\Users\Administrator\Nutstore\1\siglow资料库\002. 订单\XW26041501-球泡&橱柜灯&大面板\PI-XLZZ26040604.xlsx`

const buf = fs.readFileSync(filePath)
const ws = XLSX.read(buf, { type: 'buffer', cellDates: true }).Sheets['Sheet1']

for (let r = 58; r <= 62; r++) {
  const row = []
  for (let c = 0; c <= 10; c++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c })]
    row.push(cell ? String(cell.v ?? cell.f ?? '').slice(0, 30) : '')
  }
  console.log('R' + (r + 1), row.join(' | '))
}

// header labels row
for (let c = 0; c <= 10; c++) {
  const cell = ws[XLSX.utils.encode_cell({ r: 13, c })]
  console.log('Header col', c, cell?.v ?? cell?.w)
}

// meta cells
for (const addr of ['J6', 'J7', 'F8', 'A8']) {
  console.log(addr, ws[addr]?.v)
}
