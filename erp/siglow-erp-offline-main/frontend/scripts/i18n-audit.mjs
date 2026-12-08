import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const srcRoot = path.join(root, 'src')
const backendRoot = path.resolve(root, '..', 'backend')
const outDir = path.join(srcRoot, 'localization')
const reportDir = path.join(root, 'localization-report')
const hasHan = /\p{Script=Han}/u
const codeLike = /(?:=>|@transaction|\$\{|<\/?|\/>|`|\b(?:def|return|const|function|class|raise|from|import|for|if|else|try|except|serializer|queryset|objects|create_movement|await|async|export|value|onChange|setNotice)\b|[{};<>=]|\.objects|\.Status|\.filter|\.save|\.create|\.get\()/i

function isLikelyUiText(value) {
  return value.length > 0
    && value.length <= 160
    && (value.match(/\n/g)?.length ?? 0) <= 1
    && hasHan.test(value)
    && !codeLike.test(value)
}

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map(async entry => {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      if (['migrations', '__pycache__'].includes(entry.name)) return []
      return walk(full)
    }
    if (/^test.*\.py$|^tests\.py$|seed_demo\.py$/.test(entry.name)) return []
    return /\.(ts|tsx|py)$/.test(entry.name) ? [full] : []
  }))
  return nested.flat()
}

function collectUnits(source) {
  const units = new Set()
  const add = raw => {
    const value = raw.replace(/\\n/g, '\n').trim()
    if (/\{[^}]+\}/.test(value)) {
      for (const fragment of value.split(/\{[^}]+\}/g)) add(fragment)
      return
    }
    if (isLikelyUiText(value)) units.add(value)
  }
  for (const quoted of [/'(?<value>(?:\\.|[^'\\])*)'/g, /"(?<value>(?:\\.|[^"\\])*)"/g]) {
    for (const match of source.matchAll(quoted)) add(match.groups?.value ?? '')
  }
  for (const match of source.matchAll(/`(?<value>(?:\\.|[^`\\])*)`/g)) {
    const template = match.groups?.value ?? ''
    for (const fragment of template.split(/\$\{[\s\S]*?\}/g)) add(fragment)
  }
  const jsxText = /(?:>|\})(?<value>[^<>\{\}]*\p{Script=Han}[^<>\{\}]*)(?:<|\{)/gu
  for (const match of source.matchAll(jsxText)) {
    const value = (match.groups?.value ?? '').replace(/\s+/g, ' ').trim()
    if (value) units.add(value)
  }
  return units
}

const curated = {
  '编码': { en: 'Code', it: 'Codice' },
  '中': { en: 'Medium', it: 'Medio' },
  '状态': { en: 'Status', it: 'Stato' },
  '阶段已添加。': { en: 'Stage added.', it: 'Fase aggiunta.' },
  '要求交付日期': { en: 'Required delivery date', it: 'Data di consegna richiesta' },
  '一、客户与来源': { en: '1. Customer and source', it: '1. Cliente e origine' },
  '已产生库存流水': { en: 'Stock movement created', it: 'Movimento di magazzino generato' },
  '已创建价目表': { en: 'Price list created', it: 'Listino prezzi creato' },
  '已创建在途货物': { en: 'Inbound shipment created', it: 'Spedizione in entrata creata' },
  '已导入，共': { en: 'Imported, total', it: 'Importati, totale' },
  '已发未开票': { en: 'Shipped, not invoiced', it: 'Spedito, non fatturato' },
  '已分配或正在配货': { en: 'Allocated or being picked', it: 'Allocato o in preparazione' },
  '已加入盘点清单。': { en: 'Added to the stock count list.', it: 'Aggiunto alla lista di inventario.' },
}

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

function batches(units) {
  const result = []
  let batch = []
  let size = 0
  for (const unit of units) {
    const nextSize = size + unit.length + 20
    if (batch.length && (batch.length >= 40 || nextSize > 1500)) {
      result.push(batch)
      batch = []
      size = 0
    }
    batch.push(unit)
    size += unit.length + 20
  }
  if (batch.length) result.push(batch)
  return result
}

function protect(value) {
  const tokens = []
  const protectedValue = value.replace(/\$\{[^}]+\}|https?:\/\/\S+|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|\b(?:SKU|EAN|VAT|SDI|DDT|PI|RFQ|ERP|CSV|PDF|PANDA|ARCHIVIO|EUR|USD|CNY|FOB|DDP|EXW|ETA|ETD|FIFO|CI\/PL|XLS)\b/g, token => {
    const marker = `[[[X${tokens.length.toString().padStart(3, '0')}]]]`
    tokens.push(token)
    return marker
  })
  return { protectedValue, tokens }
}

function restore(value, tokens) {
  return tokens.reduce((result, token, index) => {
    const marker = new RegExp(`\\[\\[\\[X${index.toString().padStart(3, '0')}\\]\\]\\]`, 'g')
    return result.replace(marker, token)
  }, value).trim()
}

async function translateBatch(units, target) {
  const protectedUnits = units.map(protect)
  const payload = protectedUnits.map((unit, index) => `[[[U${index.toString().padStart(3, '0')}]]]${unit.protectedValue}`).join('\n')
  const url = new URL('https://translate.googleapis.com/translate_a/single')
  url.search = new URLSearchParams({ client: 'gtx', sl: 'zh-CN', tl: target, dt: 't', q: payload }).toString()
  let lastError
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const body = await response.json()
      const translated = body[0].map(segment => segment[0]).join('')
      const matches = [...translated.matchAll(/\[\[\[U(\d{3})\]\]\]\s*([\s\S]*?)(?=\n?\[\[\[U\d{3}\]\]\]|$)/g)]
      if (matches.length !== units.length) throw new Error(`expected ${units.length} units, received ${matches.length}`)
      return matches.map(match => restore(match[2], protectedUnits[Number(match[1])].tokens))
    } catch (error) {
      lastError = error
      await wait(attempt * 750)
    }
  }
  if (units.length > 1) {
    const middle = Math.ceil(units.length / 2)
    return [
      ...await translateBatch(units.slice(0, middle), target),
      ...await translateBatch(units.slice(middle), target),
    ]
  }
  if (units.length === 1) {
    const url = new URL('https://translate.googleapis.com/translate_a/single')
    url.search = new URLSearchParams({ client: 'gtx', sl: 'zh-CN', tl: target, dt: 't', q: protectedUnits[0].protectedValue }).toString()
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const body = await response.json()
    const value = body[0].map(segment => segment[0]).join('')
    return [restore(value, protectedUnits[0].tokens)]
  }
  throw lastError
}

