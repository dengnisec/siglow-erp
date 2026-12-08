import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, ClipboardCheck, Download, Eye, Filter, ImageOff, ListChecks, Play, Plus, RotateCcw, Save, Search, ShieldAlert, X, XCircle, ZoomIn } from 'lucide-react'
import { all, api } from '../api'
import Modal from '../components/Modal'
import Notice from '../components/Notice'
import { Location } from '../types'
import { dialog } from '../dialog'

type CountLine = {
  id: number
  sku: string
  source_reference: string
  ean: string
  attach_barcodes: string
  product_name: string
  position_code: string
  base_uom: string
  package_quantity: string | null
  units_per_case: number
  image_url: string
  expected_quantity: string | null
  counted_quantity: string | null
  recount_quantity: string | null
  recount_reason: string
  effective_counted_quantity: string | null
  difference: string | null
  variance_reason: string
  posted_movement: number | null
  reference_unit_cost_eur: string | null
  reference_cost_status: 'base' | 'landed' | null
}

type InventoryCount = {
  id: number
  number: string
  location: number
  location_code: string
  location_kind: 'internal' | 'quarantine'
  status: 'draft' | 'counting' | 'review' | 'posted' | 'cancelled'
  status_label: string
  notes: string
  task_group: string
  risk_score: string
  risk_reasons: string[]
  blind_count: boolean
  recount_required: boolean
  workload_limit: number
  snapshot_at: string | null
  created_at: string
  line_count?: number
  target_count?: number
  target_product_ids?: number[]
  zone: number | null
  zone_code: string
  storage_bin: number | null
  storage_bin_code: string
  category: number | null
  category_name: string
  lines: CountLine[]
}

type Zone = { id: number; code: string; name: string; location: number; active: boolean }
type StorageBin = { id: number; code: string; name: string; zone: number; active: boolean }
type Category = { id: number; code: string; name_zh: string; active?: boolean }
type ScopePreview = {
  line_count: number
  within_limit: boolean
  workload_limit: number
  resolved_product_ids: number[]
  resolved_products: Array<{id:number; sku:string; reference:string; name:string}>
  sample: Array<{product_id:number; sku:string; reference:string; name:string; bin_code:string; expected_quantity:string}>
}
type RiskPlan = {
  candidate_count: number
  task_count: number
  blocked_task_count: number
  risk_threshold: string
  max_lines_per_task: number
  groups: Array<{location_id:number; location_code:string; line_count:number; risk_score:string; risk_reasons:string[]; blocked:boolean; sample_products:Array<{id:number;sku:string;name:string}>}>
}

function qty(value: string | null) {
  if (value === null || value === '') return '—'
  return Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 0 })
}

function euro(value: number) {
  return `${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`
}

function liveDifference(line: CountLine) {
  const value = line.recount_quantity ?? line.counted_quantity
  if (value === null || value === '' || line.expected_quantity === null) return null
  return Number(value) - Number(line.expected_quantity)
}

function countStatus(line: CountLine): 'pending' | 'shortage' | 'surplus' | 'matched' {
  const difference = liveDifference(line)
  if (difference === null) return 'pending'
  if (difference < 0) return 'shortage'
  if (difference > 0) return 'surplus'
  return 'matched'
}

const countStatusLabels = { pending: '待盘点', shortage: '盘亏', surplus: '盘盈', matched: '一致' }

function CountProductImage({ url, token, alt }: { url: string; token: string; alt: string }) {
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    setSrc('')
    setFailed(false)
    if (!url) return
    const controller = new AbortController()
    let objectUrl = ''
    fetch(url, { headers: { Authorization: `Token ${token}` }, signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error('图片读取失败')
        return response.blob()
      })
      .then((blob) => {
        objectUrl = URL.createObjectURL(blob)
        setSrc(objectUrl)
      })
      .catch((error) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        setFailed(true)
      })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [url, token])

  if (!url || failed) return <div className="count-image is-missing"><ImageOff size={17}/></div>
  if (!src) return <div className="count-image is-loading"><span/></div>
  return <>
    <button type="button" className="count-image has-image" title="点击放大图片" onClick={() => setExpanded(true)}>
      <img src={src} alt={alt} loading="lazy"/><ZoomIn size={13}/>
    </button>
    {expanded && createPortal(<div className="image-lightbox" role="dialog" aria-modal="true" aria-label={`${alt} 大图预览`} onClick={() => setExpanded(false)}>
      <button type="button" className="image-lightbox-close" aria-label="关闭大图" onClick={() => setExpanded(false)}><X size={24}/></button>
      <img src={src} alt={alt} onClick={(event) => event.stopPropagation()}/>
    </div>, document.body)}
  </>
}

