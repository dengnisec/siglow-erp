import { useEffect, useState } from 'react'
import { Database, FolderSearch, Upload } from 'lucide-react'
import { all, api } from '../api'
import Notice from '../components/Notice'
import { dialog } from '../dialog'

type Batch = {
  id: number
  original_filename: string
  status: string
  total_rows: number
  valid_rows: number
  error_rows: number
  created_at: string
  rows: {row_number: number; errors: string[]}[]
}

type SourceKind = 'panda' | 'archive'
type SourcePreview = {
  source_type: SourceKind
  source_path: string
  source_modified_at: string
  source_size: number
  source_sha256: string
  read_only: boolean
  counts?: Record<string, number>
  shipment_rows?: number
  supported_invoice_workbooks?: number
  unsupported_xls_workbooks?: number
  unsupported_reason?: string
}
type SourceSnapshot = {
  id: number
  source_type: SourceKind
  status: string
  total_records: number
  matched_records: number
  warning_records: number
  error_records: number
  created_at: string
}
type CustomerCategory = {id:number;code:string;name:string;active:boolean}
type PandaCategoryMapping = {source_id:string;customer_count:number;category_id:number|null;category_code:string;category_name:string;mapped:boolean}
type PandaCategoryMappingState = {snapshot_id:number;customer_category_mappings:PandaCategoryMapping[];unresolved_customer_category_source_ids:string[];unresolved_customer_category_count:number;can_promote_customers:boolean}
type PandaPromotion = PandaCategoryMappingState & {
  snapshot_id: number
  already_promoted?: boolean
  promoted_products?: number
  products?: number
  customers?: number
  suppliers?: number
  negative_stock?: number
  zero_stock?: number
  positive_stock?: number
  invalid_safety_stock?: number
  products_created?: number
  customers_created?: number
  suppliers_created?: number
  negative_stock_movements?: number
  positive_stock_movements?: number
  safety_rules_pending?: number
  can_promote?: boolean
}
type MappingProfile={id:number;name:string;document_type:'CI'|'PL';mappings:Record<string,string>;required_fields:string[];is_default:boolean;active:boolean}
type TradeDocument={id:number;document_type:string;reference:string;source_workbook:string;status:string;error_count:number;lines:{id:number;product_sku:string;sku:string;quantity:string|null;errors:string[]}[]}

