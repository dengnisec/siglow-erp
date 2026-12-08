import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ArrowDownRight, ArrowUpRight, BarChart3, Boxes, CheckCircle2, CircleDollarSign, FileText, PackageSearch, RefreshCcw, ShoppingCart, Truck } from 'lucide-react'
import { api } from '../api'
import {sourceLabels} from '../labels'

type Metric={value:string|number|null;previous_value?:string|number|null;unit:string;change_percent:number|null;status:string;reason?:string}
type Trend={label:string;sales:string;invoices:string;receipts:string;orders:number}
type ProfitRow={key:string;label:string;revenue:string;inventory_cost:string;other_expense:string;commission:string;profit:string|null;cost_complete:boolean;cost_coverage:number|null;cost_sources:string[]}
type Analytics={
 generated_at:string
 period:{start:string;end:string;previous_start:string;previous_end:string}
 kpis:Record<string,Metric>
 trend:Trend[]
 pipeline:{id:string;label:string;count:number}[]
 sales:{top_customers:{code:string;name:string;revenue:string;share:number|null}[];top_products:{sku:string;name:string;revenue:string;quantity:string}[];sources:{source:string;orders:number;revenue:string}[];profitability:{orders:ProfitRow[];customers:ProfitRow[];products:ProfitRow[];unallocated_expense:string}}
 purchasing:{purchase_total:string;purchase_orders:number;active_inbound:number;overdue_inbound:number;missing_eta:number;top_suppliers:{code:string;name:string;orders:number;amount:string}[]}
 inventory:{tracked_products:number;negative_products:number;zero_products:number;positive_products:number;estimated_value:string;cost_covered_products:number;cost_coverage_percent:number|null;valuation_layers:number}
 finance:{invoice_count:number;receipt_count:number;invoice_total:string;receipt_total:string;overdue_receivables:number;outstanding_total:string}
 data_quality:{score:number;issues:{severity:string;label:string;detail:string}[];basis:string[]}
}

type Tab='overview'|'sales'|'inventory'|'purchasing'|'finance'|'quality'

const today=()=>new Date().toISOString().slice(0,10)
const monthStart=()=>{const d=new Date();d.setDate(1);return d.toISOString().slice(0,10)}
const quarterStart=()=>{const d=new Date();d.setMonth(Math.floor(d.getMonth()/3)*3,1);return d.toISOString().slice(0,10)}
const yearStart=()=>`${new Date().getFullYear()}-01-01`
const euro=(v:string|number|null)=>v===null?'暂不可计算':new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'}).format(Number(v)||0)
const number=(v:string|number|null)=>v===null?'—':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:1}).format(Number(v)||0)
const labelSource=(value:string)=>sourceLabels[value]||value||'未知来源'

function Change({value}:{value:number|null}){
 if(value===null)return <span className="analytics-change neutral">无可比基期</span>
 const up=value>=0
 return <span className={`analytics-change ${up?'up':'down'}`}>{up?<ArrowUpRight size={13}/>:<ArrowDownRight size={13}/>}较上期 {Math.abs(value).toFixed(1)}%</span>
}

function Kpi({title,metric,icon:Icon,format='number'}:{title:string;metric:Metric;icon:typeof BarChart3;format?:'money'|'number'|'percent'}){
 const display=metric.status==='unavailable'?'暂不可计算':metric.value===null?'暂无有效数据':format==='money'?euro(metric.value):format==='percent'?`${number(metric.value)}%`:number(metric.value)
 const previous=metric.previous_value==null?'无有效数据':format==='money'?euro(metric.previous_value):format==='percent'?`${number(metric.previous_value)}%`:number(metric.previous_value)
 return <article className={`analytics-kpi ${metric.status==='unavailable'?'unavailable':''}`} title={metric.reason||''}>
  <header><span>{title}</span><i><Icon size={17}/></i></header><strong>{display}</strong>
  {metric.status==='unavailable'?<small>{metric.reason}</small>:<div className="analytics-kpi-comparison"><Change value={metric.change_percent}/><small>上期 {previous}</small></div>}
 </article>
}

function RankedTable({title,columns,rows,empty='所选期间没有可分析的数据'}:{title:string;columns:string[];rows:(string|number|null)[][];empty?:string}){
 return <section className="analytics-block"><header><h3>{title}</h3><span>{rows.length} 项</span></header>
  {rows.length?<div className="analytics-table-wrap"><table><thead><tr>{columns.map(c=><th key={c}>{c}</th>)}</tr></thead><tbody>{rows.map((row,index)=><tr key={`${title}-${index}`}>{row.map((cell,i)=><td key={i}>{cell??'—'}</td>)}</tr>)}</tbody></table></div>:<div className="analytics-empty">{empty}</div>}
 </section>
}

