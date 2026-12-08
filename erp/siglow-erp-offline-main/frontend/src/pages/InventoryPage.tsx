import {useEffect,useMemo,useState} from 'react'
import {ArrowRight,CalendarDays,ChevronLeft,ChevronRight,ClipboardList,Link2,PackageSearch,RefreshCcw,RotateCcw,Search,Truck,UserRound} from 'lucide-react'
import {api,Page} from '../api'
import AuthenticatedProductImage from '../components/AuthenticatedProductImage'
import Notice from '../components/Notice'
import {dialog} from '../dialog'

type Movement={
 id:number;reference:string;product:number;product_sku:string;product_name:string;product_ean:string;product_uom:string;product_image_url:string;
 source_code:string;source_name:string;source_kind:string;source_bin_code:string;destination_code:string;destination_name:string;destination_kind:string;destination_bin_code:string;
 quantity:string;movement_type:string;movement_type_label:string;movement_date:string;created_at:string;created_by_name:string;lot_code:string;notes:string;
 reversal_of:number|null;reversal_id:number|null;can_reverse:boolean
}
type Summary={total:number;by_type:Record<string,number>;effective:number;reversed:number;reversal:number}
const labels:Record<string,string>={receipt:'收货',transfer:'移库',shipment:'发货',return:'退货',adjustment:'调整'}
const blankSummary:Summary={total:0,by_type:{},effective:0,reversed:0,reversal:0}
const qty=(value:string)=>Number(value).toLocaleString('zh-CN',{maximumFractionDigits:3})
const time=(value:string)=>value?new Date(value).toLocaleString('zh-CN'):'—'

