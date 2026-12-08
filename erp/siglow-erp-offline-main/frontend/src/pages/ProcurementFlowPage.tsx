import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Container, FileCheck2, RefreshCcw } from 'lucide-react'
import { api } from '../api'
import Notice from '../components/Notice'

type FlowRow={id:number;number:string;supplier:string;status:string;status_label:string;stage:string;supplier_pi_number:string;supplier_pi_confirmed:boolean;expected_date:string|null;shipment_count:number;open_shipment_count:number;next_eta:string|null;overdue:boolean;price_exception_count:number;outstanding_quantity:string;outstanding_value:string}
type FlowData={summary:{total:number;active:number;pi_missing:number;in_transit:number;overdue:number;price_exceptions:number};orders:FlowRow[]}
const money=(value:string|number)=>new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'}).format(Number(value)||0)

export default function ProcurementFlowPage({token,onOpen}:{token:string;onOpen:(target:string)=>void}){
 const [data,setData]=useState<FlowData|null>(null),[filter,setFilter]=useState('active'),[error,setError]=useState('')
 const load=()=>api<FlowData>('/purchase-orders/workbench/',token).then(setData).catch(e=>setError(e.message))
 useEffect(()=>{void load()},[token])
 const rows=useMemo(()=>data?.orders.filter(row=>filter==='all'||(filter==='active'?row.stage!=='已完成':filter==='exception'?(row.overdue||row.price_exception_count>0||!row.supplier_pi_confirmed):row.stage===filter))||[],[data,filter])
 return <section className="panel table-panel procurement-flow">
  <div className="panel-head"><div><span className="eyebrow">采购履约控制</span><h2>采购与 PI 流程工作台</h2><p>把采购确认、供应商 PI、在途、收货和价格差异放在一条业务链上，按下一步动作推进。</p></div><div className="actions"><button onClick={()=>void load()}><RefreshCcw size={15}/>刷新</button><button onClick={()=>onOpen('purchases')}>采购单</button><button onClick={()=>onOpen('inbound')}>在途货物</button></div></div>
  <Notice text={error} kind="error"/>
  {data&&<div className="commercial-metrics"><div><span>进行中</span><strong>{data.summary.active}</strong><small>未闭环采购单</small></div><div className={data.summary.pi_missing?'warning':''}><span>缺供应商 PI</span><strong>{data.summary.pi_missing}</strong><small>待回签或登记</small></div><div><span>在途</span><strong>{data.summary.in_transit}</strong><small>已有运输批次</small></div><div className={data.summary.overdue?'warning':''}><span>逾期</span><strong>{data.summary.overdue}</strong><small>ETA 已过期</small></div><div className={data.summary.price_exceptions?'warning':''}><span>价格异常</span><strong>{data.summary.price_exceptions}</strong><small>超目标价容差</small></div></div>}
  <div className="purchase-filters"><button className={filter==='active'?'active':''} onClick={()=>setFilter('active')}>进行中</button><button className={filter==='exception'?'active':''} onClick={()=>setFilter('exception')}>异常优先</button><button className={filter==='all'?'active':''} onClick={()=>setFilter('all')}>全部</button></div>
  <div className="table-wrap"><table><thead><tr><th>采购单 / 供应商</th><th>当前环节</th><th>供应商 PI</th><th>在途</th><th>下一 ETA</th><th>未到数量</th><th>未到金额</th><th>异常</th><th>去处理</th></tr></thead><tbody>{rows.map(row=><tr key={row.id} className={row.overdue||row.price_exception_count?'row-warning':''}><td><b>{row.number}</b><small>{row.supplier}</small></td><td><span className="pill">{row.stage}</span></td><td>{row.supplier_pi_confirmed?<span className="flow-ok"><FileCheck2 size={15}/>{row.supplier_pi_number}</span>:<span className="flow-alert"><AlertTriangle size={15}/>待登记</span>}</td><td>{row.open_shipment_count} / {row.shipment_count}</td><td>{row.next_eta||'—'}</td><td>{Number(row.outstanding_quantity).toLocaleString()}</td><td>{money(row.outstanding_value)}</td><td>{row.overdue?<span className="pill danger">ETA 逾期</span>:null}{row.price_exception_count?<span className="pill warning">价格 {row.price_exception_count}</span>:null}{!row.overdue&&!row.price_exception_count&&<CheckCircle2 size={16}/>}</td><td><button onClick={()=>onOpen(row.shipment_count?'inbound':'purchases')}>{row.shipment_count?<><Container size={14}/>查看在途</>:<>处理采购单</>}</button></td></tr>)}</tbody></table>{!rows.length&&<div className="empty">当前筛选没有采购流程</div>}</div>
 </section>
}