export default function AnalyticsPage({token,embedded=false}:{token:string;embedded?:boolean}){
 const [start,setStart]=useState(monthStart)
 const [end,setEnd]=useState(today)
 const [draftStart,setDraftStart]=useState(monthStart)
 const [draftEnd,setDraftEnd]=useState(today)
 const [data,setData]=useState<Analytics|null>(null)
 const [loading,setLoading]=useState(true)
 const [error,setError]=useState('')
 const [tab,setTab]=useState<Tab>('overview')

 async function load(){
  setLoading(true);setError('')
  try{setData(await api<Analytics>(`/management-analytics/?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`,token))}
  catch(err){setError((err as Error).message)}finally{setLoading(false)}
 }
 useEffect(()=>{void load()},[token])

 const trendMax=useMemo(()=>Math.max(1,...(data?.trend.flatMap(row=>[Number(row.sales),Number(row.invoices),Number(row.receipts)])||[1])),[data])
 const visibleCustomers=useMemo(()=>data?.sales.top_customers.filter(item=>Number(item.revenue)>0)||[],[data])
 const visibleProducts=useMemo(()=>data?.sales.top_products.filter(item=>Number(item.revenue)>0||Number(item.quantity)>0)||[],[data])
 const issueCategories=data?[data.inventory.negative_products,data.purchasing.overdue_inbound,data.finance.overdue_receivables,data.data_quality.issues.length].filter(Boolean).length:0
 const negativeRatio=data&&data.inventory.tracked_products?data.inventory.negative_products/data.inventory.tracked_products*100:null
 function preset(value:'month'|'quarter'|'year'){
  const nextStart=value==='month'?monthStart():value==='quarter'?quarterStart():yearStart()
  const nextEnd=today()
  setDraftStart(nextStart);setDraftEnd(nextEnd)
 }
 function applyPeriod(){
  if(!draftStart||!draftEnd||draftStart>draftEnd){setError('请选择有效的开始和结束日期');return}
  if(draftStart===start&&draftEnd===end){void load();return}
  setStart(draftStart);setEnd(draftEnd)
 }

 if(!data&&loading)return <section className="panel analytics-loading"><RefreshCcw className="spin"/>正在生成经营分析…</section>

 return <div className="analytics-page">
  {!embedded&&<section className="analytics-hero">
   <div><span className="eyebrow">经营分析</span><h2>经营分析工作台</h2><p>用周期、趋势和结构解释经营结果；点击不同分析域查看客户、商品、库存、采购与资金明细。</p></div>
   <div className="analytics-period-summary"><small>当前分析期间</small><b>{start} 至 {end}</b><span>{data?`对比 ${data.period.previous_start} 至 ${data.period.previous_end}`:'正在计算对比期间'}</span></div>
  </section>}

  <section className="analytics-filterbar">
   <span className="analytics-period-badge">期间统计</span>
   <div className="analytics-presets"><button onClick={()=>preset('month')}>本月</button><button onClick={()=>preset('quarter')}>本季度</button><button onClick={()=>preset('year')}>本年</button></div>
   <label>开始日期<input type="date" value={draftStart} onChange={e=>setDraftStart(e.target.value)}/></label>
   <label>结束日期<input type="date" value={draftEnd} onChange={e=>setDraftEnd(e.target.value)}/></label>
   <button className="primary" onClick={applyPeriod} disabled={loading}><RefreshCcw size={15} className={loading?'spin':''}/>应用期间</button>
  </section>
  {error&&<div className="error analytics-error">分析请求失败：{error}</div>}

  {data&&<>
   <section className="analytics-kpis">
    <Kpi title="订单销售额" metric={data.kpis.sales_revenue} icon={CircleDollarSign} format="money"/>
    <Kpi title="销售订单" metric={data.kpis.orders} icon={ShoppingCart}/>
    <Kpi title="平均订单金额" metric={data.kpis.average_order_value} icon={BarChart3} format="money"/>
    <Kpi title="订单履约率" metric={data.kpis.fulfillment_rate} icon={Truck} format="percent"/>
    <Kpi title="开票金额" metric={data.kpis.invoice_total} icon={FileText} format="money"/>
    <Kpi title="回款金额" metric={data.kpis.receipt_total} icon={CheckCircle2} format="money"/>
    <Kpi title="回款率" metric={data.kpis.collection_rate} icon={CircleDollarSign} format="percent"/>
    <Kpi title="毛利额" metric={data.kpis.gross_margin} icon={BarChart3} format="money"/>
   </section>

   <nav className="analytics-tabs">
    {([['overview','综合分析'],['sales','销售与客户'],['inventory','商品与库存'],['purchasing','采购与供应商'],['finance','财务与现金'],['quality','数据质量']] as [Tab,string][]).map(([id,label])=><button key={id} className={tab===id?'active':''} onClick={()=>setTab(id)}>{label}{id==='quality'&&data.data_quality.issues.length>0?<span>{data.data_quality.issues.length}</span>:null}</button>)}
   </nav>

   {tab==='overview'&&<div className="analytics-overview-grid">
    <section className="analytics-block analytics-trend"><header><div><h3>销售、开票与回款趋势</h3><p>三种口径分别按订单日、发票日和回款日统计</p></div><div className="analytics-legend"><span className="sales">销售</span><span className="invoice">开票</span><span className="receipt">回款</span></div></header>
     {data.trend.length?<div className="trend-chart">{data.trend.map(row=><div className="trend-column" key={row.label}><div className="trend-bars"><i className="sales" style={{height:`${Math.max(3,Number(row.sales)/trendMax*100)}%`}} title={`销售 ${euro(row.sales)}`}/><i className="invoice" style={{height:`${Math.max(3,Number(row.invoices)/trendMax*100)}%`}} title={`开票 ${euro(row.invoices)}`}/><i className="receipt" style={{height:`${Math.max(3,Number(row.receipts)/trendMax*100)}%`}} title={`回款 ${euro(row.receipts)}`}/></div><small>{row.label}</small></div>)}</div>:<div className="analytics-empty">所选期间没有订单、发票或回款数据</div>}
    </section>
    <section className="analytics-block analytics-pipeline"><header><div><h3>商业闭环漏斗</h3><p>按所选期间各单据的业务日期统计</p></div></header><div>{data.pipeline.map((item,index)=>{const max=Math.max(1,...data.pipeline.map(x=>x.count));return <article key={item.id}><span>{String(index+1).padStart(2,'0')}</span><div><b>{item.label}</b><i><u style={{width:`${Math.max(4,item.count/max*100)}%`}}/></i></div><strong>{item.count}</strong></article>})}</div></section>
    <RankedTable title="客户销售贡献" columns={['客户','销售额','占比']} rows={visibleCustomers.slice(0,5).map(x=>[`${x.code} · ${x.name}`,euro(x.revenue),x.share===null?'—':`${x.share}%`])}/>
    <section className="analytics-block analytics-risks"><header><h3>管理关注事项</h3><span>{issueCategories} 类问题</span></header><div>
     <article className={data.inventory.negative_products?'critical':'ok'}><Boxes/><span><b>负库存商品</b><small>{negativeRatio===null?'暂无跟踪商品基数':`占跟踪商品 ${negativeRatio.toFixed(1)}%，需要核对流水或补录入库`}</small></span><strong>{data.inventory.negative_products}</strong></article>
     <article className={data.purchasing.overdue_inbound?'warning':'ok'}><Truck/><span><b>在途逾期</b><small>未完成且 ETA 已过期的在途批次</small></span><strong>{data.purchasing.overdue_inbound}</strong></article>
     <article className={data.finance.overdue_receivables?'warning':'ok'}><FileText/><span><b>逾期应收</b><small>所选期间开具且当前仍未结清的发票</small></span><strong>{data.finance.overdue_receivables}</strong></article>
    </div></section>
   </div>}

   {tab==='sales'&&<div className="analytics-two-column">
    <RankedTable title="客户销售贡献" columns={['客户','订单销售额','占比']} rows={visibleCustomers.map(x=>[`${x.code} · ${x.name}`,euro(x.revenue),x.share===null?'—':`${x.share}%`])}/>
    <RankedTable title="商品销售排行" columns={['商品','销量','销售额']} rows={visibleProducts.map(x=>[`${x.sku} · ${x.name}`,number(x.quantity),euro(x.revenue)])}/>
    <RankedTable title="订单来源结构" columns={['来源','订单数','销售额']} rows={data.sales.sources.map(x=>[labelSource(x.source),x.orders,euro(x.revenue)])}/>
    <RankedTable title="订单利润追溯" columns={['订单','收入','库存成本','其他费用','佣金','净利润/完整度']} rows={data.sales.profitability.orders.map(x=>[x.label,euro(x.revenue),euro(x.inventory_cost),euro(x.other_expense),euro(x.commission),x.cost_complete?euro(x.profit):`成本覆盖 ${x.cost_coverage??0}%`])}/>
    <RankedTable title="客户利润分析" columns={['客户','收入','成本与费用','净利润/完整度']} rows={data.sales.profitability.customers.map(x=>[x.label,euro(x.revenue),euro(Number(x.inventory_cost)+Number(x.other_expense)+Number(x.commission)),x.cost_complete?euro(x.profit):`成本覆盖 ${x.cost_coverage??0}%`])}/>
    <RankedTable title="商品利润分析" columns={['商品','收入','成本与费用','净利润/完整度']} rows={data.sales.profitability.products.map(x=>[x.label,euro(x.revenue),euro(Number(x.inventory_cost)+Number(x.other_expense)+Number(x.commission)),x.cost_complete?euro(x.profit):`成本覆盖 ${x.cost_coverage??0}%`])}/>
    <section className="analytics-block analytics-definition"><header><h3>待归属费用</h3></header><p>{euro(data.sales.profitability.unallocated_expense)} 尚未关联销售订单；归属前不会计入订单或客户利润。</p></section>
    <section className="analytics-block analytics-definition"><header><h3>统计口径</h3></header><p>销售额取未取消销售订单行净额，不含 VAT；客户、商品和来源排名均基于同一期间与同一订单集合。</p></section>
   </div>}

   {tab==='inventory'&&<div className="analytics-inventory-grid">
    <article><PackageSearch/><span>跟踪商品</span><strong>{data.inventory.tracked_products}</strong><small>启用且计库存商品</small></article>
    <article><CheckCircle2/><span>正库存</span><strong>{data.inventory.positive_products}</strong><small>当前账面大于零</small></article>
    <article className="warn"><AlertTriangle/><span>零库存</span><strong>{data.inventory.zero_products}</strong><small>当前账面等于零</small></article>
    <article className="danger"><AlertTriangle/><span>负库存</span><strong>{data.inventory.negative_products}</strong><small>需要核对库存流水</small></article>
    <section className="analytics-block analytics-wide"><header><h3>库存金额可信度</h3><span>{data.inventory.cost_coverage_percent??0}% 成本覆盖</span></header><div className="coverage-meter"><i style={{width:`${data.inventory.cost_coverage_percent||0}%`}}/></div><div className="inventory-value"><span><small>估算库存金额</small><b>{euro(data.inventory.estimated_value)}</b></span><span><small>有成本商品</small><b>{data.inventory.cost_covered_products} / {data.inventory.tracked_products}</b></span><span><small>正式计价层</small><b>{data.inventory.valuation_layers}</b></span></div><p>估算金额使用商品当前平均采购价或采购价，只用于库存规模参考；历史毛利仍需销售出库与成本层对应。</p></section>
   </div>}

   {tab==='purchasing'&&<div className="analytics-two-column">
    <section className="analytics-block analytics-summary-list"><header><h3>采购执行概况</h3></header><div><span>期间采购单<strong>{data.purchasing.purchase_orders}</strong></span><span>期间采购金额<strong>{euro(data.purchasing.purchase_total)}</strong></span><span>当前在途批次<strong>{data.purchasing.active_inbound}</strong></span><span>逾期 / 缺 ETA<strong>{data.purchasing.overdue_inbound} / {data.purchasing.missing_eta}</strong></span></div></section>
    <RankedTable title="供应商采购贡献" columns={['供应商','采购单','采购金额']} rows={data.purchasing.top_suppliers.map(x=>[`${x.code} · ${x.name}`,x.orders,euro(x.amount)])}/>
   </div>}

   {tab==='finance'&&<div className="analytics-finance-grid">
    <article><span>开票金额</span><strong>{euro(data.finance.invoice_total)}</strong><small>{data.finance.invoice_count} 张有效发票</small></article>
    <article><span>回款金额</span><strong>{euro(data.finance.receipt_total)}</strong><small>{data.finance.receipt_count} 笔回款</small></article>
    <article><span>应收余额</span><strong>{euro(data.finance.outstanding_total)}</strong><small>所选期间发票当前未结清金额</small></article>
    <article className={data.finance.overdue_receivables?'danger':''}><span>逾期发票</span><strong>{data.finance.overdue_receivables}</strong><small>到期且仍有未结金额</small></article>
    <section className="analytics-block analytics-wide analytics-definition"><header><h3>财务边界</h3></header><p>订单销售额不等于会计收入；开票金额和回款金额分别按发票日期与付款日期统计。币种换算尚未应用到本页，因此当前金额口径以系统内 EUR 单据为准。</p></section>
   </div>}

   {tab==='quality'&&<div className="analytics-quality-grid">
    <section className="quality-score"><div><strong>{data.data_quality.score}</strong><span>/ 100</span></div><h3>数据可用度</h3><p>该分数只反映本页关键分析字段是否完整，不代表业务绩效。</p></section>
    <section className="analytics-block"><header><h3>数据缺口</h3><span>{data.data_quality.issues.length} 项</span></header><div className="quality-issues">{data.data_quality.issues.length?data.data_quality.issues.map(issue=><article className={issue.severity} key={issue.label}><AlertTriangle size={17}/><span><b>{issue.label}</b><small>{issue.detail}</small></span></article>):<div className="analytics-empty">当前未发现关键分析数据缺口</div>}</div></section>
    <section className="analytics-block analytics-wide"><header><h3>本页统计口径</h3></header><ol className="analytics-basis">{data.data_quality.basis.map(item=><li key={item}>{item}</li>)}</ol></section>
   </div>}
  </>}
 </div>
}
