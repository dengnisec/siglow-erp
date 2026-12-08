import { ReactNode, useEffect, useState } from 'react'
import {
  AlertTriangle, ArrowRight, Boxes, CheckCircle2, ChevronDown, CircleDollarSign,
  ClipboardCheck, Clock3, Database, RefreshCcw, ShoppingCart, Target, Truck,
} from 'lucide-react'
import { api } from '../api'
import {labelOf} from '../labels'
import Notice from '../components/Notice'
import AnalyticsPage from './AnalyticsPage'

type Severity='critical'|'warning'|'info'
type Snapshot={status:string;total_records:number;matched_records:number;warning_records:number;error_records:number;source_modified_at:string|null;captured_at:string}
type WorkflowBreak={id:string;label:string;target:string;count:number;records:{id:number;primary:string;secondary:string}[]}
type DomainItem={primary:string;secondary:string;meta:string}
type DashboardSummary={
 generated_at:string
 sales:{orders_total:number;orders_open:number;orders_completed:number;fulfillment_rate:number|null;quotations_open:number;contracts_active:number;picking_open:number;ddt_shipped:number}
 warehouse:{tracked_products:number;negative_products:number;zero_products:number;active_reservations:number;reserved_quantity:string;active_counts:number;count_lines_total:number;count_lines_counted:number;count_progress:number|null;transfers_open:number;returns_open:number}
 purchasing:{purchase_orders_open:number;inbound_active:number;inbound_overdue:number;inbound_due_week:number;inbound_missing_eta:number;replenishment_runs_draft:number;replenishment_suggested:number;replenishment_exceptions:number}
 finance:{invoices_total:number;invoices_overdue:number;invoice_total:string;paid_total:string;outstanding_total:string;collection_rate:number|null;receipts_total:number;unallocated_receipts:string;sdi_configured:boolean}
 goals:{active:number;average_progress:number|null;overdue_actions:number;due_week_actions:number}
 pipeline:{id:string;label:string;count:number}[]
 integrations:{panda:Snapshot|null;archive:Snapshot|null;yougou:{configured:boolean;status:string};sdi:{configured:boolean;status:string}}
 alerts:{severity:Severity;title:string;detail:string;target:string}[]
 details?:{
  open_orders:{id:number;number:string;customer:string;amount:string;owner:string;requested_delivery_date:string|null;status:string;next_action:string}[]
  negative_stock:{id:number;sku:string;name:string;balance:string;position:string;supplier:string;last_movement_at:string|null}[]
  inbound_risks:{id:number;reference:string;container_number:string;purchase_orders:string[];suppliers:string[];eta:string|null;overdue_days:number|null;status:string}[]
  receivables:{id:number;number:string;customer:string;due_date:string|null;outstanding:string;overdue_days:number;status:string}[]
  goal_actions:{id:number;goal:string;title:string;stage:string;owner:string;due_date:string|null;progress:number;status:string;next_action:string}[]
  data_exceptions:{id:number;sku:string;name:string;location:string;reason:string;supplier:string}[]
 }
 workflow_breaks?:WorkflowBreak[]
 recent_activity:{action:string;entity_type:string;entity_id:string;actor:string;occurred_at:string}[]
}

const number=(value:number)=>new Intl.NumberFormat('zh-CN').format(value)
const money=(value:string)=>new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'}).format(Number(value)||0)
const localTime=(value:string)=>new Date(value).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})
const dateLabel=(value:string|null)=>value||'未设置'
const ratio=(part:number,total:number)=>total?`${(part/total*100).toFixed(1)}%`:'—'