async function generate() {
  const backendInterfaceFiles = new Set([
    'analytics.py', 'dashboard.py', 'views.py', 'serializers.py', 'services.py', 'permissions.py',
    'count_documents.py', 'quotation_documents.py', 'commercial_documents.py', 'packing_documents.py',
    'imports.py', 'product_images.py',
  ])
  const backendFiles = (await walk(backendRoot)).filter(file => backendInterfaceFiles.has(path.basename(file)))
  const files = [...await walk(srcRoot), ...backendFiles]
  const units = new Set()
  for (const file of files) {
    const source = await readFile(file, 'utf8')
    for (const unit of collectUnits(source)) units.add(unit)
  }
  const ordered = [...units].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  let existing = {}
  try {
    existing = JSON.parse(await readFile(path.join(outDir, 'messages.generated.json'), 'utf8'))
  } catch {}
  const translated = Object.fromEntries(ordered.map(unit => [unit, existing[unit] ?? { en: '', it: '' }]))
  for (const target of ['en', 'it']) {
    const pending = ordered.filter(unit => !translated[unit][target])
    const groups = batches(pending)
    if (!groups.length) {
      process.stdout.write(`${target} already complete\n`)
      continue
    }
    for (let index = 0; index < groups.length; index += 1) {
      const values = await translateBatch(groups[index], target)
      groups[index].forEach((unit, unitIndex) => { translated[unit][target] = values[unitIndex] })
      await writeFile(path.join(outDir, 'messages.generated.json'), `${JSON.stringify(translated, null, 2)}\n`, 'utf8')
      process.stdout.write(`${target} ${index + 1}/${groups.length}\n`)
      await wait(120)
    }
  }
  for (const [source, targets] of Object.entries(curated)) {
    if (translated[source]) translated[source] = targets
  }
  await mkdir(outDir, { recursive: true })
  await mkdir(reportDir, { recursive: true })
  await writeFile(path.join(outDir, 'messages.generated.json'), `${JSON.stringify(translated, null, 2)}\n`, 'utf8')
  const records = ordered.flatMap((source, index) => ['en', 'it'].map(target => ({
    id: `ui-${index.toString().padStart(4, '0')}-${target}`,
    url: 'siglow-erp://frontend',
    source_locale: 'zh-CN',
    target_locale: target === 'en' ? 'en-GB' : 'it-IT',
    role: 'interface',
    source,
    target: translated[source][target],
    source_hash: `sha256:${createHash('sha256').update(source).digest('hex')}`,
    stage: translated[source][target] ? 'validated' : 'context_blocked',
    validation_errors: translated[source][target] ? [] : ['empty target'],
  })))
  await writeFile(path.join(reportDir, 'translation-units.jsonl'), `${records.map(record => JSON.stringify(record)).join('\n')}\n`, 'utf8')
  console.log(`generated ${ordered.length} source units and ${records.length} locale units`)
}

async function audit() {
  const generated = JSON.parse(await readFile(path.join(outDir, 'messages.generated.json'), 'utf8'))
  const failures = []
  for (const [source, targets] of Object.entries(generated)) {
    for (const locale of ['en', 'it']) {
      const target = targets[locale]
      if (!target) failures.push(`${locale}: empty target for ${source}`)
      if (target && hasHan.test(target)) failures.push(`${locale}: source-language residual in ${target}`)
      for (const token of source.match(/\b(?:SKU|EAN|VAT|SDI|DDT|PI|RFQ|ERP|CSV|PDF|PANDA|ARCHIVIO|EUR|USD|CNY|FOB|DDP|EXW|ETA|ETD|FIFO|CI\/PL|XLS)\b/g) ?? []) {
        if (!target.includes(token)) failures.push(`${locale}: missing protected token ${token} in ${source}`)
      }
    }
  }
  console.log(JSON.stringify({ sources: Object.keys(generated).length, localeUnits: Object.keys(generated).length * 2, failures: failures.length }, null, 2))
  if (failures.length) {
    console.error(failures.slice(0, 100).join('\n'))
    process.exitCode = 1
  }
}

if (process.argv.includes('--generate')) await generate()
else await audit()
