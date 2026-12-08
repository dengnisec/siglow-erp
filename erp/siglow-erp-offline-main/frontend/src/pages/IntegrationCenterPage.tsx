import { FormEvent, useEffect, useMemo, useState } from 'react'
import { CheckCircle2, FileCheck2, Plus, Send } from 'lucide-react'
import CrudWorkspace from '../components/CrudWorkspace'
import Modal from '../components/Modal'
import Notice from '../components/Notice'
import { all, api } from '../api'
import { dialog } from '../dialog'

const modes=[{value:'offline',label:'未配置'},{value:'manual',label:'人工替代'},{value:'live',label:'在线接口'}]
const receiptStatuses=[
  {value:'delivered',label:'已送达 / 成功'},
  {value:'accepted',label:'已接受'},
  {value:'failed',label:'失败'},
  {value:'rejected',label:'已拒绝'},
]

type IntegrationJob={
  id:number;number:string;connector:string;operation:string;entity_type:string;entity_id:string;
  status:string;connector_mode:string
}
type IntegrationReceipt={
  id:number;job:number;receipt_type:string;external_reference:string;status:string;
  received_at:string;message:string;file?:string
}

function localDateTimeValue(){
  const value=new Date()
  value.setMinutes(value.getMinutes()-value.getTimezoneOffset())
  return value.toISOString().slice(0,16)
}