function DomainCard({icon,title,tone,headline,target,metrics,items,onNavigate}:{icon:ReactNode;title:string;tone:'ok'|'warning'|'danger'|'empty';headline:string;target:string;metrics:[string,string|number][];items:DomainItem[];onNavigate:(id:string)=>void}){
 return <article className={`business-domain-card ${tone}`}>
  <header><span>{icon}</span><div><h3>{title}</h3><p>{headline}</p></div><button onClick={()=>onNavigate(target)}>进入<ArrowRight size={14}/></button></header>
  <div className="business-domain-metrics">{metrics.map(([label,value])=><span key={label}><small>{label}</small><strong>{value}</strong></span>)}</div>
  <div className="business-domain-details">
   <div className="business-domain-details-title"><b>当前具体事项</b><small>{items.length?`优先显示 ${items.length} 条`:'当前没有待处理明细'}</small></div>
   {items.length?items.map((item,index)=><button key={`${item.primary}-${index}`} onClick={()=>onNavigate(target)}><span><b>{item.primary}</b><small>{item.secondary}</small></span><em>{item.meta}</em><ArrowRight size={13}/></button>):<div className="business-domain-details-empty"><CheckCircle2 size={15}/>暂无待处理事项</div>}
  </div>
 </article>
}

function Connection({name,state,meta,tone}:{name:string;state:string;meta:string;tone:'ok'|'warning'|'info'|'empty'}){
 return <div className={`business-connection ${tone}`}><i/><span><b>{name}</b><small>{meta}</small></span><strong>{state}</strong></div>
}

