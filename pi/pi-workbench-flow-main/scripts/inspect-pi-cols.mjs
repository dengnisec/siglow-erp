import XLSX from 'xlsx'
import fs from 'fs'

const filePath =
  process.argv[2] ||
  String.raw`C:\Users\Administrator\Nutstore\1\siglow资料库\002. 订单\XW26041501-球泡&橱柜灯&大面板\PI-XLZZ26040604.xlsx`

const ws = XLSX.read(fs.readFileSync(filePath), { type: 'buffer' }).Sheets['Sheet1']

// header row 15 (1-based) = index 14
console.log('Header row (r=14):')
for (let c = 0; c <= 11; c++) {
  const addr = XLSX.utils.encode_cell({ r: 14, c })
  const cell = ws[addr]
  console.log(`  col ${c} (${addr}):`, cell?.v ?? cell?.w ?? '')
}

console.log('\nData row 16 (r=15):')
for (let c = 0; c <= 11; c++) {
  const addr = XLSX.utils.encode_cell({ r: 15, c })
  const cell = ws[addr]
  console.log(`  col ${c} (${addr}):`, cell?.v ?? cell?.f ?? '')
}

// verify amount = qty * price
const qty6 = ws.G16?.v
const price7 = ws.H16?.v
const price8 = ws.I16?.v
const amt9 = ws.J16?.v
console.log('\nBy letter G16,H16,I16,J16:', qty6, price7, price8, amt9)
