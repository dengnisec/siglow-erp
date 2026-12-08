import XLSX from 'xlsx'
import fs from 'fs'

const filePath =
  process.argv[2] ||
  String.raw`C:\Users\Administrator\Nutstore\1\siglow资料库\002. 订单\XW26041501-球泡&橱柜灯&大面板\PI-XLZZ26040604.xlsx`

if (!fs.existsSync(filePath)) {
  console.error('File not found:', filePath)
  process.exit(1)
}

const wb = XLSX.readFile(filePath, { cellDates: true, cellImages: true })
console.log('Sheets:', wb.SheetNames)
console.log('Workbook keys:', Object.keys(wb))

for (const name of wb.SheetNames) {
  const ws = wb.Sheets[name]
  const range = XLSX.utils.decode_range(ws['!ref'] || 'A1')
  console.log('\n=== Sheet:', name, 'range:', ws['!ref'])
  console.log('Sheet keys sample:', Object.keys(ws).filter((k) => !k.startsWith('!')).slice(0, 20))

  for (let r = 0; r <= Math.min(range.e.r, 30); r++) {
    const row = []
    for (let c = 0; c <= Math.min(range.e.c, 20); c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })]
      if (!cell) {
        row.push('')
        continue
      }
      const extra = cell.l ? `[link:${cell.l.Target?.slice?.(0, 30)}]` : ''
      row.push(String(cell.v ?? '').slice(0, 50) + extra)
    }
    if (row.some((x) => x)) console.log('R' + r + ':', row.join(' | '))
  }
}

// Check for images in workbook (xlsx embedded)
if (wb.Workbook?.WBProps) console.log('\nWBProps:', wb.Workbook.WBProps)