function CountLinesTable({ count, token, onChange }: {
  count: InventoryCount
  token: string
  onChange: (countId: number, lineId: number, changes: Partial<CountLine>) => void
}) {
  const [mode, setMode] = useState<'entry' | 'checklist'>('entry')
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(100)
  const keyword = query.trim().toLowerCase()
  const statusRows = statusFilter === 'all' ? count.lines : count.lines.filter((line) => countStatus(line) === statusFilter)
  const filtered = keyword ? statusRows.filter((line) => [
    line.sku, line.source_reference, line.ean, line.attach_barcodes, line.product_name, line.position_code,
  ].some((value) => String(value || '').toLowerCase().includes(keyword))) : statusRows
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, totalPages)
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  const stats = count.lines.reduce((result, line) => {
    result[countStatus(line)] += 1
    const difference = liveDifference(line)
    if (difference !== null && difference < 0) result.shortageQuantity += Math.abs(difference)
    if (difference !== null && difference > 0) result.surplusQuantity += difference
    const cost = line.reference_unit_cost_eur === null ? null : Number(line.reference_unit_cost_eur)
    if (difference !== null && difference !== 0) {
      if (cost === null) result.unvaluedVariance += 1
      else if (difference < 0) result.shortageAmount += Math.abs(difference) * cost
      else result.surplusAmount += difference * cost
    }
    return result
  }, { pending: 0, shortage: 0, surplus: 0, matched: 0, shortageQuantity: 0, surplusQuantity: 0, shortageAmount: 0, surplusAmount: 0, unvaluedVariance: 0 })

  async function downloadChecklist() {
    const response = await fetch(`/api/v1/inventory-counts/${count.id}/download-xlsx/`, { headers: { Authorization: `Token ${token}` } })
    if (!response.ok) {
      await dialog.alert('盘点清单下载失败，请刷新后重试。')
      return
    }
    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `库存盘点清单-${count.number}.xlsx`
    link.click()
    URL.revokeObjectURL(url)
  }

  return <>
    <div className="count-view-switch">
      <div><button className={mode === 'entry' ? 'active' : ''} onClick={() => setMode('entry')}><ClipboardCheck size={15}/>盘点录入</button><button className={mode === 'checklist' ? 'active' : ''} onClick={() => setMode('checklist')}><ListChecks size={15}/>盘点清单</button></div>
      <button onClick={() => void downloadChecklist()}><Download size={15}/>下载 Excel</button>
    </div>
    <div className="count-summary-grid">
      <article><span>商品记录</span><strong>{count.lines.length}</strong><small>当前盘点范围</small></article>
      <article><span>已盘 / 待盘</span><strong>{count.lines.length - stats.pending} / {stats.pending}</strong><small>录入进度</small></article>
      <article className="is-shortage"><span>盘亏</span><strong>{stats.shortage}</strong><small>数量 {qty(String(stats.shortageQuantity))} · {euro(stats.shortageAmount)}</small></article>
      <article className="is-surplus"><span>盘盈</span><strong>{stats.surplus}</strong><small>数量 {qty(String(stats.surplusQuantity))} · {euro(stats.surplusAmount)}</small></article>
      <article className="is-matched"><span>一致</span><strong>{stats.matched}</strong><small>账实相符</small></article>
      <article className="is-net"><span>净差异金额</span><strong>{euro(stats.surplusAmount - stats.shortageAmount)}</strong><small>盘盈减盘亏</small></article>
      <article className={stats.unvaluedVariance ? 'is-warning' : ''}><span>待核价差异</span><strong>{stats.unvaluedVariance}</strong><small>金额未计入上述汇总</small></article>
    </div>
    <div className="count-toolbar">
      <label><Search size={15}/><input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1) }} placeholder="搜索货号、条码、商品名称或货位"/></label>
      {mode === 'checklist' && <select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setPage(1) }} aria-label="盘点状态"><option value="all">全部状态</option><option value="pending">待盘点</option><option value="shortage">盘亏</option><option value="surplus">盘盈</option><option value="matched">一致</option></select>}
      <span>共 {filtered.length} 条</span>
      <select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setPage(1) }} aria-label="每页数量">
        <option value={50}>每页 50 条</option><option value={100}>每页 100 条</option>
      </select>
      <button disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={15}/>上一页</button>
      <b>{currentPage} / {totalPages}</b>
      <button disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}>下一页<ChevronRight size={15}/></button>
    </div>
    {mode === 'entry' ? <div className="table-wrap count-table-wrap"><table className="count-table">
      <thead><tr><th>图片</th><th>货号</th><th>条码</th><th>附属码</th><th>商品名称</th><th>货位</th><th>单位</th><th>中包数</th><th>整箱数量</th><th>账面</th><th>实盘</th><th>差异</th><th>差异原因</th></tr></thead>
      <tbody>{visible.map((line) => { const difference = liveDifference(line); const status = countStatus(line); return <tr key={line.id} className={`count-row-${status}`}>
        <td><CountProductImage url={line.image_url} token={token} alt={line.source_reference || line.sku}/></td>
        <td><strong>{line.source_reference || '—'}</strong><small className="count-sku">SKU {line.sku}</small></td>
        <td>{line.ean || '—'}</td><td>{line.attach_barcodes || '—'}</td><td className="count-product-name">{line.product_name}</td>
        <td>{line.position_code || '—'}</td><td>{line.base_uom || '—'}</td><td>{qty(line.package_quantity)}</td><td>{line.units_per_case || '—'}</td>
        <td>{count.blind_count && count.status === 'counting' ? <span className="pill">盲盘隐藏</span> : qty(line.expected_quantity)}</td>
        <td>{count.status === 'counting'
          ? count.recount_required
            ? <input className="table-input" aria-label="二次复盘数量" type="number" min="0" step="0.001" value={line.recount_quantity ?? ''} onChange={(event) => onChange(count.id, line.id, { recount_quantity: event.target.value })}/>
            : <input className="table-input" aria-label="首次实盘数量" type="number" min="0" step="0.001" value={line.counted_quantity ?? ''} onChange={(event) => onChange(count.id, line.id, { counted_quantity: event.target.value })}/>
          : qty(line.effective_counted_quantity)}</td>
        <td><span className={`count-difference ${status}`}>{difference === null ? '—' : qty(String(difference))}</span></td>
        <td>{['counting', 'review'].includes(count.status)
          ? <input className="table-input count-reason-input" value={line.variance_reason || ''} onChange={(event) => onChange(count.id, line.id, { variance_reason: event.target.value })} placeholder={difference !== null && difference !== 0 ? '差异原因必填' : '可选'}/>
          : line.variance_reason || '—'}</td>
      </tr>})}</tbody>
    </table></div> : <div className="table-wrap count-table-wrap"><table className="count-table count-checklist-table">
      <thead><tr><th>图片</th><th>商品</th><th>货位</th><th>账面</th><th>实盘</th><th>数量差异</th><th>状态</th><th>差异原因</th><th>成本状态</th><th>参考单位成本</th><th>参考差异金额</th></tr></thead>
      <tbody>{visible.map((line) => { const difference = liveDifference(line); const status = countStatus(line); const cost = line.reference_unit_cost_eur === null ? null : Number(line.reference_unit_cost_eur); return <tr key={line.id} className={`count-row-${status}`}>
        <td><CountProductImage url={line.image_url} token={token} alt={line.source_reference || line.sku}/></td>
        <td><strong>{line.source_reference || line.sku}</strong><small className="count-sku">{line.product_name} · SKU {line.sku}</small></td>
        <td>{line.position_code || '—'}</td><td>{qty(line.expected_quantity)}</td><td>{qty(line.counted_quantity)}</td>
        <td><b className={`count-difference ${status}`}>{difference === null ? '—' : qty(String(difference))}</b></td>
        <td><span className={`count-status ${status}`}>{countStatusLabels[status]}</span></td><td>{line.variance_reason || '—'}</td>
        <td>{line.reference_cost_status === 'landed' ? '完整到岸成本' : line.reference_cost_status === 'base' ? '采购成本' : '待核价'}</td>
        <td>{cost === null ? '暂无可靠成本' : euro(cost)}</td>
        <td>{cost === null || difference === null ? '—' : euro(cost * difference)}</td>
      </tr>})}</tbody>
    </table></div>}
  </>
}

