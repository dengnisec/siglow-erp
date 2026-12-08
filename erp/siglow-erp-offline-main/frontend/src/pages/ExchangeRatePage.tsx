import { useCallback, useEffect, useMemo, useState } from 'react'
import { CheckCircle2, Plus, RefreshCcw, ShieldCheck } from 'lucide-react'
import { api, Page } from '../api'

type Rate={
 id:number;rate_date:string;source_currency:string;target_currency:string;rate:string;source:string
 source_url:string;retrieved_at:string|null;status:'reference'|'approved';approved_at:string|null;notes:string
}

const emptyForm={rate_date:new Date().toISOString().slice(0,10),source_currency:'USD',target_currency:'EUR',rate:'',source:'manual',notes:''}

export default function ExchangeRatePage({token}:{token:string}){
 const [rows,setRows]=useState<Rate[]>([])
 const [form,setForm]=useState(emptyForm)
 const [showForm,setShowForm]=useState(false)
 const [busy,setBusy]=useState(false)
 const [notice,setNotice]=useState('')
 const [error,setError]=useState('')
 const load=useCallback(async()=>{const data=await api<Page<Rate>>('/exchange-rates/?page_size=200',token);setRows(data.results)},[token])
 useEffect(()=>{void load()},[load])
 const latest=useMemo(()=>Object.values(rows.reduce<Record<string,Rate>>((acc,row)=>{if(!acc[row.source_currency])acc[row.source_currency]=row;return acc},{})),[rows])
 async function sync(){setBusy(true);setError('');setNotice('');try{await api('/exchange-rates/sync-ecb/',token,{method:'POST',body:'{}'});setNotice('ECB 每日参考汇率已同步，需财务审核后才能用于业务核算。');await load()}catch(err){setError((err as Error).message)}finally{setBusy(false)}}
 async function approve(row:Rate){setBusy(true);setError('');try{await api(`/exchange-rates/${row.id}/approve/`,token,{method:'POST',body:'{}'});await load()}catch(err){setError((err as Error).message)}finally{setBusy(false)}}
 async function create(e:React.FormEvent){e.preventDefault();setBusy(true);setError('');try{await api('/exchange-rates/',token,{method:'POST',body:JSON.stringify(form)});setForm(emptyForm);setShowForm(false);await load()}catch(err){setError((err as Error).message)}finally{setBusy(false)}}
 return <section className="panel exchange-rate-page">
  <div className="commercial-top"><div><span className="eyebrow">多币种与汇兑控制</span><h2>汇率看板与管理</h2><p>ECB 每工作日参考值与财务审核汇率分离；单据继续保存自己的历史汇率快照。</p></div><div className="actions"><button onClick={()=>setShowForm(value=>!value)}><Plus size={15}/>手工汇率</button><button className="primary" onClick={sync} disabled={busy}><RefreshCcw size={15} className={busy?'spin':''}/>同步 ECB</button></div></div>
  <div className="boundary-note"><b>会计边界：</b>ECB 公布的是参考汇率，不是实时交易价。同步记录默认“参考”，财务审核后才成为可用业务汇率；系统不会回写已审核记录。</div>
  {notice&&<div className="notice">{notice}</div>}{error&&<div className="notice error">{error}</div>}
  <div className="fx-cards">{latest.map(row=><article key={row.id}><small>{row.source_currency} → {row.target_currency}</small><strong>1 {row.source_currency} = {Number(row.rate).toFixed(6)} {row.target_currency}</strong><span>1 EUR = {(1/Number(row.rate)).toFixed(6)} {row.source_currency}</span><footer><em className={`pill ${row.status==='approved'?'doc-accepted':'doc-draft'}`}>{row.status==='approved'?'已审核':'参考'}</em><time>{row.rate_date} · {row.source}</time></footer></article>)}</div>
  {showForm&&<form className="fx-form" onSubmit={create}><label>日期<input type="date" value={form.rate_date} onChange={e=>setForm({...form,rate_date:e.target.value})} required/></label><label>源币种<input value={form.source_currency} maxLength={3} onChange={e=>setForm({...form,source_currency:e.target.value.toUpperCase()})} required/></label><label>目标币种<input value={form.target_currency} maxLength={3} onChange={e=>setForm({...form,target_currency:e.target.value.toUpperCase()})} required/></label><label>汇率<input type="number" min="0.000001" step="0.000001" value={form.rate} onChange={e=>setForm({...form,rate:e.target.value})} required/></label><label className="wide-field">备注<input value={form.notes} onChange={e=>setForm({...form,notes:e.target.value})}/></label><div className="form-actions"><button type="button" onClick={()=>setShowForm(false)}>取消</button><button className="primary" disabled={busy}>保存参考汇率</button></div></form>}
  <div className="table-wrap"><table><thead><tr><th>日期</th><th>币种对</th><th>1 源币种折 EUR</th><th>1 EUR 折源币种</th><th>来源</th><th>状态</th><th>审核时间</th><th>操作</th></tr></thead><tbody>{rows.map(row=><tr key={row.id}><td>{row.rate_date}</td><td>{row.source_currency}/{row.target_currency}</td><td>{Number(row.rate).toFixed(6)}</td><td>{(1/Number(row.rate)).toFixed(6)}</td><td>{row.source_url?<a href={row.source_url} target="_blank" rel="noreferrer">{row.source}</a>:row.source}</td><td><span className={`pill ${row.status==='approved'?'doc-accepted':'doc-draft'}`}>{row.status==='approved'?'已审核':'参考'}</span></td><td>{row.approved_at?new Date(row.approved_at).toLocaleString():'—'}</td><td>{row.status==='approved'?<span className="fx-approved"><CheckCircle2 size={14}/>已锁定</span>:<button onClick={()=>approve(row)} disabled={busy}><ShieldCheck size={14}/>审核采用</button>}</td></tr>)}</tbody></table></div>
 </section>
}