function ReceiptWorkspace({token}:{token:string}){
  const [jobs,setJobs]=useState<IntegrationJob[]>([])
  const [receipts,setReceipts]=useState<IntegrationReceipt[]>([])
  const [open,setOpen]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [file,setFile]=useState<File|null>(null)
  const [form,setForm]=useState({job:'',receipt_type:'',external_reference:'',status:'delivered',received_at:localDateTimeValue(),message:''})

  async function load(){
    try{
      const [jobRows,receiptRows]=await Promise.all([
        all<IntegrationJob>('/integration-jobs/',token),
        all<IntegrationReceipt>('/integration-receipts/',token),
      ])
      setJobs(jobRows)
      setReceipts(receiptRows)
      setError('')
    }catch(err){setError((err as Error).message)}
  }
  useEffect(()=>{void load()},[token])

  const waitingJobs=useMemo(()=>jobs.filter(item=>item.status==='waiting_receipt'),[jobs])
  const jobsById=useMemo(()=>new Map(jobs.map(item=>[item.id,item])),[jobs])
  const selectedJob=jobs.find(item=>item.id===Number(form.job))

  function begin(){
    const first=waitingJobs[0]
    setFile(null)
    setForm({
      job:first?String(first.id):'',receipt_type:first?.connector.toUpperCase()||'',external_reference:'',
      status:'delivered',received_at:localDateTimeValue(),message:'',
    })
    setError('')
    setOpen(true)
  }

  async function submit(event:FormEvent){
    event.preventDefault()
    if(!selectedJob){setError('请选择仍处于“等待回执”的接口任务。');return}
    if(selectedJob.connector_mode==='live'&&!file){setError('在线接口的人工核验必须上传真实回执文件。');return}
    if(!form.external_reference.trim()&&!file){setError('请填写外部参考号或上传回执文件。');return}
    const payload=new FormData()
    payload.append('receipt_type',form.receipt_type.trim())
    payload.append('external_reference',form.external_reference.trim())
    payload.append('status',form.status)
    payload.append('received_at',new Date(form.received_at).toISOString())
    payload.append('message',form.message.trim())
    if(file)payload.append('file',file)
    try{
      await api(`/integration-jobs/${selectedJob.id}/record-receipt/`,token,{method:'POST',body:payload})
      setOpen(false)
      setNotice(`任务 ${selectedJob.number} 的回执已登记，并已按回执状态更新任务。`)
      setError('')
      await load()
    }catch(err){setError((err as Error).message)}
  }

  return <section className="receipt-workspace">
    <header className="receipt-workspace-head">
      <div><span className="eyebrow">RECEIPT REGISTER</span><h2>接口回执</h2><p>回执记录是不可编辑的审计证据；只能从仍在等待回执的接口任务登记。</p></div>
      <button className="primary" disabled={!waitingJobs.length} onClick={begin}><Plus size={15}/>登记回执</button>
    </header>
    <div className="receipt-boundary"><FileCheck2 size={18}/><span><b>{waitingJobs.length} 个任务等待回执</b>人工或离线任务可用外部参考号登记；在线接口人工核验必须上传真实回执文件。</span></div>
    <Notice text={notice}/><Notice text={error} kind="error"/>
    <div className="table-wrap"><table><thead><tr><th>接口任务</th><th>接口 / 类型</th><th>外部参考号</th><th>回执状态</th><th>接收时间</th><th>证据</th><th>说明</th></tr></thead><tbody>
      {receipts.map(item=>{const job=jobsById.get(item.job);return <tr key={item.id}><td><b>{job?.number||`任务 #${item.job}`}</b><small>{job?`${job.entity_type} · ${job.entity_id}`:''}</small></td><td>{job?.connector||'-'}<small>{item.receipt_type}</small></td><td>{item.external_reference||'-'}</td><td><span className={`pill ${['accepted','success','succeeded','delivered'].includes(item.status)?'email-succeeded':'email-failed'}`}>{item.status}</span></td><td>{new Date(item.received_at).toLocaleString()}</td><td>{item.file?<a href={item.file} target="_blank" rel="noreferrer">查看文件</a>:'外部参考号'}</td><td>{item.message||'-'}</td></tr>})}
    </tbody></table>{!receipts.length&&<div className="empty">尚无接口回执记录</div>}</div>
    {open&&<Modal title="登记接口回执" onClose={()=>setOpen(false)}><form className="workflow-form receipt-form" onSubmit={submit}>
      <div className="receipt-truth-note">该操作会更新接口任务及关联业务单据状态。请只登记已经收到并可追溯的真实外部回执。</div>
      <Notice text={error} kind="error"/>
      <div className="form-grid">
        <label className="wide-field">等待回执任务<select required value={form.job} onChange={event=>{const job=jobs.find(item=>item.id===Number(event.target.value));setFile(null);setForm({...form,job:event.target.value,receipt_type:job?.connector.toUpperCase()||''})}}><option value="">请选择</option>{waitingJobs.map(item=><option key={item.id} value={item.id}>{item.number} · {item.connector} · {item.entity_type} {item.entity_id} · {item.connector_mode==='live'?'在线':'人工/离线'}</option>)}</select></label>
        <label>回执类型<input required value={form.receipt_type} onChange={event=>setForm({...form,receipt_type:event.target.value})} placeholder="EMAIL / SDI / API"/></label>
        <label>回执状态<select required value={form.status} onChange={event=>setForm({...form,status:event.target.value})}>{receiptStatuses.map(item=><option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <label>外部参考号<input value={form.external_reference} onChange={event=>setForm({...form,external_reference:event.target.value})} placeholder="回执编号、Message-ID 或承运商编号"/></label>
        <label>接收时间<input required type="datetime-local" value={form.received_at} onChange={event=>setForm({...form,received_at:event.target.value})}/></label>
        <label className="wide-field">回执证据文件<input type="file" accept=".pdf,.xml,.eml,.txt,.png,.jpg,.jpeg,application/pdf,message/rfc822,text/xml,image/*" onChange={event=>setFile(event.target.files?.[0]||null)}/><small>{selectedJob?.connector_mode==='live'?'在线接口人工核验必须上传；自动回执不通过此表单登记。':'可上传 PDF、XML、EML、图片或文本证据。'}</small></label>
        <label className="wide-field">回执说明<textarea rows={4} value={form.message} onChange={event=>setForm({...form,message:event.target.value})}/></label>
      </div>
      <div className="form-actions"><button type="button" onClick={()=>setOpen(false)}>取消</button><button className="primary"><CheckCircle2 size={15}/>确认登记</button></div>
    </form></Modal>}
  </section>
}

export default function IntegrationCenterPage({token}:{token:string}){
  const [tab,setTab]=useState<'config'|'job'|'receipt'>('config')
  return <div><div className="subtabs"><button className={tab==='config'?'active':''} onClick={()=>setTab('config')}>接口配置</button><button className={tab==='job'?'active':''} onClick={()=>setTab('job')}>接口任务</button><button className={tab==='receipt'?'active':''} onClick={()=>setTab('receipt')}>回执记录</button></div>
    {tab==='config'&&<CrudWorkspace token={token} endpoint="/connector-configs/" eyebrow="INTEGRATION CONTROL" title="外部接口配置" description="集中管理SDI、邮件、金蝶、友购和钉钉。未接入时使用人工替代流程，绝不显示虚假成功。" createLabel="新增接口" fields={[
      {key:'connector',label:'接口编码',required:true},{key:'display_name',label:'接口名称',required:true},{key:'mode',label:'运行方式',type:'select',options:modes,defaultValue:'offline'},{key:'endpoint',label:'接口地址'},{key:'credential_reference',label:'凭据引用'},{key:'active',label:'启用',type:'checkbox'},
    ]} columns={[{key:'connector',label:'编码'},{key:'display_name',label:'名称'},{key:'mode',label:'方式'},{key:'active',label:'启用'},{key:'last_checked_at',label:'上次检查'},{key:'last_check_status',label:'检查状态'},{key:'last_check_message',label:'说明'}]} extraActions={(row,reload)=><button onClick={async()=>{await api(`/connector-configs/${row.id}/check/`,token,{method:'POST'});reload()}}><CheckCircle2 size={14}/>检查</button>}/>} 
    {tab==='job'&&<CrudWorkspace token={token} endpoint="/integration-jobs/" eyebrow="INTEGRATION QUEUE" title="接口任务" description="业务单据先形成可审计任务，再进入待发送、等待回执、成功或失败状态。" createLabel="新建任务" fields={[
      {key:'number',label:'任务号',required:true},{key:'connector',label:'接口编码',required:true},{key:'operation',label:'操作',required:true},{key:'direction',label:'方向',type:'select',options:[{value:'outbound',label:'发送'},{value:'inbound',label:'接收'}],required:true},{key:'entity_type',label:'业务对象',required:true},{key:'entity_id',label:'业务编号',required:true},{key:'status',label:'状态',type:'select',options:[{value:'draft',label:'待准备'},{value:'ready',label:'待发送'}],defaultValue:'draft'},
    ]} columns={[{key:'number',label:'任务号'},{key:'connector',label:'接口'},{key:'operation',label:'操作'},{key:'entity_type',label:'业务对象'},{key:'entity_id',label:'业务编号'},{key:'connector_mode',label:'接口方式'},{key:'status',label:'状态'},{key:'attempt_count',label:'尝试次数'},{key:'last_error',label:'最近错误'}]} extraActions={(row,reload)=><>{['draft','failed'].includes(String(row.status))&&<button onClick={async()=>{await api(`/integration-jobs/${row.id}/mark-ready/`,token,{method:'POST'});reload()}}><CheckCircle2 size={14}/>准备</button>}{row.status==='ready'&&<button onClick={async()=>{const reference=await dialog.prompt('请输入人工发送参考号');if(reference===null)return;await api(`/integration-jobs/${row.id}/record-manual-send/`,token,{method:'POST',body:JSON.stringify({manual_reference:reference})});reload()}}><Send size={14}/>登记发送</button>}</>}/>} 
    {tab==='receipt'&&<ReceiptWorkspace token={token}/>} 
  </div>
}
