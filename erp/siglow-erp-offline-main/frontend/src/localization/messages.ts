import generated from './messages.generated.json'
import type { Locale } from '../i18n'

type Targets = { en: string; it: string }

const curatedBusinessTerms: Record<string, Targets> = {
  '应用期间': { en: 'Apply period', it: 'Applica periodo' },
  '期间统计': { en: 'Period statistics', it: 'Statistiche del periodo' },
  '期间经营表现': { en: 'Period performance', it: 'Andamento del periodo' },
  '上期': { en: 'Previous period', it: 'Periodo precedente' },
  '回款': { en: 'Receipts', it: 'Incassi' },
  '回款金额': { en: 'Receipts', it: 'Importo incassato' },
  '回款率': { en: 'Collection rate', it: 'Tasso di incasso' },
  '商业闭环漏斗': { en: 'Business conversion funnel', it: 'Funnel del ciclo commerciale' },
  '执行与待办': { en: 'Execution and tasks', it: 'Esecuzione e attività' },
  '行动中心': { en: 'Action centre', it: 'Centro operativo' },
  '断点': { en: 'Process gap', it: 'Interruzione di processo' },
  '履约率': { en: 'Fulfilment rate', it: 'Tasso di evasione' },
  '待配货': { en: 'Awaiting picking', it: 'In attesa di prelievo' },
  '创建配货单': { en: 'Create picking list', it: 'Crea lista di prelievo' },
  '货位': { en: 'Bin', it: 'Ubicazione' },
  '逾期': { en: 'Overdue', it: 'Scaduto' },
  '进行中': { en: 'In progress', it: 'In corso' },
  '采集于': { en: 'Captured at', it: 'Acquisito il' },
  '操作': { en: 'Actions', it: 'Azioni' },
  '搜索单号或说明': { en: 'Search document number or description', it: 'Cerca numero documento o descrizione' },
  '更新': { en: 'Updated', it: 'Aggiornato' },
  '已完成': { en: 'Completed', it: 'Completato' },
  '阶段': { en: 'Stage', it: 'Fase' },
}

const translated = { ...(generated as Record<string, Targets>), ...curatedBusinessTerms }

const englishInterface: Record<string, Record<Locale, string>> = {
  'ACTION CENTRE': { zh: '行动中心', en: 'Action centre', it: 'Centro operativo' },
  'AUDIT TRAIL': { zh: '审计记录', en: 'Audit trail', it: 'Registro di audit' },
  'TREASURY': { zh: '资金管理', en: 'Treasury', it: 'Tesoreria' },
  'SALES COMMISSION': { zh: '销售佣金', en: 'Sales commission', it: 'Provvigioni di vendita' },
  'CUSTOMER MASTER': { zh: '客户主数据', en: 'Customer master', it: 'Anagrafica clienti' },
  'SUPPLY VISIBILITY': { zh: '供应可视化', en: 'Supply visibility', it: 'Visibilità approvvigionamenti' },
  'FIXED ASSETS': { zh: '固定资产', en: 'Fixed assets', it: 'Cespiti' },
  'INTEGRATION CONTROL': { zh: '接口控制', en: 'Integration control', it: 'Controllo integrazioni' },
  'INTEGRATION QUEUE': { zh: '接口队列', en: 'Integration queue', it: 'Coda integrazioni' },
  'RECEIPT REGISTER': { zh: '回执登记', en: 'Receipt register', it: 'Registro ricevute' },
  'ACCOUNTS PAYABLE': { zh: '应付账款', en: 'Accounts payable', it: 'Debiti fornitori' },
  'PAYMENT APPROVAL': { zh: '付款审批', en: 'Payment approval', it: 'Approvazione pagamenti' },
  'PAYMENT EXECUTION': { zh: '付款执行', en: 'Payment execution', it: 'Esecuzione pagamenti' },
  'MASTER DATA': { zh: '基础资料', en: 'Master data', it: 'Dati anagrafici' },
  'SALES PRICING': { zh: '销售定价', en: 'Sales pricing', it: 'Prezzi di vendita' },
  'WHOLESALE ERP': { zh: '批发业务 ERP', en: 'Wholesale ERP', it: 'ERP per il commercio all’ingrosso' },
}

