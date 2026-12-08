import fs from 'fs'
import { demandNoFromFileName, isListDemandWorkbook, parseListDemandExcel } from '../src/lib/listDemandImport.ts'

const filePath = process.argv[2] || String.raw`c:\Users\Administrator\Desktop\List202606101252.xlsx`
const buf = fs.readFileSync(filePath)

console.log('demandNo:', demandNoFromFileName(filePath.split(/[/\\]/).pop() ?? ''))
console.log('isListDemand:', isListDemandWorkbook(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)))

const file = new File([buf], filePath.split(/[/\\]/).pop() ?? 'test.xlsx', {
  type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
})

const parsed = await parseListDemandExcel(file)
console.log('Parsed demandNo:', parsed.demandNo)
console.log('Lines:', parsed.lineCount)
console.log('First:', parsed.rows[0])
console.log('Last:', parsed.rows[parsed.rows.length - 1])
