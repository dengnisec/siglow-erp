import {ChevronRight} from 'lucide-react'
import {SalesOrder} from '../types'

type StageState='done'|'active'|'pending'|'blocked'
type Stage={label:string;module:string;entityId?:number;done:boolean;detail:string}
const n=(value:string|number|undefined)=>Number(value||0)

export default function OrderFlowStrip({order,onNavigate}:{order:SalesOrder;onNavigate:(module:string)=>void}){
  const pickings=order.documents.picking_lists||[]
  const deliveries=order.documents.delivery_notes||[]
  const packings=order.documents.packing_lists||[]
  const invoices=order.documents.invoices||[]
  const activePicking=[...pickings].reverse().find(item=>!['completed','cancelled'].includes(item.status))
  const latestDelivery=[...deliveries].reverse().find(item=>item.status!=='cancelled')
  const latestPacking=[...packings].reverse().find(item=>item.status!=='cancelled')
  const latestInvoice=[...invoices].reverse().find(item=>item.status!=='cancelled')
  const ordered=n(order.fulfillment.ordered),reserved=n(order.fulfillment.reserved)
  const stages:Stage[]=[
    {label:'订单确认',module:'orders',entityId:order.id,done:!['draft','cancelled'].includes(order.status),detail:`${order.number} · ${order.status_label}`},
    {label:'库存预留',module:'inventory',done:ordered>0&&reserved>=ordered,detail:`已预留 ${reserved} / 订购 ${ordered}`},
    {label:'配货',module:'picking',entityId:activePicking?.id||pickings.at(-1)?.id,done:pickings.some(item=>item.status==='completed'),detail:pickings.length?pickings.map(item=>`${item.number}（${item.status}）`).join('；'):'尚未生成配货单'},
    {label:'DDT',module:'delivery',entityId:latestDelivery?.id,done:deliveries.some(item=>item.status!=='cancelled'),detail:deliveries.length?deliveries.map(item=>`${item.number}（${item.status}）`).join('；'):'等待配货完成'},
    {label:'装箱',module:'packing-lists',entityId:latestPacking?.id,done:packings.some(item=>item.status==='finalized'),detail:packings.length?packings.map(item=>`${item.number}（${item.status}）`).join('；'):'尚未生成装箱单'},
    {label:'发货',module:'delivery',entityId:latestDelivery?.id,done:deliveries.some(item=>item.status==='shipped')||['shipped','invoiced'].includes(order.status),detail:latestDelivery?`${latestDelivery.number} · ${latestDelivery.status}`:'尚未发货'},
    {label:'开票',module:'invoices',entityId:latestInvoice?.id,done:invoices.some(item=>!['draft','cancelled'].includes(item.status))||order.status==='invoiced',detail:invoices.length?invoices.map(item=>`${item.number}（${item.status}）`).join('；'):'尚未开票'},
    {label:'回款',module:'receivables',entityId:latestInvoice?.id,done:invoices.length>0&&invoices.filter(item=>item.status!=='cancelled').every(item=>item.status==='paid'),detail:latestInvoice?`${latestInvoice.number} · ${latestInvoice.status}`:'等待正式发票'},
  ]
  const firstPending=stages.findIndex(stage=>!stage.done)
  function stateOf(stage:Stage,index:number):StageState{
    if(stage.done)return 'done'
    if(order.status==='cancelled')return 'blocked'
    return index===firstPending?'active':'pending'
  }
  function jump(stage:Stage){
    localStorage.setItem('siglow:sales-flow-focus',JSON.stringify({module:stage.module,entityId:stage.entityId||null,orderId:order.id}))
    onNavigate(stage.module)
  }
  return <div className="order-flow-strip" aria-label={`${order.number} 履约流程`}>
    {stages.map((stage,index)=>{const state=stateOf(stage,index);return <button key={stage.label} type="button" className={state} onClick={()=>jump(stage)} aria-label={`${stage.label}：${stage.detail}`}>
      <i>{state==='done'?'✓':index+1}</i><span>{stage.label}</span>{index<stages.length-1&&<ChevronRight size={13}/>}<em role="tooltip"><b>{stage.label}</b>{stage.detail}<small>点击进入对应业务界面</small></em>
    </button>})}
  </div>
}
