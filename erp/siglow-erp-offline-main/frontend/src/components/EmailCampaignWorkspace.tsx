import { useEffect, useState } from 'react'
import { Ban, MailCheck, Pause, Play, RefreshCw, Users } from 'lucide-react'
import { all, api } from '../api'
import Notice from './Notice'

type Campaign = {
  id:number;batch_key:string;name:string;status:string;status_label:string;recipient_count:number
  duplicate_count:number;suppressed_count:number;scheduled_at:string|null;send_rate_per_minute:number
  created_at:string;counts:{draft:number;ready:number;waiting_receipt:number;succeeded:number;failed:number;cancelled:number}
}

const statusText:Record<string,string>={draft:'草稿',ready:'待发送',paused:'已暂停',in_progress:'发送中',completed:'已完成',cancelled:'已取消'}

export default function EmailCampaignWorkspace({token}:{token:string}) {
  const [rows,setRows]=useState<Campaign[]>([])
  const [busy,setBusy]=useState('')
  const [error,setError]=useState('')
  async function load(){setError('');try{setRows(await all<Campaign>('/email-campaigns/',token))}catch(err){setError((err as Error).message)}}
  useEffect(()=>{void load()},[token])
  async function act(row:Campaign,action:'pause'|'resume'|'cancel'){
    setBusy(`${row.id}:${action}`);setError('')
    try{await api(`/email-campaigns/${row.id}/${action}/`,token,{method:'POST',body:'{}'});await load()}catch(err){setError((err as Error).message)}finally{setBusy('')}
  }
  const total=rows.reduce((sum,row)=>sum+row.recipient_count,0)
  const suppressed=rows.reduce((sum,row)=>sum+row.suppressed_count,0)
  const succeeded=rows.reduce((sum,row)=>sum+(row.counts?.succeeded||0),0)
  return <section className="campaign-workspace">
    <header><div><span className="eyebrow">群发控制台</span><h3>邮件批次</h3><p>查看每次一对一群发的准备、暂停和结果状态。这里不会自动触发外部发送。</p></div><button type="button" onClick={()=>void load()}><RefreshCw size={15}/>刷新</button></header>
    <Notice text={error} kind="error"/>
    <div className="campaign-metrics"><div><Users size={18}/><span>批次</span><b>{rows.length}</b></div><div><MailCheck size={18}/><span>收件人</span><b>{total}</b></div><div><MailCheck size={18}/><span>已送达</span><b>{succeeded}</b></div><div><Ban size={18}/><span>已拦截</span><b>{suppressed}</b></div></div>
    <div className="campaign-table-wrap"><table><thead><tr><th>批次/名称</th><th>收件人</th><th>任务进度</th><th>限速/计划</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map(row=><tr key={row.id}><td><b>{row.name}</b><small>{row.batch_key}<br/>{new Date(row.created_at).toLocaleString()}</small></td><td>{row.recipient_count}<small>去重 {row.duplicate_count} · 拦截 {row.suppressed_count}</small></td><td><span>待发 {row.counts?.ready||0} · 成功 {row.counts?.succeeded||0}</span><small>失败 {row.counts?.failed||0} · 取消 {row.counts?.cancelled||0}</small></td><td>{row.send_rate_per_minute}/分钟<small>{row.scheduled_at?new Date(row.scheduled_at).toLocaleString():'立即进入待发队列'}</small></td><td><i className={`status-pill ${row.status}`}>{statusText[row.status]||row.status_label}</i></td><td><div className="campaign-actions">{row.status!=='paused'&&row.status!=='cancelled'&&<button disabled={Boolean(busy)} onClick={()=>void act(row,'pause')}><Pause size={14}/>暂停</button>}{row.status==='paused'&&<button disabled={Boolean(busy)} onClick={()=>void act(row,'resume')}><Play size={14}/>恢复</button>}{!['cancelled','completed'].includes(row.status)&&<button disabled={Boolean(busy)} onClick={()=>void act(row,'cancel')}><Ban size={14}/>取消</button>}</div></td></tr>)}{!rows.length&&<tr><td colSpan={6} className="empty-cell">暂无群发批次。使用“写邮件 → 一对一群发”创建首个批次。</td></tr>}</tbody></table></div>
  </section>
}