export default function InventoryCountPage({ token }: { token: string }) {
  const [rows, setRows] = useState<InventoryCount[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [detailBusy, setDetailBusy] = useState(false)
  const [locations, setLocations] = useState<Location[]>([])
  const [zones, setZones] = useState<Zone[]>([])
  const [bins, setBins] = useState<StorageBin[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [open, setOpen] = useState(false)
  const [riskPlan, setRiskPlan] = useState<RiskPlan | null>(null)
  const [scopePreview, setScopePreview] = useState<ScopePreview | null>(null)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('active')
  const [form, setForm] = useState({
    number: '', location: 0, zone: 0, storage_bin: 0, category: 0,
    product_tokens: '', target_product_ids: [] as number[], workload_limit: 100,
    blind_count: true, notes: '',
  })

  const loadDetail = async (id: number) => {
    setDetailBusy(true)
    try {
      const detail = await api<InventoryCount>(`/inventory-counts/${id}/`, token)
      setRows((current) => current.map((row) => row.id === id ? detail : row))
    } finally {
      setDetailBusy(false)
    }
  }

  const load = () => Promise.all([
    all<InventoryCount>('/inventory-counts/?summary=1', token),
    all<Location>('/locations/', token),
    all<Zone>('/warehouse-zones/', token),
    all<StorageBin>('/storage-bins/', token),
    all<Category>('/product-categories/', token),
  ]).then(([counts, locationRows, zoneRows, binRows, categoryRows]) => {
    const summaries = counts.map((count) => ({ ...count, lines: count.lines || [] }))
    const nextId = selectedId && summaries.some((count) => count.id === selectedId) ? selectedId : summaries[0]?.id || null
    setRows(summaries)
    setSelectedId(nextId)
    setLocations(locationRows)
    setZones(zoneRows)
    setBins(binRows)
    setCategories(categoryRows)
    if (nextId) void loadDetail(nextId)
  }).catch((e) => setError(e.message))

  useEffect(() => { void load() }, [token])

  const selectCount = (id: number) => {
    setSelectedId(id)
    const row = rows.find((item) => item.id === id)
    if (!row?.lines.length && Number(row?.line_count || 0) > 0) void loadDetail(id)
  }

  function openCreate() {
    const internal = locations.find((location) => location.kind === 'internal')
    setForm({
      number: `IC-${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}`,
      location: internal?.id || 0, zone: 0, storage_bin: 0, category: 0,
      product_tokens: '', target_product_ids: [], workload_limit: 100, blind_count: true, notes: '',
    })
    setScopePreview(null)
    setOpen(true)
  }

  function updateForm(changes: Partial<typeof form>) {
    setForm((current) => ({ ...current, ...changes }))
    setScopePreview(null)
  }

  async function previewScope() {
    setBusy('scope-preview'); setError('')
    try {
      const productTokens = form.product_tokens.split(/[\n,;|]+/).map((value) => value.trim()).filter(Boolean)
      const preview = await api<ScopePreview>('/inventory-counts/preview/', token, {
        method: 'POST', body: JSON.stringify({
          location: form.location, zone: form.zone || null, storage_bin: form.storage_bin || null,
          category: form.category || null, target_product_ids: form.target_product_ids,
          product_tokens: productTokens, workload_limit: form.workload_limit,
        }),
      })
      setScopePreview(preview)
      setForm((current) => ({ ...current, target_product_ids: preview.resolved_product_ids }))
    } catch (e) { setError((e as Error).message) } finally { setBusy('') }
  }

  async function createCount(event: React.FormEvent) {
    event.preventDefault()
    setBusy('create')
    setError('')
    try {
      if (!scopePreview || !scopePreview.within_limit || scopePreview.line_count < 1) {
        throw new Error('请先预览盘点范围，并确保明细数量在任务上限内且大于 0。')
      }
      await api('/inventory-counts/', token, { method: 'POST', body: JSON.stringify({
        number: form.number, location: form.location, zone: form.zone || null,
        storage_bin: form.storage_bin || null, category: form.category || null,
        target_product_ids: form.target_product_ids, workload_limit: form.workload_limit,
        blind_count: form.blind_count, notes: form.notes,
      }) })
      setOpen(false)
      setNotice(`盘点单已创建，预计 ${scopePreview.line_count} 条明细；启动后才冻结所选范围。`)
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  async function run(count: InventoryCount, action: string, body: Record<string, unknown> = {}) {
    setBusy(`${action}-${count.id}`)
    setError('')
    setNotice('')
    try {
      await api(`/inventory-counts/${count.id}/${action}/`, token, {
        method: 'POST', body: JSON.stringify(body),
      })
      await load()
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    } finally {
      setBusy('')
    }
  }

  function changeLine(countId: number, lineId: number, changes: Partial<CountLine>) {
    setRows(rows.map((count) => count.id === countId
      ? { ...count, lines: count.lines.map((line) => line.id === lineId ? { ...line, ...changes } : line) }
      : count))
  }

  async function saveLines(count: InventoryCount) {
    const lines: Array<{id:number; counted_quantity?:string|null; recount_quantity?:string|null; recount_reason?:string; variance_reason:string}> = count.lines.map((line) => ({
      id: line.id,
      ...(count.status === 'counting' ? count.recount_required
        ? { recount_quantity: line.recount_quantity, recount_reason: line.recount_reason || '' }
        : { counted_quantity: line.counted_quantity } : {}),
      variance_reason: line.variance_reason || '',
    }))
    if (count.status === 'counting' && lines.some((line) => count.recount_required
      ? line.recount_quantity === null || line.recount_quantity === ''
      : line.counted_quantity === null || line.counted_quantity === '')) {
      setError(count.recount_required ? '仍有商品没有填写二次复盘数量。' : '仍有商品没有填写实盘数量。数量为零时请填写 0。')
      return false
    }
    const saved = await run(count, 'save-lines', { lines })
    if (saved) setNotice(count.status === 'counting' ? '实盘数量已保存。' : '差异原因已保存。')
    return saved
  }

  async function generateRiskCounts() {
    setBusy('risk-generate'); setError('')
    try {
      const created = await api<InventoryCount[]>('/cycle-count-schedules/generate-risk/', token, { method: 'POST', body: JSON.stringify({ risk_threshold: 30, max_lines_per_task: 100 }) })
      setNotice('风险引擎已生成 ' + created.length + ' 张盘点任务，已按每组最多 100 条分组。')
      setRiskPlan(null)
      await load()
    } catch (e) { setError((e as Error).message) } finally { setBusy('') }
  }

  async function previewRiskCounts() {
    setBusy('risk-preview'); setError('')
    try {
      const preview = await api<RiskPlan>('/cycle-count-schedules/generate-risk/', token, {
        method: 'POST', body: JSON.stringify({ preview_only: true, risk_threshold: 30, max_lines_per_task: 100 }),
      })
      setRiskPlan(preview)
    } catch (e) { setError((e as Error).message) } finally { setBusy('') }
  }

  async function submit(count: InventoryCount) {
    if (!await saveLines(count)) return
    const latest = rows.find((row) => row.id === count.id) || count
    if (await run(latest, 'submit')) setNotice('盘点已提交审核，等待管理员复核差异并入账。')
  }

  async function addProduct(count: InventoryCount) {
    const sku = await dialog.prompt('请输入遗漏商品的完整 SKU')
    if (!sku?.trim()) return
    if (await run(count, 'add-product', { sku: sku.trim() })) setNotice(`商品 ${sku.trim()} 已加入盘点清单。`)
  }

  async function cancel(count: InventoryCount) {
    const reason = await dialog.prompt(`取消盘点单 ${count.number}\n请输入原因（至少 3 个字符）`)
    if (!reason?.trim()) return
    if (await run(count, 'cancel', { reason: reason.trim() })) setNotice('盘点单已取消，仓库冻结已解除。')
  }

  async function post(count: InventoryCount) {
    if (!await saveLines(count)) return
    if (!await dialog.confirm(`确认批准盘点单 ${count.number}？差异将生成正式库存流水。`)) return
    if (await run(count, 'post')) setNotice('盘点差异已批准入账，仓库冻结已解除。')
  }

  async function start(count: InventoryCount) {
    const scope = [count.location_code, count.zone_code, count.storage_bin_code, count.category_name].filter(Boolean).join(' / ')
    if (!await dialog.confirm(`确认启动盘点单 ${count.number}？\n范围：${scope || count.location_code}\n启动后将生成账面快照，并冻结该范围的库存变动。`)) return
    if (await run(count, 'start')) setNotice('盘点已启动，任务范围已冻结并生成账面快照。')
  }

  const keyword = query.trim().toLowerCase()
  const filteredRows = rows.filter((count) => {
    const matchesStatus = statusFilter === 'all'
      || statusFilter === 'active' && ['draft', 'counting', 'review'].includes(count.status)
      || count.status === statusFilter
    const matchesQuery = !keyword || [count.number, count.location_code, count.zone_code, count.storage_bin_code, count.category_name, count.task_group]
      .some((value) => String(value || '').toLowerCase().includes(keyword))
    return matchesStatus && matchesQuery
  })
  const selected = filteredRows.find((count) => count.id === selectedId) || filteredRows[0] || null
  const activeCount = rows.filter((count) => ['draft', 'counting', 'review'].includes(count.status)).length
  const draftCount = rows.filter((count) => count.status === 'draft').length
  const countingCount = rows.filter((count) => count.status === 'counting').length
  const reviewCount = rows.filter((count) => count.status === 'review').length
  const postedCount = rows.filter((count) => count.status === 'posted').length
  const selectedProgress = selected?.lines.length
    ? selected.lines.filter((line) => (selected.recount_required ? line.recount_quantity : line.counted_quantity) !== null).length
    : 0
  const availableZones = zones.filter((zone) => zone.location === form.location && zone.active !== false)
  const availableBins = bins.filter((bin) => (!form.zone || bin.zone === form.zone) && availableZones.some((zone) => zone.id === bin.zone) && bin.active !== false)

  function scopeText(count: InventoryCount) {
    return [count.location_code, count.zone_code, count.storage_bin_code, count.category_name].filter(Boolean).join(' · ')
  }

  function itemText(count: InventoryCount) {
    if (count.status !== 'draft') return `${count.line_count ?? count.lines.length} 项`
    if (Number(count.target_count || 0) > 0) return `预计 ${count.target_count} 项`
    return '待生成'
  }

  return <>
    <section className="panel table-panel">
      <div className="panel-head">
        <div>
          <span className="eyebrow">库存盘点</span>
          <h2>库存盘点</h2>
          <p>支持风险自动下发、ABC 循环盘点、分组工作量、盲盘和差异二次复盘；仅冻结任务指定的仓库/库位/商品范围。</p>
        </div>
        <div className="actions"><button disabled={Boolean(busy)} onClick={() => void previewRiskCounts()}><Eye size={16}/>预览风险盘点</button><button className="primary" onClick={openCreate}><Plus size={16}/>新建盘点单</button></div>
      </div>
      <Notice text={notice}/>
      <Notice text={error} kind="error"/>
      <div className="count-workbench-summary">
        <article><span>进行中</span><strong>{activeCount}</strong><small>草稿、盘点中和待审核</small></article>
        <article><span>草稿待启动</span><strong>{draftCount}</strong><small>需确认范围后启动</small></article>
        <article><span>现场盘点中</span><strong>{countingCount}</strong><small>正在录入或二次复盘</small></article>
        <article><span>待审核</span><strong>{reviewCount}</strong><small>等待管理员批准入账</small></article>
        <article><span>已入账</span><strong>{postedCount}</strong><small>已生成正式库存流水</small></article>
      </div>
      <div className="count-task-toolbar">
        <label><Search size={16}/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索盘点单、仓库、仓区、库位或分组"/></label>
        <Filter size={16}/><select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="盘点任务状态">
          <option value="active">仅看进行中</option><option value="draft">草稿</option><option value="counting">盘点中</option><option value="review">待审核</option><option value="posted">已入账</option><option value="cancelled">已取消历史</option><option value="all">全部状态</option>
        </select>
        <span>显示 {filteredRows.length} / {rows.length} 张</span>
        <button onClick={() => { setQuery(''); setStatusFilter('active') }}><RotateCcw size={15}/>重置</button>
      </div>
      {filteredRows.length === 0 && <div className="empty">当前筛选没有盘点任务</div>}
      {filteredRows.length > 0 && <div className="document-master-detail count-master-detail">
        <aside className="document-list count-task-list" aria-label="盘点任务清单">{filteredRows.map((count) => <button type="button" className={count.id === selected?.id ? 'active' : ''} key={count.id} onClick={() => selectCount(count.id)}>
          <span><b>{count.number}</b><small>{count.location_code} · {new Date(count.created_at).toLocaleDateString()}</small></span>
          <span><b>{count.status_label}</b><small>{count.task_group ? `分组 ${count.task_group}` : '独立任务'}</small></span>
          <em>{itemText(count)}</em>
        </button>)}</aside>
        <div className="document-detail">{detailBusy && selected && selected.lines.length === 0 ? <div className="empty">正在读取盘点清单…</div> : selected && <article className="work-card" key={selected.id}>
        <div className="work-head">
          <div>
            <strong>{selected.number}</strong>
            <span>{scopeText(selected)} · {selected.location_kind === 'quarantine' ? '冻结隔离区' : '可销售仓'} · 创建 {new Date(selected.created_at).toLocaleString()}{selected.task_group ? ` · 分组 ${selected.task_group}` : ''}</span>
          </div>
          <div className="actions">
            <span className="pill">{selected.status_label}</span>
            {selected.status === 'draft' && <button className="primary" disabled={Boolean(busy)} onClick={() => void start(selected)}><Play size={15}/>开始盘点</button>}
            {selected.status === 'counting' && <><button onClick={() => addProduct(selected)}><Plus size={15}/>遗漏商品</button><button disabled={Boolean(busy)} onClick={() => saveLines(selected)}><Save size={15}/>保存实盘</button><button className="primary" disabled={Boolean(busy)} onClick={() => submit(selected)}><ClipboardCheck size={15}/>提交审核</button></>}
            {selected.status === 'review' && <><button disabled={Boolean(busy)} onClick={() => saveLines(selected)}><Save size={15}/>保存原因</button><button className="primary" disabled={Boolean(busy)} onClick={() => post(selected)}><CheckCircle2 size={15}/>批准入账</button></>}
            {!['posted', 'cancelled'].includes(selected.status) && <button disabled={Boolean(busy)} onClick={() => cancel(selected)}><XCircle size={15}/>取消</button>}
          </div>
        </div>
        <div className="count-task-context">
          <article><span>任务范围</span><strong>{scopeText(selected) || selected.location_code}</strong><small>{selected.target_count ? `指定 ${selected.target_count} 个商品` : '按范围生成商品清单'}</small></article>
          <article><span>工作量</span><strong>{itemText(selected)}</strong><small>单任务上限 {selected.workload_limit}</small></article>
          <article><span>盘点进度</span><strong>{selected.status === 'draft' ? '尚未开始' : `${selectedProgress} / ${selected.lines.length}`}</strong><small>{selected.recount_required ? '二次复盘' : selected.blind_count ? '盲盘模式' : '明盘模式'}</small></article>
          <article><span>风险信息</span><strong>{Number(selected.risk_score) ? selected.risk_score : '常规任务'}</strong><small>{selected.risk_reasons?.join('、') || '无风险标签'}</small></article>
        </div>
        {selected.recount_required && selected.status === 'counting' && <div className="notice warning">首次盲盘发现差异，现进入二次复盘；账面数量继续隐藏，复盘完成后才能提交审核。</div>}
        {selected.notes && <p>{selected.notes}</p>}
        {selected.status === 'draft'
          ? <div className="empty">范围尚未生成正式明细。启动前系统会再次校验非零库存数量、任务上限和范围冲突。</div>
          : selected.status === 'cancelled'
            ? <div className="empty">该盘点单已取消，明细仅保留在数据库审计记录中，不参与当前盘点。</div>
            : <CountLinesTable count={selected} token={token} onChange={changeLine}/>} 
      </article>}</div></div>}
    </section>
    {open && <Modal title="新建库存盘点单" onClose={() => setOpen(false)}>
      <form className="form-grid count-scope-form" onSubmit={createCount}>
        <div className="count-form-intro wide-field"><ShieldAlert size={20}/><div><strong>先限定范围，再创建任务</strong><span>创建只保存草稿；启动时才生成账面快照并冻结该范围。</span></div></div>
        <label>盘点单号<input required value={form.number} onChange={(e) => updateForm({ number: e.target.value })}/></label>
        <label>仓库<select required value={form.location} onChange={(e) => updateForm({ location: Number(e.target.value), zone: 0, storage_bin: 0 })}><option value={0}>请选择</option>{locations.filter((location) => ['internal', 'quarantine'].includes(location.kind)).map((location) => <option key={location.id} value={location.id}>{location.code} · {location.name} · {location.kind === 'quarantine' ? '冻结隔离区' : '可销售仓'}</option>)}</select></label>
        <label>仓区（可选）<select value={form.zone} onChange={(e) => updateForm({ zone: Number(e.target.value), storage_bin: 0 })}><option value={0}>整个仓库</option>{availableZones.map((zone) => <option key={zone.id} value={zone.id}>{zone.code} · {zone.name}</option>)}</select></label>
        <label>库位（可选）<select value={form.storage_bin} onChange={(e) => updateForm({ storage_bin: Number(e.target.value) })}><option value={0}>全部库位</option>{availableBins.map((bin) => <option key={bin.id} value={bin.id}>{bin.code} · {bin.name}</option>)}</select></label>
        <label>商品分类（可选）<select value={form.category} onChange={(e) => updateForm({ category: Number(e.target.value) })}><option value={0}>全部分类</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.code} · {category.name_zh}</option>)}</select></label>
        <label>单任务上限<input type="number" min={1} max={500} value={form.workload_limit} onChange={(e) => updateForm({ workload_limit: Number(e.target.value) || 100 })}/></label>
        <label className="wide-field">指定商品（可选）<textarea value={form.product_tokens} onChange={(e) => updateForm({ product_tokens: e.target.value, target_product_ids: [] })} placeholder="输入 SKU、货号或 EAN；多个商品可用换行、逗号或分号分隔"/><small>留空表示按仓库、仓区、库位和分类范围盘点。</small></label>
        <label className="count-checkbox"><input type="checkbox" checked={form.blind_count} onChange={(e) => updateForm({ blind_count: e.target.checked })}/>盲盘：现场首次盘点不显示账面数量</label>
        <label className="wide-field">备注<input value={form.notes} onChange={(e) => updateForm({ notes: e.target.value })}/></label>
        <div className="count-preview-actions wide-field"><button type="button" disabled={Boolean(busy) || !form.location} onClick={() => void previewScope()}><Eye size={16}/>预览盘点范围</button><span>预览不会创建任务，也不会冻结库存。</span></div>
        {scopePreview && <div className={`count-scope-preview wide-field ${!scopePreview.within_limit || !scopePreview.line_count ? 'is-warning' : 'is-ready'}`}>
          <div><span>预计明细</span><strong>{scopePreview.line_count}</strong><small>上限 {scopePreview.workload_limit}</small></div>
          <div><span>校验结果</span><strong>{scopePreview.line_count < 1 ? '范围为空' : scopePreview.within_limit ? '可以创建' : '超过上限'}</strong><small>{scopePreview.resolved_product_ids.length ? `已指定 ${scopePreview.resolved_product_ids.length} 个商品` : '按范围生成'}</small></div>
          <ul>{scopePreview.sample.map((item) => <li key={`${item.product_id}-${item.bin_code}`}><b>{item.reference || item.sku}</b><span>{item.name}</span><em>{item.bin_code || '整仓'} · {qty(item.expected_quantity)}</em></li>)}</ul>
          {!scopePreview.within_limit && <p><AlertTriangle size={15}/>请缩小仓区、库位、分类或指定商品，或者合理调整任务上限。</p>}
        </div>}
        <div className="form-actions"><button type="button" onClick={() => setOpen(false)}>取消</button><button className="primary" disabled={Boolean(busy) || !scopePreview?.within_limit || !scopePreview?.line_count}>创建盘点草稿</button></div>
      </form>
    </Modal>}
    {riskPlan && <Modal title="风险盘点下发预览" onClose={() => setRiskPlan(null)}>
      <div className="risk-plan-summary">
        <article><span>风险候选</span><strong>{riskPlan.candidate_count}</strong><small>达到阈值的商品</small></article>
        <article><span>将创建任务</span><strong>{riskPlan.task_count}</strong><small>每组最多 {riskPlan.max_lines_per_task} 条</small></article>
        <article><span>冲突跳过</span><strong>{riskPlan.blocked_task_count}</strong><small>已有活动盘点范围</small></article>
      </div>
      <div className="risk-plan-list">{riskPlan.groups.map((group, index) => <article key={`${group.location_id}-${index}`} className={group.blocked ? 'is-blocked' : ''}>
        <div><strong>{group.location_code} · 第 {index + 1} 组</strong><span>{group.line_count} 项 · 风险 {group.risk_score}</span></div>
        <p>{group.risk_reasons.join('、')}</p><small>{group.blocked ? '已有相交活动任务，本组不会创建' : group.sample_products.map((product) => product.sku).join('、')}</small>
      </article>)}</div>
      {riskPlan.task_count === 0 && <div className="notice warning">没有可下发的新任务；候选范围为空或已被活动任务覆盖。</div>}
      <div className="form-actions"><button onClick={() => setRiskPlan(null)}>关闭</button><button className="primary" disabled={Boolean(busy) || riskPlan.task_count === 0} onClick={() => void generateRiskCounts()}><Play size={16}/>确认下发 {riskPlan.task_count} 张任务</button></div>
    </Modal>}
  </>
}
