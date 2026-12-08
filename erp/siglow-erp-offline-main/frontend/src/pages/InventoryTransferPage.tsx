import { useEffect, useState } from 'react'
import { ArrowRightLeft, CheckCircle2, PackageCheck, Plus, ScanLine, X } from 'lucide-react'
import { all, api } from '../api'
import Modal from '../components/Modal'
import Notice from '../components/Notice'
import { Location } from '../types'
import { dialog } from '../dialog'

type ScanProduct = { id:number; sku:string; source_reference:string; ean:string; name:string; base_uom:string; position_code:string }
type TransferLine = { id?:number; product:number; sku?:string; source_reference?:string; product_name?:string; quantity:string; lot_code:string; movement?:number|null }
type Transfer = { id:number; number:string; source_location:number; source_code:string; destination_location:number; destination_code:string; status:string; status_label:string; notes:string; created_at:string; lines:TransferLine[] }

const number = () => `TR-${Date.now()}`

export default function InventoryTransferPage({ token }:{ token:string }) {
  const [rows,setRows] = useState<Transfer[]>([])
  const [locations,setLocations] = useState<Location[]>([])
  const [open,setOpen] = useState(false)
  const [error,setError] = useState('')
  const [notice,setNotice] = useState('')
  const [busy,setBusy] = useState(false)
  const [scan,setScan] = useState('')
  const [form,setForm] = useState({number:number(),source_location:0,destination_location:0,notes:'',lines:[] as (TransferLine & {label:string})[]})

  const load = () => Promise.all([
    all<Transfer>('/inventory-transfers/',token), all<Location>('/locations/',token),
  ]).then(([transfers,locationRows])=>{setRows(transfers);setLocations(locationRows)}).catch(e=>setError(e.message))
  useEffect(()=>{void load()},[token])

  function begin(){
    const physical=locations.filter(x=>x.active&&['internal','quarantine'].includes(x.kind))
    setForm({number:number(),source_location:physical[0]?.id||0,destination_location:physical[1]?.id||0,notes:'',lines:[]})
    setScan(''); setOpen(true); setError('')
  }

  async function addScan(){
    if(!scan.trim()) return
    try{
      const product=await api<ScanProduct>('/inventory-transfers/resolve-product/',token,{method:'POST',body:JSON.stringify({token:scan.trim()})})
      const existing=form.lines.findIndex(line=>line.product===product.id)
      if(existing>=0){
        const lines=[...form.lines]; lines[existing]={...lines[existing],quantity:String(Number(lines[existing].quantity||0)+1)}
        setForm({...form,lines})
      }else{
        setForm({...form,lines:[...form.lines,{product:product.id,quantity:'1',lot_code:'',label:`${product.source_reference||product.sku} · ${product.name}`} ]})
      }
      setScan(''); setNotice(`已加入 ${product.source_reference||product.sku}`)
    }catch(e){setError((e as Error).message)}
  }

  async function create(event:React.FormEvent){
    event.preventDefault(); setBusy(true); setError('')
    try{
      await api('/inventory-transfers/',token,{method:'POST',body:JSON.stringify({...form,lines:form.lines.map(({label,...line})=>line)})})
      setOpen(false); setNotice('调拨单已创建，确认后锁定单据，完成时才生成库存流水。'); await load()
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }

  async function action(item:Transfer,name:string,body:Record<string,unknown>={}){
    setBusy(true);setError('')
    try{await api(`/inventory-transfers/${item.id}/${name}/`,token,{method:'POST',body:JSON.stringify(body)});await load();setNotice(name==='complete'?'调拨已完成并生成库存流水。':'调拨状态已更新。')}
    catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }

  const physical=locations.filter(x=>x.active&&['internal','quarantine'].includes(x.kind))
  return <>
    <section className="panel table-panel">
      <div className="panel-head"><div><span className="eyebrow">库存调拨</span><h2>库存调拨</h2><p>内部仓与隔离区之间使用正式调拨单；完成后生成不可变库存流水。</p></div><button className="primary" onClick={begin}><Plus size={16}/>新建调拨单</button></div>
      <Notice text={notice}/><Notice text={error} kind="error"/>
      {rows.length===0&&<div className="empty">暂无调拨单</div>}
      {rows.map(item=><article className="work-card" key={item.id}>
        <div className="work-head"><div><strong>{item.number}</strong><span>{item.source_code} → {item.destination_code} · {new Date(item.created_at).toLocaleString()}</span></div><div className="actions"><span className="pill">{item.status_label}</span>{item.status==='draft'&&<button onClick={()=>action(item,'confirm')} disabled={busy}><CheckCircle2 size={15}/>确认</button>}{item.status==='confirmed'&&<button className="primary" onClick={()=>action(item,'complete')} disabled={busy}><PackageCheck size={15}/>完成调拨</button>}{!['completed','cancelled'].includes(item.status)&&<button onClick={async()=>{const reason=await dialog.prompt('请输入取消原因（至少 3 个字符）');if(reason) void action(item,'cancel',{reason})}} disabled={busy}><X size={15}/>取消</button>}</div></div>
        <div className="table-wrap"><table><thead><tr><th>货号 / SKU</th><th>商品</th><th>数量</th><th>批次</th><th>库存流水</th></tr></thead><tbody>{item.lines.map((line,index)=><tr key={line.id||index}><td><strong>{line.source_reference||line.sku}</strong><small>{line.sku}</small></td><td>{line.product_name}</td><td>{Number(line.quantity).toLocaleString('zh-CN')}</td><td>{line.lot_code||'—'}</td><td>{line.movement||'—'}</td></tr>)}</tbody></table></div>
      </article>)}
    </section>
    {open&&<Modal title="新建库存调拨单" onClose={()=>setOpen(false)}><form className="form-grid workflow-form" onSubmit={create}>
      <label>调拨单号<input required value={form.number} onChange={e=>setForm({...form,number:e.target.value})}/></label>
      <label>来源库位<select required value={form.source_location} onChange={e=>setForm({...form,source_location:Number(e.target.value)})}><option value={0}>请选择</option>{physical.map(x=><option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}</select></label>
      <label>目标库位<select required value={form.destination_location} onChange={e=>setForm({...form,destination_location:Number(e.target.value)})}><option value={0}>请选择</option>{physical.map(x=><option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}</select></label>
      <label>备注<input value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/></label>
      <div className="wide-field scanner-row"><label>扫码或输入 SKU / 货号 / EAN<input value={scan} onChange={e=>setScan(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();void addScan()}}}/></label><button type="button" onClick={()=>void addScan()}><ScanLine size={16}/>加入</button></div>
      <div className="wide-field table-wrap"><table><thead><tr><th>商品</th><th>数量</th><th>批次</th><th/></tr></thead><tbody>{form.lines.map((line,index)=><tr key={line.product}><td>{line.label}</td><td><input type="number" min="0.001" step="0.001" required value={line.quantity} onChange={e=>{const lines=[...form.lines];lines[index]={...line,quantity:e.target.value};setForm({...form,lines})}}/></td><td><input value={line.lot_code} onChange={e=>{const lines=[...form.lines];lines[index]={...line,lot_code:e.target.value};setForm({...form,lines})}}/></td><td><button type="button" onClick={()=>setForm({...form,lines:form.lines.filter((_,i)=>i!==index)})}><X size={15}/></button></td></tr>)}</tbody></table></div>
      <div className="form-actions"><button type="button" onClick={()=>setOpen(false)}>取消</button><button className="primary" disabled={busy||form.lines.length===0}><ArrowRightLeft size={16}/>创建调拨单</button></div>
    </form></Modal>}
  </>
}
