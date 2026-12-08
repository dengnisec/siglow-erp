import {useEffect,useMemo,useState} from 'react'
import {CheckCircle2,ChevronRight,FileText,PackageCheck,Receipt,RefreshCcw,Send,Truck} from 'lucide-react'
import {api} from '../api'
import {today} from '../quotation'
import EmailActionButton from './EmailActionButton'
import Notice from './Notice'
import { dialog } from '../dialog'

type Props={token:string;orderId:number;onChanged:()=>void}
type Flow={quotation:any|null;order:any;pickings:any[];deliveries:any[];packings:any[];commercial_invoices:any[];invoices:any[];locations:{id:number;code:string;name:string}[]}
type Stage={label:string;done:boolean;active:boolean}
const numberFor=(prefix:string)=>prefix+'-'+today().replaceAll('-','')+'-'
const n=(value:any)=>Number(value||0)
const money=(value:any,currency='EUR')=>new Intl.NumberFormat('it-IT',{style:'currency',currency}).format(n(value))

export default function SalesFlowWorkspace({token,orderId,onChanged}:Props){
 const [flow,setFlow]=useState<Flow|null>(null),[busy,setBusy]=useState(''),[notice,setNotice]=useState(''),[error,setError]=useState('')
 const [location,setLocation]=useState(''),[pickDrafts,setPickDrafts]=useState<Record<number,any[]>>({}),[packDrafts,setPackDrafts]=useState<Record<number,any[]>>({}),[logistics,setLogistics]=useState<Record<number,{carrier:string;tracking_number:string}>>({})
 async function load(){
  setError('')
  try{
   const data=await api<Flow>('/sales-orders/'+orderId+'/workflow/',token)
   setFlow(data)
   if(!location&&data.locations[0])setLocation(String(data.locations[0].id))
   const picks:Record<number,any[]>={}
   data.pickings.forEach(p=>{picks[p.id]=p.lines.map((x:any)=>({...x,picked_quantity:String(x.picked_quantity||0),lot_code:x.lot_code||'',expiry_date:x.expiry_date||null,exception_code:x.exception_code||'',exception_note:x.exception_note||''}))})
   setPickDrafts(picks)
   const packs:Record<number,any[]>={}
   data.packings.forEach(p=>{packs[p.id]=p.lines.map((x:any)=>({...x,carton_count:x.carton_count||0,net_weight_kg:x.net_weight_kg||'',gross_weight_kg:x.gross_weight_kg||'',volume_cbm:x.volume_cbm||'',dimensions_cm:x.dimensions_cm||''}))})
   setPackDrafts(packs)
   const log:Record<number,{carrier:string;tracking_number:string}>={}
   data.deliveries.forEach(d=>{log[d.id]={carrier:d.carrier||'',tracking_number:d.tracking_number||''}})
   setLogistics(log)
  }catch(e){setError((e as Error).message)}
 }
 useEffect(()=>{void load()},[orderId])
 async function run(key:string,path:string,body:any,message:string){setBusy(key);setError('');try{await api(path,token,{method:'POST',body:JSON.stringify(body)});setNotice(message);await load();onChanged()}catch(e){setError((e as Error).message)}finally{setBusy('')}}
 async function patch(key:string,path:string,body:any,message:string){setBusy(key);setError('');try{await api(path,token,{method:'PATCH',body:JSON.stringify(body)});setNotice(message);await load();onChanged()}catch(e){setError((e as Error).message)}finally{setBusy('')}}
 function jump(module:string,entityId?:number){if(entityId)localStorage.setItem('siglow:sales-flow-focus',JSON.stringify({module,entityId,orderId}));window.location.hash='#'+module}
 async function createPicking(){if(!flow?.order||!location)return;const number=await dialog.prompt('请输入配货单号',numberFor('PK'));if(number)void run('picking','/sales-orders/'+flow.order.id+'/create-picking/',{number,location:Number(location),lines:[]},'配货任务已生成')}
 function updatePick(pickingId:number,lineId:number,field:string,value:any){setPickDrafts(old=>({...old,[pickingId]:(old[pickingId]||[]).map(x=>x.id===lineId?{...x,[field]:value}:x)}))}
 function fillPicking(picking:any){setPickDrafts(old=>({...old,[picking.id]:(old[picking.id]||picking.lines).map((x:any)=>({...x,picked_quantity:String(x.requested_quantity),exception_code:'',exception_note:''}))}))}
 async function savePicking(picking:any,complete=false){
  const lines=(pickDrafts[picking.id]||picking.lines).map((x:any)=>({id:x.id,picked_quantity:x.picked_quantity,lot_code:x.lot_code||'',expiry_date:x.expiry_date||null,storage_bin:x.storage_bin||null,exception_code:n(x.picked_quantity)<n(x.requested_quantity)?(x.exception_code||'shortage'):'',exception_note:n(x.picked_quantity)<n(x.requested_quantity)?(x.exception_note||'数量不足'):''}))
  setBusy('pick-'+picking.id);setError('')
  try{
   await api('/picking-lists/'+picking.id+'/save-lines/',token,{method:'POST',body:JSON.stringify({lines})})
   if(complete){const ddt=await dialog.prompt('请输入 DDT 编号',numberFor('DDT'));if(!ddt){setBusy('');return}await api('/picking-lists/'+picking.id+'/complete/',token,{method:'POST',body:JSON.stringify({delivery_note_number:ddt,issue_date:today()})});setNotice('配货已完成并生成 DDT')}else setNotice('实配数量已保存')
   await load();onChanged()
  }catch(e){setError((e as Error).message)}finally{setBusy('')}
 }
 function updatePack(packingId:number,lineId:number,field:string,value:any){setPackDrafts(old=>({...old,[packingId]:(old[packingId]||[]).map(x=>x.id===lineId?{...x,[field]:value}:x)}))}
 async function savePacking(packing:any){const lines=(packDrafts[packing.id]||packing.lines).map((x:any)=>({id:x.id,carton_count:Number(x.carton_count||0),net_weight_kg:x.net_weight_kg||null,gross_weight_kg:x.gross_weight_kg||null,volume_cbm:x.volume_cbm||null,dimensions_cm:x.dimensions_cm||''}));await patch('pack-'+packing.id,'/packing-lists/'+packing.id+'/',{lines},'实装数据已保存')}
 async function createPacking(ddt:any){const number=await dialog.prompt('请输入装箱单号','PL-'+ddt.number);if(number)void run('create-pack-'+ddt.id,'/delivery-notes/'+ddt.id+'/create-packing-list/',{number,issue_date:ddt.issue_date},'装箱单草稿已生成')}
 async function saveLogistics(ddt:any){const value=logistics[ddt.id]||{carrier:'',tracking_number:''};await patch('log-'+ddt.id,'/delivery-notes/'+ddt.id+'/',value,'承运商和物流单号已保存')}
 async function createCommercial(ddt:any){const number=await dialog.prompt('请输入商业发票号','CI-'+ddt.number);if(number)void run('ci-'+ddt.id,'/delivery-notes/'+ddt.id+'/create-commercial-invoice/',{number},'商业发票已按实发数量生成')}
 async function createTaxInvoice(ddt:any){if(!flow?.order)return;const number=await dialog.prompt('请输入税务发票号',numberFor('INV'));if(!number)return;const lines=ddt.lines.filter((x:any)=>n(x.remaining_to_invoice)>0).map((x:any)=>{const orderLine=flow.order.lines.find((l:any)=>l.id===x.order_line);return {product:x.product,order_line:x.order_line,delivery_note_line:x.id,description:orderLine?.description||x.product_name||x.sku,quantity:x.remaining_to_invoice,unit_price:orderLine?.unit_price||'0',discount_percent:orderLine?.discount_percent||'0',vat_rate:orderLine?.vat_rate||'0'}});if(!lines.length){setError('该 DDT 已无待开票数量。');return}void run('invoice-'+ddt.id,'/sales-invoices/',{number,customer:flow.order.customer,order:flow.order.id,delivery_note:ddt.id,invoice_date:today(),due_date:null,currency:flow.order.currency,notes:'由销售订单履约流程生成',lines},'税务发票草稿已生成')}
 async function recordPayment(invoice:any){if(!flow?.order)return;const amount=await dialog.prompt('本次收款金额',String(invoice.outstanding_amount));if(!amount)return;const reference=await dialog.prompt('银行流水号或收款参考','')||'';void run('pay-'+invoice.id,'/payment-receipts/',{number:numberFor('REC')+Date.now().toString().slice(-5),customer:flow.order.customer,order:flow.order.id,payment_date:today(),amount,currency:invoice.currency,method:'bank',reference,notes:'销售订单详情登记',allocations:[{invoice:invoice.id,amount}]},'收款已登记并冲销应收')}

 const order=flow?.order,pickings=flow?.pickings||[],deliveries=flow?.deliveries||[],packings=flow?.packings||[],invoices=flow?.invoices||[]
 const activePicking=[...pickings].reverse().find(x=>!['completed','cancelled'].includes(x.status))
 const ordered=n(order?.fulfillment?.ordered),reserved=n(order?.fulfillment?.reserved),picked=n(order?.fulfillment?.picked),shipped=n(order?.fulfillment?.shipped)
 const packingDone=deliveries.length>0&&deliveries.every(ddt=>packings.some(p=>p.delivery_note===ddt.id&&p.status==='finalized'))
 const shipmentDone=Boolean(order&&['shipped','invoiced'].includes(order.status))
 const invoiceDone=Boolean(order&&order.status==='invoiced')
 const paymentDone=invoices.length>0&&invoices.filter(x=>x.status!=='cancelled').every(x=>n(x.outstanding_amount)===0)
 const stages:Stage[]=useMemo(()=>[
  {label:'订单确认',done:Boolean(order&&order.status!=='draft'),active:Boolean(order&&order.status==='draft')},
  {label:'库存预留',done:ordered>0&&reserved>=ordered,active:Boolean(order&&order.status==='confirmed')},
  {label:'配货',done:pickings.some(x=>x.status==='completed'),active:Boolean(order&&['allocated','picking'].includes(order.status))},
  {label:'DDT',done:deliveries.length>0,active:pickings.some(x=>x.status==='completed')&&!deliveries.length},
  {label:'装箱',done:packingDone,active:deliveries.length>0&&!packingDone},
  {label:'发货',done:shipmentDone,active:packingDone&&!shipmentDone},
  {label:'开票',done:invoiceDone,active:shipmentDone&&!invoiceDone},
  {label:'回款',done:paymentDone,active:invoices.some(x=>x.status!=='cancelled'&&n(x.outstanding_amount)>0)},
 ],[order,ordered,reserved,pickings,deliveries,packingDone,shipmentDone,invoiceDone,paymentDone,invoices])
 if(!flow)return <div className="sales-flow-loading">正在读取销售订单完整流程…</div>
 const goStage=(index:number)=>document.getElementById('order-flow-stage-'+(index+1))?.scrollIntoView({behavior:'smooth',block:'start'})

 return <section className="sales-flow-workspace">
  <header><div><span className="eyebrow">销售订单流程总控</span><h3>订单确认至回款</h3><p>{order.number} 的每一步均可在本页连续处理，也可跳转到对应专业界面。</p></div><button onClick={()=>void load()}><RefreshCcw size={14}/>刷新流程</button></header>
  <Notice text={notice}/><Notice text={error} kind="error"/>
  <div className="sales-flow-steps">{stages.map((s,i)=><button key={s.label} className={s.done?'done':s.active?'active':''} onClick={()=>goStage(i)}><i>{s.done?'✓':i+1}</i><span>{s.label}</span>{i<stages.length-1&&<ChevronRight size={14}/>}</button>)}</div>
  <div className="sales-flow-sections">
   <article className="flow-card" id="order-flow-stage-1"><header><span>1</span><div><b>订单确认</b><small>{order.number} · {order.status_label}</small></div></header><div className="flow-card-actions">{order.status==='draft'?<button className="primary" disabled={Boolean(busy)} onClick={()=>void run('confirm','/sales-orders/'+order.id+'/confirm/',{},'销售订单已确认')}>确认销售订单</button>:<span className="flow-ok"><CheckCircle2 size={15}/>订单已经确认</span>}</div></article>

   <article className="flow-card" id="order-flow-stage-2"><header><span>2</span><div><b>库存预留</b><small>确认可用库存并冻结本订单所需数量</small></div></header><div className="flow-kpis"><span>订购<b>{ordered}</b></span><span>已预留<b>{reserved}</b></span><span>已配货<b>{picked}</b></span><span>已发货<b>{shipped}</b></span></div><div className="flow-card-actions"><select value={location} onChange={e=>setLocation(e.target.value)}>{flow.locations.map(x=><option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}</select>{order.status==='confirmed'&&<button className="primary" onClick={()=>void run('allocate','/sales-orders/'+order.id+'/allocate/',{location:Number(location)},'库存已预留')}>预留库存</button>}{reserved>=ordered&&ordered>0&&<span className="flow-ok"><CheckCircle2 size={15}/>库存预留完成</span>}<button onClick={()=>jump('inventory')}>打开库存界面</button></div></article>

   <article className="flow-card" id="order-flow-stage-3"><header><span>3</span><div><b>配货</b><small>{activePicking?activePicking.number+' · '+activePicking.status_label:pickings.length?'本轮配货已完成':'尚未生成配货单'}</small></div></header>{activePicking?<><div className="flow-card-actions">{activePicking.status==='draft'&&<button className="primary" onClick={()=>void run('pick-start','/picking-lists/'+activePicking.id+'/start/',{},'配货任务已开始')}>开始配货</button>}{activePicking.status==='in_progress'&&<button onClick={()=>fillPicking(activePicking)}>一键按应配数量填满</button>}<button onClick={()=>jump('picking',activePicking.id)}>打开配货界面</button></div>{activePicking.status==='in_progress'&&<div className="inline-picking-lines">{(pickDrafts[activePicking.id]||activePicking.lines).map((line:any)=><div key={line.id}><span><b>{line.source_reference||line.sku}</b><small>{line.product_name} · 应配 {line.requested_quantity}</small></span><label>实配<input type="number" min="0" max={line.requested_quantity} step="0.001" value={line.picked_quantity} onChange={e=>updatePick(activePicking.id,line.id,'picked_quantity',e.target.value)}/></label><label>批次{line.requires_lot_tracking?' *':''}<input required={line.requires_lot_tracking} value={line.lot_code||''} onChange={e=>updatePick(activePicking.id,line.id,'lot_code',e.target.value)}/></label><label>有效期{line.requires_expiry_date?' *':''}<input required={line.requires_expiry_date} type="date" value={line.expiry_date||''} onChange={e=>updatePick(activePicking.id,line.id,'expiry_date',e.target.value||null)}/></label>{n(line.picked_quantity)<n(line.requested_quantity)&&<label>差异原因<select value={line.exception_code||'shortage'} onChange={e=>updatePick(activePicking.id,line.id,'exception_code',e.target.value)}><option value="shortage">库存短缺</option><option value="damaged">商品破损</option><option value="not_found">未找到商品</option><option value="other">其他</option></select></label>}</div>)}<div className="flow-card-actions"><button onClick={()=>void savePicking(activePicking)}>保存实配</button><button className="primary" onClick={()=>void savePicking(activePicking,true)}>完成配货并生成 DDT</button></div></div>}</>:<div className="flow-card-actions">{['allocated','picking','partially_shipped'].includes(order.status)&&<button className="primary" onClick={createPicking}>生成配货单</button>}<button onClick={()=>jump('picking')}>查看全部配货任务</button></div>}</article>

   <article className="flow-card" id="order-flow-stage-4"><header><span>4</span><div><b>DDT</b><small>{deliveries.length?deliveries.length+' 张发货批次':'等待配货完成'}</small></div></header>{deliveries.map(ddt=>{const packing=packings.find(x=>x.delivery_note===ddt.id);return <div className="inline-ddt-head" key={ddt.id}><b>{ddt.number}</b><span className={'pill picking-'+ddt.status}>{ddt.status_label}</span><small>{ddt.lines.length} 项 · {ddt.issue_date}</small><button onClick={()=>jump('delivery',ddt.id)}>查看 DDT</button>{!packing&&<button className="primary" onClick={()=>createPacking(ddt)}><PackageCheck size={14}/>下一步：生成装箱单</button>}</div>})}{!deliveries.length&&<p className="flow-empty">配货完成后自动生成 DDT，并在这里进入装箱。</p>}</article>

   <article className="flow-card" id="order-flow-stage-5"><header><span>5</span><div><b>装箱</b><small>录入箱数、重量和体积后确认实装</small></div></header>{packings.map(packing=><section className="inline-packing" key={packing.id}><div className="inline-packing-head"><b>{packing.number}</b><span>{packing.status_label}</span><button onClick={()=>jump('packing-lists',packing.id)}>打开装箱单</button></div>{packing.status==='draft'&&(packDrafts[packing.id]||packing.lines).map((line:any)=><div className="inline-pack-line" key={line.id}><span>{line.sku_snapshot}<small>{line.description} · 数量 {line.quantity}</small></span><label>箱数<input type="number" min="0" value={line.carton_count} onChange={e=>updatePack(packing.id,line.id,'carton_count',e.target.value)}/></label><label>净重 kg<input type="number" min="0" step="0.001" value={line.net_weight_kg} onChange={e=>updatePack(packing.id,line.id,'net_weight_kg',e.target.value)}/></label><label>毛重 kg<input type="number" min="0" step="0.001" value={line.gross_weight_kg} onChange={e=>updatePack(packing.id,line.id,'gross_weight_kg',e.target.value)}/></label><label>体积 m³<input type="number" min="0" step="0.0001" value={line.volume_cbm} onChange={e=>updatePack(packing.id,line.id,'volume_cbm',e.target.value)}/></label></div>)}{packing.status==='draft'&&<div className="flow-card-actions"><button onClick={()=>void savePacking(packing)}>保存实装</button><button className="primary" onClick={async()=>{await savePacking(packing);await run('pack-final','/packing-lists/'+packing.id+'/finalize/',{},'装箱单已确认')}}>保存并确认装箱</button></div>}</section>)}{!packings.length&&<p className="flow-empty">DDT 生成后，可在上一阶段创建装箱单。</p>}</article>

   <article className="flow-card" id="order-flow-stage-6"><header><span>6</span><div><b>发货</b><small>维护承运商和物流单号，确认后扣减实际库存</small></div></header>{deliveries.map(ddt=>{const packing=packings.find(x=>x.delivery_note===ddt.id);const log=logistics[ddt.id]||{carrier:'',tracking_number:''};return <section className="inline-logistics" key={ddt.id}><b>{ddt.number}</b><label>承运商<input disabled={ddt.status!=='draft'} value={log.carrier} onChange={e=>setLogistics(old=>({...old,[ddt.id]:{...log,carrier:e.target.value}}))}/></label><label>物流单号<input disabled={ddt.status!=='draft'} value={log.tracking_number} onChange={e=>setLogistics(old=>({...old,[ddt.id]:{...log,tracking_number:e.target.value}}))}/></label>{ddt.status==='draft'&&<button onClick={()=>void saveLogistics(ddt)}>保存物流</button>}{ddt.status==='draft'&&packing?.status==='finalized'&&<button className="primary" onClick={()=>void run('ship','/delivery-notes/'+ddt.id+'/ship/',{},'DDT 已发货并扣减实际库存')}><Truck size={14}/>确认发货</button>}{ddt.status==='shipped'&&<span className="flow-ok"><CheckCircle2 size={15}/>已发货</span>}<button onClick={()=>jump('delivery',ddt.id)}>打开发货界面</button></section>})}</article>

   <article className="flow-card" id="order-flow-stage-7"><header><span>7</span><div><b>开票</b><small>按 DDT 实发数量生成发票并处理 SDI</small></div></header>{deliveries.filter(x=>x.status==='shipped').map(ddt=><div className="flow-card-actions" key={ddt.id}><b>{ddt.number}</b>{!ddt.commercial_invoice_number&&<button onClick={()=>createCommercial(ddt)}><FileText size={14}/>生成商业发票</button>}{ddt.lines.some((x:any)=>n(x.remaining_to_invoice)>0)&&<button className="primary" onClick={()=>createTaxInvoice(ddt)}><Receipt size={14}/>生成税务发票</button>}</div>)}{invoices.map(invoice=><div className="inline-invoice" key={invoice.id}><span><b>{invoice.number}</b><small>{invoice.status_label} · {money(invoice.total,invoice.currency)} · 未收 {money(invoice.outstanding_amount,invoice.currency)}</small></span><div className="flow-card-actions">{invoice.status==='draft'&&<button className="primary" onClick={()=>void run('issue','/sales-invoices/'+invoice.id+'/issue/',{},'发票已正式开具')}>确认开具</button>}{['issued','partially_paid'].includes(invoice.status)&&<button onClick={()=>void run('sdi','/sales-invoices/'+invoice.id+'/prepare-sdi/',{},'SDI 接口任务已准备')}><Send size={14}/>准备 SDI</button>}<EmailActionButton token={token} label="发送发票" context={{entityType:'sales_invoice',entityId:invoice.id,documentNumber:invoice.number,recipient:flow.quotation?.contact_email||'',customerName:flow.quotation?.customer_name||order.customer_name,subject:'Invoice '+invoice.number,attachments:[{label:invoice.number+'.pdf',kind:'sales_invoice_pdf'},{label:invoice.number+'.xlsx',kind:'sales_invoice_xlsx'}]}}/><button onClick={()=>jump('invoices',invoice.id)}>打开发票</button></div></div>)}{!deliveries.some(x=>x.status==='shipped')&&<p className="flow-empty">DDT 发货后才允许根据实发数量开票。</p>}</article>

   <article className="flow-card" id="order-flow-stage-8"><header><span>8</span><div><b>回款</b><small>登记收款并冲销对应应收</small></div></header>{invoices.filter(x=>!['draft','cancelled'].includes(x.status)).map(invoice=><div className="inline-receivable" key={invoice.id}><span><b>{invoice.number}</b><small>含税 {money(invoice.total,invoice.currency)} · 已收 {money(invoice.paid_amount,invoice.currency)} · 未收 {money(invoice.outstanding_amount,invoice.currency)}</small></span>{n(invoice.outstanding_amount)>0?<button className="primary" onClick={()=>recordPayment(invoice)}>登记收款</button>:<span className="flow-ok"><CheckCircle2 size={15}/>已结清</span>}</div>)}<div className="flow-card-actions"><button onClick={()=>jump('receivables')}>打开应收总账</button><button onClick={()=>jump('invoices')}>打开全部发票</button></div></article>
  </div>
 </section>
}
