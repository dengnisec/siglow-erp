import { Archive, CheckCircle2, Forward, Link2, Mail, MailOpen, Paperclip, Reply, Send, Star, StarOff, UserRound, XCircle } from 'lucide-react'
import { FormEvent, useEffect, useState } from 'react'
import Modal from './Modal'

export type EmailMember = { id: number; username: string; display_name: string }
export type EmailAttachment = { label: string; kind?: string; url?: string }

export type InboundMessage = {
  id:number;number:string;thread:number;thread_status:string;thread_entity_type:string;thread_entity_id:string;
  thread_document_number:string;from_email:string;from_name:string;to:string[];cc:string[];subject:string;
  body_text:string;attachments:EmailAttachment[];received_at:string;is_read:boolean;read_at:string|null;
  starred:boolean;archived:boolean;mailbox_name:string;mailbox_email:string;assigned_to:number|null;
  assigned_to_name:string;source_label:string
}

export type OutboundMessage = {
  id:number;number:string;entity_type:string;entity_id:string;document_number:string;recipient_email:string;
  language:string;subject:string;body:string;attachments:EmailAttachment[];status:string;status_label:string;
  connector_mode:string;sent_at:string|null;created_at:string;integration_job:number|null;
  context_snapshot:Record<string,unknown>
}

const businessOptions = [
  ['quotation','报价单'],['sales_contract','销售合同'],['sales_order','销售订单'],['proforma','PI 单据'],
  ['commercial_invoice','商业发票'],['sales_invoice','销售发票'],['customer_statement','客户对账单'],
  ['credit_note','贷项通知单'],['purchase_order','采购单'],['delivery_note','DDT 发货'],
  ['packing_list','装箱单'],['sales_return','销售退货'],['manual','其他业务'],
]

function AttachmentList({items}:{items:EmailAttachment[]}) {
  if (!items.length) return <p className="email-empty-note">无附件</p>
  return <div className="email-attachment-list">{items.map((item,index)=><article key={`${item.label}-${index}`}><Paperclip size={15}/><div><b>{item.label}</b><small>{item.kind||'邮件附件'}</small></div>{item.url&&<a href={item.url} target="_blank" rel="noreferrer">打开</a>}</article>)}</div>
}