const replacementKeys = Object.keys(translated)
  .filter(key => key.length >= 4 && !key.includes('${'))
  .sort((left, right) => right.length - left.length)

const shortDynamicKeys = [
  '已确认', '未分配', '未设置', '进行中', '采集于', '货位', '逾期', '警告', '已超过', '搜索', '选择',
  '票', '张', '批', '条', '件', '项', '天',
]

function preserveOuterWhitespace(source: string, translatedValue: string) {
  const leading = source.match(/^\s*/)?.[0] ?? ''
  const trailing = source.match(/\s*$/)?.[0] ?? ''
  return `${leading}${translatedValue}${trailing}`
}

export function translateUiText(source: string, locale: Locale) {
  const core = source.trim()
  if (!core) return source
  const english = englishInterface[core]
  if (english) return preserveOuterWhitespace(source, english[locale])
  if (locale === 'zh') return source
  const unfinishedOrder = core.match(/^订单\s+(.+?)\s+(?:交付尚未完成|尚未完成交付)$/)
  if (unfinishedOrder) {
    const value = locale === 'en'
      ? `Order ${unfinishedOrder[1]} delivery is not complete`
      : `La consegna dell’ordine ${unfinishedOrder[1]} non è completa`
    return preserveOuterWhitespace(source, value)
  }
  const updatedAt = core.match(/^(.+?)\s+更新$/)
  if (updatedAt) {
    const value = locale === 'en' ? `${updatedAt[1]} Updated` : `${updatedAt[1]} Aggiornato`
    return preserveOuterWhitespace(source, value)
  }
  const stageCount = core.match(/^(\d+)\s*个阶段$/)
  if (stageCount) {
    const count = Number(stageCount[1])
    const value = locale === 'en'
      ? `${count} ${count === 1 ? 'stage' : 'stages'}`
      : `${count} ${count === 1 ? 'fase' : 'fasi'}`
    return preserveOuterWhitespace(source, value)
  }
  const completedCount = core.match(/^(\d+)\/(\d+)\s*已完成$/)
  if (completedCount) {
    const value = locale === 'en'
      ? `${completedCount[1]}/${completedCount[2]} completed`
      : `${completedCount[1]}/${completedCount[2]} completate`
    return preserveOuterWhitespace(source, value)
  }
  const exact = translated[core]?.[locale]
  if (exact) return preserveOuterWhitespace(source, exact)
  if (!/[\u3400-\u9fff]/.test(core)) return source

  let result = core
  for (const key of replacementKeys) {
    if (!result.includes(key)) continue
    const target = translated[key]?.[locale]
    if (target) result = result.split(key).join(target)
  }
  for (const key of shortDynamicKeys) {
    if (!result.includes(key)) continue
    const target = translated[key]?.[locale]
    if (target) result = result.split(key).join(target)
  }
  return preserveOuterWhitespace(source, result)
}

export function translateWeatherLabel(source: string, locale: Locale) {
  if (locale === 'zh') return source
  const replacements: Record<string, Targets> = {
    '中国': { en: 'China', it: 'Cina' },
    '海宁': { en: 'Haining', it: 'Haining' },
    '意大利': { en: 'Italy', it: 'Italia' },
    '米兰': { en: 'Milan', it: 'Milano' },
    '晴': { en: 'Clear', it: 'Sereno' },
    '多云': { en: 'Cloudy', it: 'Nuvoloso' },
    '有雾': { en: 'Foggy', it: 'Nebbia' },
    '有雨': { en: 'Rain', it: 'Pioggia' },
    '有雪': { en: 'Snow', it: 'Neve' },
    '阵雨': { en: 'Showers', it: 'Rovesci' },
    '阵雪': { en: 'Snow showers', it: 'Rovesci di neve' },
    '雷雨': { en: 'Thunderstorms', it: 'Temporali' },
    '天气变化': { en: 'Weather changes', it: 'Variazioni meteo' },
    '天气暂不可用': { en: 'Weather unavailable', it: 'Meteo non disponibile' },
  }
  let result = source
  for (const [key, value] of Object.entries(replacements)) result = result.split(key).join(value[locale])
  return result
}

export function hasSourceLanguage(value: string) {
  return /[\u3400-\u9fff]/.test(value)
}