export default function ImportsPage({token}:{token:string}) {
  const [rows, setRows] = useState<Batch[]>([])
  const [snapshots, setSnapshots] = useState<SourceSnapshot[]>([])
  const [preview, setPreview] = useState<SourcePreview|null>(null)
  const [file, setFile] = useState<File|null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [promotion, setPromotion] = useState<PandaPromotion|null>(null)
  const [customerCategories,setCustomerCategories]=useState<CustomerCategory[]>([])
  const [categoryMapping,setCategoryMapping]=useState<PandaCategoryMappingState|null>(null)
  const [categoryMappingDraft,setCategoryMappingDraft]=useState<Record<string,string>>({})
  const [profiles,setProfiles]=useState<MappingProfile[]>([])
  const [documents,setDocuments]=useState<TradeDocument[]>([])
  const [mappingForm,setMappingForm]=useState({name:'',document_type:'CI' as 'CI'|'PL',mappings:'{"art_no":"Art No.","description":"Description","quantity":"Quantity","unit_price":"Unit Price"}',required_fields:'art_no,quantity'})

  const load = async () => {
    try {
      const [batches, sourceSnapshots, categories, mappingProfiles, tradeDocuments] = await Promise.all([
        all<Batch>('/imports/', token),
        api<SourceSnapshot[]>('/imports/source-snapshots/', token),
        all<CustomerCategory>('/customer-categories/?page_size=200',token),
        all<MappingProfile>('/field-mapping-profiles/?page_size=200',token),
        all<TradeDocument>('/imported-trade-documents/?page_size=200',token),
      ])
      setRows(batches)
      setSnapshots(sourceSnapshots)
      setCustomerCategories(categories.filter(item=>item.active))
      setProfiles(mappingProfiles)
      setDocuments(tradeDocuments)
      const pandaSnapshot = sourceSnapshots.find(item=>item.source_type==='panda')
      if (!pandaSnapshot) {
        setCategoryMapping(null)
        setCategoryMappingDraft({})
      } else {
        const state = await api<PandaCategoryMappingState>(`/imports/panda-category-mappings/?snapshot_id=${pandaSnapshot.id}`,token)
        setCategoryMapping(state)
        setCategoryMappingDraft(Object.fromEntries(state.customer_category_mappings.map(item=>[item.source_id,item.category_id?String(item.category_id):''])))
      }
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
  }

  useEffect(() => { void load() }, [token])

  async function upload(e:React.FormEvent) {
    e.preventDefault()
    if (!file) return
    const data = new FormData()
    data.append('source', 'excel')
    data.append('original_filename', file.name)
    data.append('file', file)
    try {
      await api('/imports/', token, {method:'POST', body:data})
      setNotice('文件已进入订单暂存区。只有全部校验通过后才能转为销售订单。')
      setError('')
      setFile(null)
      await load()
    } catch (e) { setError((e as Error).message) }
  }

  async function convert(id:number) {
    try {
      await api(`/imports/${id}/convert/`, token, {method:'POST'})
      setNotice('批次已转换为销售订单。')
      setError('')
      await load()
    } catch (e) { setError((e as Error).message) }
  }

  async function inspectSource(source:SourceKind) {
    setBusy(`preview-${source}`)
    try {
      const result = await api<SourcePreview>('/imports/source-preview/', token, {
        method:'POST', body:JSON.stringify({source}),
      })
      setPreview(result)
      setNotice(`${source === 'panda' ? 'PANDA' : 'ARCHIVIO'} 只读预检完成，尚未写入暂存区。`)
      setError('')
    } catch (e) { setError((e as Error).message) }
    finally { setBusy('') }
  }

  async function stageSource() {
    if (!preview) return
    if (!await dialog.confirm('确认把本次只读扫描结果写入 ERP 暂存区？不会修改源数据库、源文件或正式业务表。')) return
    setBusy(`stage-${preview.source_type}`)
    try {
      await api('/imports/source-stage/', token, {
        method:'POST', body:JSON.stringify({source:preview.source_type}),
      })
      setNotice('源数据已写入隔离暂存区；异常和未匹配记录没有进入正式业务表。')
      setError('')
      await load()
    } catch (e) { setError((e as Error).message) }
    finally { setBusy('') }
  }

  async function previewPromotion() {
    setBusy('promotion-preview')
    try {
      const result = await api<PandaPromotion>('/imports/panda-promotion-preview/', token)
      setPromotion(result)
      setCategoryMapping(result)
      setCategoryMappingDraft(Object.fromEntries(result.customer_category_mappings.map(item=>[item.source_id,item.category_id?String(item.category_id):''])))
      setNotice(result.already_promoted ? 'PANDA 暂存批次已完成正式导入。' : 'PANDA 正式导入预检完成，尚未写入正式业务表。')
      setError('')
    } catch (e) { setError((e as Error).message) }
    finally { setBusy('') }
  }

  async function saveCategoryMappings() {
    if (!categoryMapping) return
    setBusy('category-mapping-save')
    try {
      const mappings=Object.fromEntries(categoryMapping.customer_category_mappings.map(item=>[item.source_id,Number(categoryMappingDraft[item.source_id]||0)]))
      const state=await api<PandaCategoryMappingState>('/imports/panda-category-mappings/',token,{method:'POST',body:JSON.stringify({snapshot_id:categoryMapping.snapshot_id,mappings})})
      setCategoryMapping(state)
      setNotice('PANDA 客户分类映射已保存；导入时将按该映射写入，不再用市场字段替代分类。')
      setError('')
      setPromotion(null)
    } catch(e){setError((e as Error).message)}
    finally{setBusy('')}
  }

  async function promotePanda() {
    if (!promotion) return
    if (!await dialog.confirm(`确认把 PANDA 暂存批次 ${promotion.snapshot_id} 写入正式 ERP？负库存将通过调整流水保留。`)) return
    setBusy('promotion-run')
    try {
      const result = await api<PandaPromotion>('/imports/panda-promote/', token, {
        method:'POST', body:JSON.stringify({snapshot_id: promotion.snapshot_id}),
      })
      setPromotion(result)
      setNotice('PANDA 主数据和期初库存已写入正式 ERP。')
      setError('')
      await load()
    } catch (e) { setError((e as Error).message) }
    finally { setBusy('') }
  }

  async function createMapping(e:React.FormEvent){e.preventDefault();try{const mappings=JSON.parse(mappingForm.mappings);await api('/field-mapping-profiles/',token,{method:'POST',body:JSON.stringify({name:mappingForm.name,document_type:mappingForm.document_type,mappings,required_fields:mappingForm.required_fields.split(',').map(x=>x.trim()).filter(Boolean),is_default:true,active:true})});setNotice('字段映射已保存，可在后续CI/PL批次重复使用。');setMappingForm({...mappingForm,name:''});await load()}catch(e){setError((e as Error).message)}}
  async function runMapping(profile:MappingProfile,action:'apply'|'promote'){const snapshot=snapshots.find(x=>x.source_type==='archive');if(!snapshot){setError('请先生成ARCHIVIO暂存批次。');return}try{const result=await api<Record<string,number>>(`/field-mapping-profiles/${profile.id}/${action}/`,token,{method:'POST',body:JSON.stringify({snapshot_id:snapshot.id})});setNotice(action==='apply'?`映射完成：有效 ${result.valid||0}，异常 ${result.invalid||0}`:`已保存 ${result.documents||0} 张单据、${result.lines||0} 行，异常 ${result.exceptions||0}`);await load()}catch(e){setError((e as Error).message)}}

  return <>
    <section className="panel table-panel">
      <div className="panel-head"><div><span className="eyebrow">来源核验</span><h2>业务数据源预检</h2></div></div>
      <div className="upload-box">
        <Database/>
        <div><strong>PANDA 当前镜像</strong><p>只读检查商品、库存、客户和供应商；账号、密码、令牌与应用配置不读取。</p></div>
        <button onClick={() => inspectSource('panda')} disabled={Boolean(busy)}>{busy === 'preview-panda' ? '检查中…' : '只读预检'}</button>
      </div>
      <div className="upload-box">
        <FolderSearch/>
        <div><strong>SIGLOW ARCHIVIO</strong><p>只读检查柜子总表及 CI/PL；日期异常、未匹配条码和旧版 XLS 会被隔离。</p></div>
        <button onClick={() => inspectSource('archive')} disabled={Boolean(busy)}>{busy === 'preview-archive' ? '检查中…' : '只读预检'}</button>
      </div>
      {preview && <div className="panel attention">
        <div className="panel-head"><h3>{preview.source_type === 'panda' ? 'PANDA' : 'ARCHIVIO'} 预检结果</h3><span>只读</span></div>
        <p><b>路径：</b>{preview.source_path}</p>
        <p><b>源文件 SHA-256：</b>{preview.source_sha256}</p>
        {preview.counts && <p><b>记录数：</b>{Object.entries(preview.counts).map(([key,value]) => `${key} ${value}`).join('；')}</p>}
        {preview.shipment_rows !== undefined && <p><b>柜子记录：</b>{preview.shipment_rows}；<b>可解析 CI/PL：</b>{preview.supported_invoice_workbooks}；<b>隔离 XLS：</b>{preview.unsupported_xls_workbooks}</p>}
        {preview.unsupported_reason && <p>{preview.unsupported_reason}</p>}
        <button className="primary" onClick={stageSource} disabled={Boolean(busy)}>{busy.startsWith('stage-') ? '暂存中…' : '写入隔离暂存区'}</button>
      </div>}
      <Notice text={notice}/><Notice text={error} kind="error"/>
      <div className="table-wrap"><table><thead><tr><th>来源</th><th>状态</th><th>记录</th><th>已匹配</th><th>警告</th><th>错误</th><th>时间</th></tr></thead><tbody>
        {snapshots.map(s => <tr key={s.id}><td>{s.source_type}</td><td><span className="pill">{s.status}</span></td><td>{s.total_records}</td><td>{s.matched_records}</td><td>{s.warning_records}</td><td>{s.error_records}</td><td>{new Date(s.created_at).toLocaleString()}</td></tr>)}
      </tbody></table></div>
      {!snapshots.some(s => s.source_type === 'panda') && <div className="empty compact">尚未生成 PANDA 暂存快照。请先执行“只读预检”，确认结果后再写入隔离暂存区；完成后才会显示客户分类映射。</div>}
      {categoryMapping && categoryMapping.customer_category_mappings.length>0 && <div className="panel attention panda-category-mapping">
        <div className="panel-head"><div><h3>PANDA 客户分类映射</h3><p>源数据库只有分类 ID、没有分类名称。必须明确映射后才能推广客户，避免把“市场”误当作“分类”。</p></div><span>批次 {categoryMapping.snapshot_id}</span></div>
        <div className="table-wrap"><table><thead><tr><th>PANDA 分类 ID</th><th>客户数</th><th>ERP 客户分类</th><th>状态</th></tr></thead><tbody>
          {categoryMapping.customer_category_mappings.map(item=><tr key={item.source_id}><td><code>{item.source_id}</code></td><td>{item.customer_count}</td><td><select aria-label={`PANDA 分类 ${item.source_id}`} value={categoryMappingDraft[item.source_id]||''} onChange={e=>setCategoryMappingDraft({...categoryMappingDraft,[item.source_id]:e.target.value})}><option value="">请选择</option>{customerCategories.map(category=><option key={category.id} value={category.id}>{category.code} · {category.name}</option>)}</select></td><td><span className={`status ${categoryMappingDraft[item.source_id]?'success':'danger'}`}>{categoryMappingDraft[item.source_id]?'已选择':'未映射'}</span></td></tr>)}
        </tbody></table></div>
        {categoryMapping.unresolved_customer_category_count>0 && <p className="field-hint danger-text">尚有 {categoryMapping.unresolved_customer_category_count} 个客户依赖未映射分类，正式推广已阻断。</p>}
        <div className="form-actions"><button className="primary" onClick={()=>void saveCategoryMappings()} disabled={Boolean(busy)||categoryMapping.customer_category_mappings.some(item=>!categoryMappingDraft[item.source_id])}>{busy==='category-mapping-save'?'保存中…':'保存分类映射'}</button></div>
      </div>}
      {snapshots.some(s => s.source_type === 'panda') && <div className="upload-box">
        <Database/>
        <div><strong>PANDA 正式主数据与期初库存</strong><p>先预检数量和异常；正式导入会保留负库存，日常出库仍执行负库存拦截。</p></div>
        <button onClick={previewPromotion} disabled={Boolean(busy)}>{busy === 'promotion-preview' ? '预检中…' : '正式导入预检'}</button>
      </div>}
      {promotion && <div className="panel attention">
        <div className="panel-head"><h3>PANDA 正式导入</h3><span>批次 {promotion.snapshot_id}</span></div>
        {promotion.products !== undefined
          ? <p>商品 {promotion.products}；客户 {promotion.customers}；供应商 {promotion.suppliers}；正库存 {promotion.positive_stock}；零库存 {promotion.zero_stock}；负库存 {promotion.negative_stock}；安全库存待核 {promotion.invalid_safety_stock}。</p>
          : <p>已创建商品 {promotion.products_created || 0}、客户 {promotion.customers_created || 0}、供应商 {promotion.suppliers_created || 0}；正库存流水 {promotion.positive_stock_movements || 0}；负库存流水 {promotion.negative_stock_movements || 0}；安全库存待核 {promotion.safety_rules_pending || 0}。</p>}
        {promotion.products !== undefined && promotion.already_promoted && <p><b>状态：</b>已正式导入 {promotion.promoted_products} 个商品，无需重复执行。</p>}
        {!promotion.can_promote_customers && <p className="field-hint danger-text"><b>客户推广已阻断：</b>请先完成上方 PANDA 分类 ID 映射。</p>}
        {promotion.products !== undefined && !promotion.already_promoted && <button className="primary" onClick={promotePanda} disabled={Boolean(busy)||!promotion.can_promote}>{busy === 'promotion-run' ? '导入中…' : '确认正式导入'}</button>}
      </div>}
    </section>

    <section className="panel table-panel">
      <div className="panel-head"><div><span className="eyebrow">订单暂存</span><h2>Excel 销售订单导入</h2></div></div>
      <form className="upload-box" onSubmit={upload}><Upload/><div><strong>选择友购或人工整理的订单 Excel</strong><p>上传只进入暂存区，校验全部通过后才能转为销售订单。</p></div><input type="file" accept=".xlsx" aria-label="选择销售订单 Excel 文件" title="选择销售订单 Excel 文件" onChange={e=>setFile(e.target.files?.[0]||null)}/><button className="primary" disabled={!file}>上传校验</button></form>
      <div className="table-wrap"><table><thead><tr><th>文件</th><th>状态</th><th>总行数</th><th>有效</th><th>错误</th><th>错误详情</th><th>操作</th></tr></thead><tbody>
        {rows.map(b => <tr key={b.id}><td>{b.original_filename}</td><td><span className="pill">{b.status}</span></td><td>{b.total_rows}</td><td>{b.valid_rows}</td><td>{b.error_rows}</td><td>{b.error_rows ? `${b.error_rows} 行存在错误，请在批次详情查看` : '—'}</td><td>{b.status==='ready'&&<button onClick={()=>convert(b.id)}>转为订单</button>}</td></tr>)}
      </tbody></table></div>
    </section>

    <section className="panel table-panel import-mapping-workbench">
      <div className="panel-head"><div><span className="eyebrow">CI / PL 智能导入</span><h2>字段映射与正式单据</h2><p>保存供应商表头映射，先应用和校验，再将CI/PL行保存为可审计正式记录。</p></div></div>
      <form className="form-grid" onSubmit={createMapping}><label>映射名称<input required value={mappingForm.name} onChange={e=>setMappingForm({...mappingForm,name:e.target.value})} placeholder="例如 供应商A CI模板"/></label><label>单据类型<select value={mappingForm.document_type} onChange={e=>setMappingForm({...mappingForm,document_type:e.target.value as 'CI'|'PL'})}><option value="CI">商业发票 CI</option><option value="PL">装箱单 PL</option></select></label><label className="wide-field">字段映射 JSON<textarea required value={mappingForm.mappings} onChange={e=>setMappingForm({...mappingForm,mappings:e.target.value})}/></label><label>必填字段（逗号分隔）<input value={mappingForm.required_fields} onChange={e=>setMappingForm({...mappingForm,required_fields:e.target.value})}/></label><div className="form-actions"><button className="primary">保存映射</button></div></form>
      <div className="table-wrap"><table><thead><tr><th>映射</th><th>类型</th><th>字段</th><th>必填</th><th>操作</th></tr></thead><tbody>{profiles.map(profile=><tr key={profile.id}><td><b>{profile.name}</b>{profile.is_default&&<small>默认</small>}</td><td>{profile.document_type}</td><td>{Object.keys(profile.mappings).join('、')}</td><td>{profile.required_fields.join('、')}</td><td><button onClick={()=>void runMapping(profile,'apply')}>应用并校验</button><button className="primary" onClick={()=>void runMapping(profile,'promote')}>保存为正式单据</button></td></tr>)}</tbody></table></div>
      <h3>已保存CI/PL单据</h3><div className="table-wrap"><table><thead><tr><th>类型/编号</th><th>来源文件</th><th>行数</th><th>异常</th><th>状态</th></tr></thead><tbody>{documents.map(doc=><tr key={doc.id}><td><b>{doc.document_type}</b> · {doc.reference}</td><td>{doc.source_workbook||'—'}</td><td>{doc.lines.length}</td><td>{doc.error_count}</td><td><span className={`status ${doc.error_count?'danger':'success'}`}>{doc.status}</span></td></tr>)}</tbody></table></div>
    </section>
  </>
}