export default function DashboardPage({token,onNavigate}:{token:string;onNavigate:(id:string)=>void}){
 const [data,setData]=useState<DashboardSummary|null>(null)
 const [error,setError]=useState('')
 const [loading,setLoading]=useState(true)
 const load=async()=>{
  setLoading(true);setError('')
  let failure:unknown
  for(let attempt=0;attempt<4;attempt+=1){
   try{setData(await api<DashboardSummary>('/dashboard-summary/',token));setLoading(false);return}
   catch(err){failure=err;if(attempt<3)await new Promise(resolve=>setTimeout(resolve,500*(2**attempt)))}
  }
  setError(failure instanceof Error?failure.message:'请求失败');setLoading(false)
 }
 useEffect(()=>{void load()},[token])

 if(!data)return <section className="business-loading"><Notice text={error||'正在汇总经营数据…'} kind={error?'error':undefined}/>{error&&<button onClick={load}>重新加载</button>}</section>

 const urgent=data.alerts.filter(item=>item.severity==='critical').length
 const warnings=data.alerts.filter(item=>item.severity==='warning').length
 const stockRatio=ratio(data.warehouse.negative_products,data.warehouse.tracked_products)
 const goalHeadline=data.goals.active===0?'尚未建立进行中目标':data.goals.average_progress===null||data.goals.average_progress===0?'目标已建立，尚未产生有效进度':data.goals.overdue_actions?`${data.goals.overdue_actions} 项行动计划逾期`:`平均进度 ${data.goals.average_progress.toFixed(0)}%`
 const details=data.details??{open_orders:[],negative_stock:[],inbound_risks:[],receivables:[],goal_actions:[],data_exceptions:[]}
 const activeBreaks=(data.workflow_breaks??[]).filter(item=>item.count>0)
 const salesItems:DomainItem[]=details.open_orders.slice(0,3).map(row=>({primary:`${row.number} · ${row.customer}`,secondary:`${labelOf(row.status)} · ${row.owner} · ${money(row.amount)}`,meta:`${row.next_action} · 交付 ${dateLabel(row.requested_delivery_date)}`}))
 const inventoryItems:DomainItem[]=details.negative_stock.slice(0,3).map(row=>({primary:`${row.sku} · ${row.name}`,secondary:`货位 ${row.position} · 供应商 ${row.supplier}`,meta:`${Number(row.balance).toLocaleString('zh-CN')} 件`}))
 const purchasingItems:DomainItem[]=details.inbound_risks.slice(0,3).map(row=>({primary:`${row.reference} · ${row.container_number}`,secondary:`${row.suppliers.join('、')||'未关联供应商'} · ${row.purchase_orders.join('、')||'未关联采购单'}`,meta:row.overdue_days?`逾期 ${row.overdue_days} 天`:`ETA ${dateLabel(row.eta)}`}))
 const financeItems:DomainItem[]=details.receivables.slice(0,3).map(row=>({primary:`${row.number} · ${row.customer}`,secondary:`${labelOf(row.status)} · 到期 ${dateLabel(row.due_date)}`,meta:`应收 ${money(row.outstanding)}${row.overdue_days?` · 逾期 ${row.overdue_days} 天`:''}`}))
 const goalItems:DomainItem[]=details.goal_actions.slice(0,3).map(row=>({primary:`${row.title} · ${row.goal}`,secondary:`${row.stage} · ${row.owner} · ${labelOf(row.status)}`,meta:`${row.progress.toFixed(0)}% · ${row.next_action}`}))

 return <div className="business-overview-page">
  <section className="business-overview-hero">
   <div><span className="eyebrow">经营控制</span><h2>经营总览</h2><p>先看结果和趋势，再处理异常。实时状态与期间统计分别标注，避免混用口径。</p></div>
   <div className="business-live-control"><span><i/>实时快照 · {localTime(data.generated_at)}</span><button onClick={load} disabled={loading}><RefreshCcw className={loading?'spin':''} size={16}/>{loading?'刷新中':'刷新实时状态'}</button></div>
  </section>

  <nav className="business-anchor-nav" aria-label="经营总览页面导航">
   <a href="#business-results">经营结果与趋势</a><a href="#business-actions">执行与待办</a><a href="#business-system">系统与数据质量</a>
   <span className={urgent?'critical':''}><AlertTriangle size={14}/>紧急 {urgent}</span><span className={warnings?'warning':''}><Clock3 size={14}/>提醒 {warnings}</span>
  </nav>

  <section id="business-results" className="business-section">
   <header className="business-section-heading"><div><span className="eyebrow">期间经营表现</span><h2>经营结果与趋势</h2><p>以下指标按选择的业务期间统计；调整日期后点击“应用期间”。</p></div><span className="business-scope-badge">期间统计</span></header>
   <AnalyticsPage token={token} embedded/>
  </section>

  <section id="business-actions" className="business-section">
   <header className="business-section-heading"><div><span className="eyebrow">行动中心</span><h2>执行与待办</h2><p>只保留需要判断或继续推进的实时事项，点击业务卡片进入对应单据。</p></div><span className="business-scope-badge live">实时快照</span></header>
   <div className="business-action-layout">
    <article className="business-alert-panel">
     <header><div><h3>优先处理</h3><p>按严重程度排列，不把不同单位的问题直接相加。</p></div><span>{urgent} 紧急 · {warnings} 提醒</span></header>
     <div>{data.alerts.length||activeBreaks.length?<>{data.alerts.slice(0,5).map((alert,index)=><button key={`${alert.title}-${index}`} className={alert.severity} onClick={()=>onNavigate(alert.target)}><i>{alert.severity==='critical'?'紧急':alert.severity==='warning'?'注意':'待办'}</i><span><b>{alert.title}</b><small>{alert.detail}</small></span><ArrowRight size={15}/></button>)}{activeBreaks.slice(0,3).map(item=><button key={item.id} className="warning" onClick={()=>onNavigate(item.target)}><i>断点</i><span><b>{item.label}</b><small>{item.count} 项 · {item.records.map(row=>row.primary).join('、')||'进入模块查看'}</small></span><ArrowRight size={15}/></button>)}</>:<div className="business-empty"><CheckCircle2/><span>当前没有需要处理的提醒</span></div>}</div>
    </article>

    <div className="business-domain-grid">
     <DomainCard icon={<ShoppingCart/>} title="销售履约" tone={data.sales.orders_open?'warning':'ok'} headline={data.sales.orders_open?`${data.sales.orders_open} 张订单待继续履约`:'当前订单已完成履约'} target="orders" onNavigate={onNavigate} metrics={[["履约率",data.sales.fulfillment_rate===null?'暂无数据':`${data.sales.fulfillment_rate.toFixed(0)}%`],["待推进报价",data.sales.quotations_open],["待配货",data.sales.picking_open]]} items={salesItems}/>
     <DomainCard icon={<Boxes/>} title="库存控制" tone={data.warehouse.negative_products?'danger':data.warehouse.active_counts?'warning':'ok'} headline={data.warehouse.negative_products?`${data.warehouse.negative_products} 个负库存，占跟踪商品 ${stockRatio}`:'当前未发现负库存'} target="inventory" onNavigate={onNavigate} metrics={[["负库存",data.warehouse.negative_products],["影响比例",stockRatio],["盘点中",data.warehouse.active_counts]]} items={inventoryItems}/>
     <DomainCard icon={<Truck/>} title="采购与在途" tone={data.purchasing.inbound_overdue?'danger':data.purchasing.inbound_missing_eta?'warning':'ok'} headline={data.purchasing.inbound_overdue?`${data.purchasing.inbound_overdue} 批在途 ETA 已逾期`:`${data.purchasing.inbound_active} 批在途处理中`} target="inbound" onNavigate={onNavigate} metrics={[["未完成在途",data.purchasing.inbound_active],["缺少 ETA",data.purchasing.inbound_missing_eta],["待审核补货",data.purchasing.replenishment_runs_draft]]} items={purchasingItems}/>
     <DomainCard icon={<CircleDollarSign/>} title="财务与回款" tone={data.finance.invoices_total===0?'empty':data.finance.invoices_overdue?'danger':'ok'} headline={data.finance.invoices_total===0?'暂无有效发票数据':data.finance.invoices_overdue?`${data.finance.invoices_overdue} 张发票逾期`:'应收状态正常'} target="invoices" onNavigate={onNavigate} metrics={[["应收余额",data.finance.invoices_total?money(data.finance.outstanding_total):'暂无数据'],["逾期发票",data.finance.invoices_total?data.finance.invoices_overdue:'—'],["回款率",data.finance.collection_rate===null?'暂无数据':`${data.finance.collection_rate.toFixed(1)}%`]]} items={financeItems}/>
     <DomainCard icon={<Target/>} title="计划与目标" tone={data.goals.active===0?'empty':data.goals.overdue_actions?'warning':data.goals.average_progress===0?'warning':'ok'} headline={goalHeadline} target="goals" onNavigate={onNavigate} metrics={[["进行中目标",data.goals.active],["平均进度",data.goals.average_progress===null?'暂无数据':`${data.goals.average_progress.toFixed(0)}%`],["逾期行动",data.goals.overdue_actions]]} items={goalItems}/>
    </div>
   </div>
  </section>

  <details id="business-system" className="business-system-panel">
   <summary><span><Database size={18}/><b>系统与数据质量</b><small>PANDA、ARCHIVIO、外部连接与最近审计活动</small></span><ChevronDown size={18}/></summary>
   <div className="business-system-content">
    <section><h3>数据源与连接</h3><Connection name="PANDA 数据快照" state={data.integrations.panda?`${number(data.integrations.panda.total_records)} 条 · ${data.integrations.panda.warning_records} 条警告`:'暂无快照'} meta={data.integrations.panda?.captured_at?`采集于 ${localTime(data.integrations.panda.captured_at)}，不是实时同步`:''} tone={data.integrations.panda?.warning_records?'warning':'ok'}/><Connection name="ARCHIVIO 参考资料" state={data.integrations.archive?`${number(data.integrations.archive.matched_records)} 条已匹配`:'暂无快照'} meta={data.integrations.archive?.captured_at?`采集于 ${localTime(data.integrations.archive.captured_at)}`:''} tone="info"/><Connection name="友购接口" state="尚未接通" meta="等待正式 API、认证和字段字典" tone="empty"/><Connection name="意大利 SDI" state="尚未配置" meta="内部发票不代表已向税务系统发送" tone="empty"/></section>
    <section><h3>最近系统活动</h3>{data.recent_activity.length?<div className="business-activity-list">{data.recent_activity.map((item,index)=><div key={`${item.occurred_at}-${index}`}><span><b>{item.action}</b><small>{item.entity_type} · {item.entity_id}</small></span><em>{item.actor}<br/>{localTime(item.occurred_at)}</em></div>)}</div>:<div className="business-empty"><ClipboardCheck/><span>暂无审计活动</span></div>}</section>
   </div>
  </details>
 </div>
}