export default function InventoryPage({token}:{token:string}){
 const [data,setData]=useState<Page<Movement>>({count:0,results:[]}),[summary,setSummary]=useState<Summary>(blankSummary),[page,setPage]=useState(1),[search,setSearch]=useState(''),[type,setType]=useState(''),[auditStatus,setAuditStatus]=useState(''),[dateFrom,setDateFrom]=useState(''),[dateTo,setDateTo]=useState(''),[selected,setSelected]=useState<Movement|null>(null),[loading,setLoading]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState<number|null>(null)
 const pageSize=50,pages=Math.max(1,Math.ceil(data.count/pageSize))
 const query=useMemo(()=>new URLSearchParams({page:String(page),page_size:String(pageSize),ordering:'-movement_date',...(search.trim()?{search:search.trim()}:{ }),...(type?{movement_type:type}:{}),...(auditStatus?{audit_status:auditStatus}:{}),...(dateFrom?{date_from:dateFrom}:{}),...(dateTo?{date_to:dateTo}:{})}).toString(),[page,search,type,auditStatus,dateFrom,dateTo])
 async function load(){setLoading(true);setError('');try{const [next,totals]=await Promise.all([api<Page<Movement>>(`/stock-movements/?${query}`,token),api<Summary>('/stock-movements/summary/',token)]);setData(next);setSummary(totals);setSelected(current=>current?next.results.find(row=>row.id===current.id)||next.results[0]||null:next.results[0]||null)}catch(e){setError((e as Error).message)}finally{setLoading(false)}}
 useEffect(()=>{void load()},[query,token])
 async function selectRelation(id:number){setError('');try{setSelected(await api<Movement>(`/stock-movements/${id}/`,token))}catch(e){setError((e as Error).message)}}
 async function reverse(row:Movement){
  const reason=await dialog.prompt(`冲销 ${row.reference}\n${row.destination_name||row.destination_code} → ${row.source_name||row.source_code}，数量 ${qty(row.quantity)} ${row.product_uom||''}\n请输入原因（至少 3 个字符）`)
  if(reason===null)return
  if(reason.trim().length<3){setError('冲销原因至少需要 3 个字符。');return}
  const confirmed=await dialog.confirm('确认生成反向流水？\n原流水不会删除；系统将永久保留原流水、反向流水和操作原因。')
  if(!confirmed)return
  setBusy(row.id)
  try{await api(`/stock-movements/${row.id}/reverse/`,token,{method:'POST',body:JSON.stringify({reason:reason.trim()})});setNotice(`流水 ${row.reference} 已生成反向流水`);await load()}catch(e){setError((e as Error).message)}finally{setBusy(null)}
 }
 const clearFilters=()=>{setSearch('');setType('');setAuditStatus('');setDateFrom('');setDateTo('');setPage(1)}
 const status=(row:Movement)=>row.reversal_of?<span className="status warning">冲销单</span>:row.reversal_id?<span className="status danger">已冲销</span>:<span className="status success">有效</span>
 return <section className="workbench-page inventory-ledger-workbench">
  <div className="panel-head"><div><span className="eyebrow">库存审计</span><h2>库存流水</h2><p>业务单据产生库存变动；冲销仅生成反向流水，不删除原始审计记录。</p></div><button onClick={()=>void load()} disabled={loading}><RefreshCcw size={15}/>{loading?'读取中':'刷新'}</button></div>
  <Notice text={notice}/><Notice text={error} kind="error"/>
  <div className="mini-metrics inventory-ledger-metrics">
   <article><ClipboardList/><span>全部流水<strong>{summary.total.toLocaleString('zh-CN')}</strong><small>全库实时统计</small></span></article>
   <article><PackageSearch/><span>收货 / 退货<strong>{((summary.by_type.receipt||0)+(summary.by_type.return||0)).toLocaleString('zh-CN')}</strong><small>收货 {summary.by_type.receipt||0} · 退货 {summary.by_type.return||0}</small></span></article>
   <article><Truck/><span>发货<strong>{(summary.by_type.shipment||0).toLocaleString('zh-CN')}</strong><small>全库发货流水</small></span></article>
   <article><RotateCcw/><span>调整 / 移库<strong>{((summary.by_type.adjustment||0)+(summary.by_type.transfer||0)).toLocaleString('zh-CN')}</strong><small>已冲销 {summary.reversed} · 冲销单 {summary.reversal}</small></span></article>
  </div>
  <div className="panel inventory-ledger-toolbar">
   <label className="search-box"><Search size={16}/><input value={search} onChange={e=>{setSearch(e.target.value);setPage(1)}} placeholder="搜索流水号、SKU、EAN、商品、批次、仓库或操作人"/></label>
   <div className="segmented-filter"><button className={type===''?'active':''} onClick={()=>{setType('');setPage(1)}}>全部</button>{Object.entries(labels).map(([value,label])=><button key={value} className={type===value?'active':''} onClick={()=>{setType(value);setPage(1)}}>{label}</button>)}</div>
   <select aria-label="审计状态" value={auditStatus} onChange={e=>{setAuditStatus(e.target.value);setPage(1)}}><option value="">全部状态</option><option value="effective">有效</option><option value="reversed">已冲销</option><option value="reversal">冲销单</option></select>
   <div className="ledger-date-filter"><CalendarDays size={15}/><input aria-label="开始日期" type="date" value={dateFrom} onChange={e=>{setDateFrom(e.target.value);setPage(1)}}/><span>至</span><input aria-label="结束日期" type="date" value={dateTo} onChange={e=>{setDateTo(e.target.value);setPage(1)}}/></div>
   {(search||type||auditStatus||dateFrom||dateTo)&&<button onClick={clearFilters}>清除筛选</button>}
   <span>筛选结果 {data.count.toLocaleString('zh-CN')} 条</span>
  </div>
  <div className="inventory-ledger-layout">
   <section className="panel inventory-ledger-table">
    <div className="table-wrap"><table><thead><tr><th>流水 / 状态</th><th>商品</th><th>流转方向</th><th>数量</th><th>业务时间</th></tr></thead><tbody>{data.results.map(row=><tr key={row.id} className={selected?.id===row.id?'selected-row':''} onClick={()=>setSelected(row)}>
     <td><div className="ledger-reference"><b>{row.reference}</b><span><i className={`movement-type ${row.movement_type}`}>{row.movement_type_label||labels[row.movement_type]||row.movement_type}</i>{status(row)}</span></div></td>
     <td><div className="ledger-product-cell"><AuthenticatedProductImage url={row.product_image_url} token={token} alt={row.product_name||row.product_sku}/><span><b>{row.product_sku}</b><small>{row.product_name||'未填写商品名称'}</small></span></div></td>
     <td><span className="movement-route"><i title={row.source_name}>{row.source_name||row.source_code||'—'}<small>{row.source_code}</small></i><ArrowRight size={13}/><i title={row.destination_name}>{row.destination_name||row.destination_code||'—'}<small>{row.destination_code}</small></i></span></td>
     <td><b>{qty(row.quantity)}</b><small className="cell-note">{row.product_uom||'PCS'}</small></td><td>{time(row.movement_date)}</td>
    </tr>)}</tbody></table>{!loading&&!data.results.length&&<div className="empty-state-workbench"><Search size={30}/><h3>当前筛选没有库存流水</h3><p>调整搜索词、类型、状态或日期后重试。</p><button onClick={clearFilters}>清除全部筛选</button></div>}</div>
    <footer className="pagination-bar"><button disabled={page<=1} onClick={()=>setPage(p=>p-1)}><ChevronLeft size={15}/>上一页</button><span>第 {page}/{pages} 页 · 显示 {data.count?((page-1)*pageSize+1):0}–{Math.min(page*pageSize,data.count)} / {data.count.toLocaleString('zh-CN')}</span><button disabled={page>=pages} onClick={()=>setPage(p=>p+1)}>下一页<ChevronRight size={15}/></button></footer>
   </section>
   <section className="panel inventory-ledger-detail">{selected?<>
    <header><div><span className={`movement-type ${selected.movement_type}`}>{selected.movement_type_label||labels[selected.movement_type]||selected.movement_type}</span>{status(selected)}</div><h3>{selected.reference}</h3><p>{time(selected.movement_date)}</p></header>
    <div className="ledger-product ledger-product-detail"><AuthenticatedProductImage url={selected.product_image_url} token={token} alt={selected.product_name||selected.product_sku}/><span><small>商品 / SKU</small><strong>{selected.product_sku}</strong><b>{selected.product_name||'未填写商品名称'}</b><em>EAN {selected.product_ean||'未填写'} · 商品 ID {selected.product}</em></span></div>
    <div className="ledger-route"><article><small>来源</small><b>{selected.source_name||selected.source_code||'未记录'}</b><span>{selected.source_code||'—'} · 仓位 {selected.source_bin_code||'历史流水未记录'}</span></article><ArrowRight/><article><small>目标</small><b>{selected.destination_name||selected.destination_code||'未记录'}</b><span>{selected.destination_code||'—'} · 仓位 {selected.destination_bin_code||'历史流水未记录'}</span></article></div>
    <div className="ledger-quantity"><small>变动数量</small><strong>{qty(selected.quantity)} <i>{selected.product_uom||'PCS'}</i></strong></div>
    <dl><div><dt>审计状态</dt><dd>{selected.reversal_of?'本流水为反向冲销':selected.reversal_id?'原流水已被冲销':'有效流水'}</dd></div><div><dt>批次</dt><dd>{selected.lot_code||'未记录'}</dd></div><div><dt><UserRound size={13}/> 操作人</dt><dd>{selected.created_by_name||'系统任务'}</dd></div><div><dt>系统记录时间</dt><dd>{time(selected.created_at)}</dd></div><div><dt>备注 / 来源说明</dt><dd>{selected.notes||'未记录'}</dd></div></dl>
    {(selected.reversal_of||selected.reversal_id)&&<button className="ledger-relation" onClick={()=>void selectRelation((selected.reversal_of||selected.reversal_id)!)}><Link2 size={15}/>查看关联流水 #{selected.reversal_of||selected.reversal_id}</button>}
    {selected.can_reverse&&<button className="danger-action" disabled={busy===selected.id} onClick={()=>void reverse(selected)}><RotateCcw size={15}/>{busy===selected.id?'处理中…':'冲销此流水'}</button>}
   </>:<div className="empty-state-workbench"><ClipboardList size={34}/><h3>选择流水查看详情</h3><p>右侧展示商品、仓库、批次、责任人及冲销关系。</p></div>}</section>
  </div>
 </section>
}