export function InboundDetailModal({message,members,onClose,onReply,onForward,onAction,onAssign,onLink}:{
  message:InboundMessage;members:EmailMember[];onClose:()=>void;onReply:()=>void;onForward:()=>void;
  onAction:(name:'mark-read'|'mark-unread'|'toggle-star'|'archive')=>Promise<void>;
  onAssign:(member:string)=>Promise<void>;onLink:(payload:{entity_type:string;entity_id:string;document_number:string})=>Promise<void>
}) {
  const [linkOpen,setLinkOpen]=useState(false)
  const [link,setLink]=useState({entity_type:message.thread_entity_type||'quotation',entity_id:message.thread_entity_id||'',document_number:message.thread_document_number||''})
  useEffect(()=>setLink({entity_type:message.thread_entity_type||'quotation',entity_id:message.thread_entity_id||'',document_number:message.thread_document_number||''}),[message])
  async function submitLink(event:FormEvent){event.preventDefault();await onLink(link);setLinkOpen(false)}
  return <Modal title={`来信详情 · ${message.number}`} onClose={onClose}>
    <div className="email-detail-modal">
      <header className="email-detail-heading"><div><span className="pill">{message.source_label}</span><h3>{message.subject}</h3><p><Mail size={15}/>{message.from_name||message.from_email} &lt;{message.from_email}&gt;</p></div><button className="icon-button" aria-label={message.starred?'取消星标':'添加星标'} onClick={()=>void onAction('toggle-star')}>{message.starred?<Star size={19} fill="currentColor"/>:<StarOff size={19}/>}</button></header>
      <div className="email-detail-summary">
        <article><span>收件时间</span><b>{new Date(message.received_at).toLocaleString()}</b></article>
        <article><span>收件邮箱</span><b>{message.mailbox_email||message.to.join(', ')||'未记录'}</b></article>
        <article><span>阅读状态</span><b>{message.is_read?'已读':'未读'}</b></article>
        <article><span>会话状态</span><b>{message.thread_status||'进行中'}</b></article>
      </div>
      <div className="email-detail-actions"><button className="primary" onClick={onReply}><Reply size={15}/>回复</button><button onClick={onForward}><Forward size={15}/>转发</button><button onClick={()=>void onAction(message.is_read?'mark-unread':'mark-read')}><MailOpen size={15}/>{message.is_read?'标记未读':'标记已读'}</button><button onClick={()=>void onAction('archive')}><Archive size={15}/>归档</button></div>
      <section className="email-message-body"><h4>邮件正文</h4><pre>{message.body_text||'（无正文）'}</pre></section>
      <div className="email-detail-grid"><section className="email-business-panel"><div className="section-title"><div><span>业务协同</span><h4>负责人和关联单据</h4></div><button onClick={()=>setLinkOpen(value=>!value)}><Link2 size={14}/>{linkOpen?'收起':'关联业务'}</button></div><label><UserRound size={15}/>负责人<select value={message.assigned_to||''} onChange={event=>void onAssign(event.target.value)}><option value="">未分配</option>{members.map(member=><option key={member.id} value={member.id}>{member.display_name||member.username}</option>)}</select></label>{message.thread_document_number?<div className="linked-document"><CheckCircle2 size={15}/><span>{businessOptions.find(item=>item[0]===message.thread_entity_type)?.[1]||message.thread_entity_type}<b>{message.thread_document_number}</b></span></div>:<p className="email-empty-note">尚未关联业务单据</p>}{linkOpen&&<form className="email-link-form" onSubmit={submitLink}><label>业务类型<select value={link.entity_type} onChange={event=>setLink({...link,entity_type:event.target.value})}>{businessOptions.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><label>业务记录 ID<input required value={link.entity_id} onChange={event=>setLink({...link,entity_id:event.target.value})}/></label><label>单据编号<input required value={link.document_number} onChange={event=>setLink({...link,document_number:event.target.value})}/></label><button className="primary">保存关联</button></form>}</section><section><div className="section-title"><div><span>附件</span><h4>{message.attachments.length} 个文件</h4></div></div><AttachmentList items={message.attachments}/></section></div>
    </div>
  </Modal>
}

export function OutboundDetailModal({message,onClose,onAction,onReceipt}:{message:OutboundMessage;onClose:()=>void;onAction:(name:'mark-ready'|'record-manual-send'|'send-online'|'cancel')=>Promise<void>;onReceipt:(delivered:boolean)=>Promise<void>}) {
  return <Modal title={`发件详情 · ${message.number}`} onClose={onClose}><div className="email-detail-modal"><header className="email-detail-heading"><div><span className={`pill email-${message.status}`}>{message.status_label}</span><h3>{message.subject}</h3><p><Mail size={15}/>{message.recipient_email}</p></div></header><div className="email-detail-summary"><article><span>关联单据</span><b>{message.document_number||'未关联'}</b></article><article><span>语言</span><b>{message.language.toUpperCase()}</b></article><article><span>创建时间</span><b>{new Date(message.created_at).toLocaleString()}</b></article><article><span>发送方式</span><b>{message.connector_mode==='live'?'在线 SMTP':message.connector_mode==='manual'?'人工登记':'未配置'}</b></article></div><div className="email-detail-actions">{['draft','failed'].includes(message.status)&&<button className="primary" onClick={()=>void onAction('mark-ready')}><CheckCircle2 size={15}/>准备发送</button>}{message.status==='ready'&&<button className="primary" onClick={()=>void onAction(message.connector_mode==='live'?'send-online':'record-manual-send')}><Send size={15}/>{message.connector_mode==='live'?'在线发送':'登记发送'}</button>}{message.status==='waiting_receipt'&&<><button className="primary" onClick={()=>void onReceipt(true)}><CheckCircle2 size={15}/>登记送达</button><button onClick={()=>void onReceipt(false)}><XCircle size={15}/>登记退信/失败</button></>}{!['succeeded','cancelled'].includes(message.status)&&<button onClick={()=>void onAction('cancel')}>取消任务</button>}</div><section className="email-message-body"><h4>邮件正文</h4><pre>{message.body||'（无正文）'}</pre></section><section><div className="section-title"><div><span>附件</span><h4>{message.attachments.length} 个文件</h4></div></div><AttachmentList items={message.attachments}/></section>{message.status==='waiting_receipt'&&<div className="email-truth-note">邮件已提交至发件服务器，但尚无最终送达证据。只有收到送达回执或人工核实后，才应标记为“已送达”。</div>}</div></Modal>
}
