import { FormEvent, useEffect, useMemo, useState } from 'react'
import { Eye, FileText, Mail, Paperclip, Send, ShieldAlert, UserPlus, Users } from 'lucide-react'
import { all, api } from '../api'
import BulkRecipientPicker, { type BulkRecipient } from './BulkRecipientPicker'
import Modal from './Modal'
import Notice from './Notice'
import RichEmailEditor from './RichEmailEditor'

export type EmailAttachment = { label: string; kind: string; url?: string }
export type EmailContext = {
  entityType: string
  entityId: string | number
  documentNumber: string
  recipient?: string
  language?: 'zh' | 'en' | 'it'
  subject?: string
  body?: string
  customerName?: string
  threadId?: number
  inReplyTo?: number
  attachments?: EmailAttachment[]
  contextSnapshot?: Record<string, unknown>
}

type Template = {
  id: number
  name: string
  entity_type: string
  language: 'zh' | 'en' | 'it'
  subject_template: string
  body_template: string
  default_attachments: EmailAttachment[]
}
type SavedEmail = { id: number; number: string; status: string; status_label: string }
type BulkSavedEmail = { batch_key:string;created_count:number;prepared_count:number;duplicate_count:number;suppressed_count:number;items:SavedEmail[] }
type Mailbox = { id: number; name: string; email_address: string; active: boolean; mode: string; default_outbound: boolean }

const defaultBody: Record<'zh' | 'en' | 'it', string> = {
  zh: '您好：\n\n请查收单据 {{document_number}}。\n\nSIGLOW',
  en: 'Dear customer,\n\nPlease find document {{document_number}} attached.\n\nSIGLOW',
  it: 'Gentile cliente,\n\nin allegato trova il documento {{document_number}}.\n\nSIGLOW',
}

function splitAddresses(value: string) {
  return value.split(/[,;\n]/).map(item => item.trim()).filter(Boolean)
}

function renderTemplate(value: string, context: EmailContext) {
  return value
    .replaceAll('{{document_number}}', context.documentNumber)
    .replaceAll('{{customer_name}}', context.customerName || '')
    .replaceAll('{{entity_type}}', context.entityType)
}

function toHtml(value:string){return value.split(/\n{2,}/).map(block=>`<p>${block.replaceAll('\n','<br>')}</p>`).join('')}
function renderRecipient(value:string,recipient?:BulkRecipient){return value.replaceAll('{{customer_name}}',recipient?.name||'').replaceAll('{{recipient_email}}',recipient?.email||'').replaceAll('{{recipient_code}}',recipient?.code||'')}

export default function EmailComposerModal({ token, context, onClose, onSaved }: {
  token: string
  context: EmailContext
  onClose: () => void
  onSaved?: (email: SavedEmail) => void
}) {
  const initialLanguage = context.language || 'it'
  const [templates, setTemplates] = useState<Template[]>([])
  const [mailboxes, setMailboxes] = useState<Mailbox[]>([])
  const [mailboxId, setMailboxId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [recipient, setRecipient] = useState(context.recipient || '')
  const [sendMode, setSendMode] = useState<'single'|'bulk'>('single')
  const [bulkRecipients, setBulkRecipients] = useState<BulkRecipient[]>([])
  const [recipientPickerOpen, setRecipientPickerOpen] = useState(false)
  const [cc, setCc] = useState('')
  const [bcc, setBcc] = useState('')
  const [language, setLanguage] = useState<'zh' | 'en' | 'it'>(initialLanguage)
  const [subject, setSubject] = useState(context.subject || context.documentNumber)
  const [body, setBody] = useState(renderTemplate(context.body || defaultBody[initialLanguage], context))
  const [bodyHtml,setBodyHtml]=useState(toHtml(renderTemplate(context.body || defaultBody[initialLanguage], context)))
  const [attachments, setAttachments] = useState<EmailAttachment[]>(context.attachments || [])
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [campaignName,setCampaignName]=useState(`邮件群发 ${new Date().toLocaleDateString()}`)
  const [priority,setPriority]=useState('normal')
  const [scheduledAt,setScheduledAt]=useState('')
  const [sendRate,setSendRate]=useState(20)
  const [showPreview,setShowPreview]=useState(false)
  const [previewIndex,setPreviewIndex]=useState(0)
  const [uploading,setUploading]=useState(false)

  useEffect(() => {
    all<Template>(`/email-templates/?entity_type=${encodeURIComponent(context.entityType)}`, token)
      .then(setTemplates)
      .catch(() => setTemplates([]))
  }, [token, context.entityType])

  useEffect(() => {
    all<Mailbox>('/mailbox-accounts/', token).then(items => {
      const available = items.filter(item => item.active && item.mode === 'live')
      setMailboxes(available)
      const preferred = available.find(item => item.default_outbound) || available[0]
      setMailboxId(preferred ? String(preferred.id) : '')
    }).catch(() => setMailboxes([]))
  }, [token])

  const matchingTemplates = useMemo(
    () => templates.filter(template => template.language === language && (!template.entity_type || template.entity_type === context.entityType)),
    [templates, language, context.entityType],
  )

  function applyTemplate(template: Template) {
    setTemplateId(String(template.id))
    setLanguage(template.language)
    setSubject(renderTemplate(template.subject_template, context))
    setBody(renderTemplate(template.body_template, context))
    setBodyHtml(toHtml(renderTemplate(template.body_template, context)))
    if (template.default_attachments?.length) setAttachments(template.default_attachments)
  }

  useEffect(() => {
    const template = templates.find(item => item.language === initialLanguage && (!item.entity_type || item.entity_type === context.entityType))
    if (template && !templateId) applyTemplate(template)
  }, [templates])

  function changeLanguage(next: 'zh' | 'en' | 'it') {
    const template = templates.find(item => item.language === next && (!item.entity_type || item.entity_type === context.entityType))
    if (template) applyTemplate(template)
    else {
      setLanguage(next)
      setTemplateId('')
      setBody(renderTemplate(defaultBody[next], context))
      setBodyHtml(toHtml(renderTemplate(defaultBody[next], context)))
    }
  }

  function chooseTemplate(id: string) {
    setTemplateId(id)
    const template = templates.find(item => item.id === Number(id))
    if (!template) return
    applyTemplate(template)
  }

  function insertMacro(value:string) {
    setBody(current=>`${current}${current.endsWith('\n')?'':'\n'}${value}`)
    setBodyHtml(current=>`${current}<p>${value}</p>`)
  }

  async function uploadAttachment(file:File){
    setUploading(true);setError('')
    try{const form=new FormData();form.append('entity_type','email_draft');form.append('entity_id',String(context.entityId));form.append('original_name',file.name);form.append('file',file)
      const saved=await api<{file:string;original_name:string}>('/document-attachments/',token,{method:'POST',body:form})
      setAttachments(current=>[...current,{label:saved.original_name||file.name,kind:'uploaded',url:saved.file}])
    }catch(err){setError((err as Error).message)}finally{setUploading(false)}
  }

  async function save(prepare = false) {
    if(sendMode==='bulk'&&!bulkRecipients.length){setError('请先选择至少一位群发收件人。');return}
    setBusy(prepare ? 'prepare' : 'save')
    setError('')
    setNotice('')
    try {
      const commonPayload = {
        entity_type: context.entityType,
        entity_id: String(context.entityId),
        document_number: context.documentNumber,
        cc: splitAddresses(cc),
        bcc: splitAddresses(bcc),
        language,
        subject,
        body,
        body_html: bodyHtml,
        attachments,
        mailbox: mailboxId ? Number(mailboxId) : null,
        template: templateId ? Number(templateId) : null,
        thread: context.threadId || null,
        in_reply_to: context.inReplyTo || null,
        context_snapshot: { customer_name: context.customerName || '', ...(context.contextSnapshot || {}) },
      }
      if(sendMode==='bulk'){
        const batch=await api<BulkSavedEmail>('/outbound-emails/bulk-create/',token,{
          method:'POST',
          body:JSON.stringify({...commonPayload,prepare,campaign_name:campaignName,priority,scheduled_at:scheduledAt||null,send_rate_per_minute:sendRate,recipients:bulkRecipients.map(item=>({email:item.email,name:item.name,code:item.code||'',source:item.source,source_id:item.sourceId||null}))}),
        })
        setNotice(prepare?`已生成 ${batch.prepared_count} 个独立待发送任务，拦截 ${batch.suppressed_count||0} 个禁止发送地址；尚未对外发送。`:`已保存 ${batch.created_count} 封独立草稿。`)
        if(batch.items[0])onSaved?.(batch.items[0])
        return
      }
      const email = await api<SavedEmail>('/outbound-emails/', token, {
        method: 'POST',
        body: JSON.stringify({
          recipient_email: recipient,
          ...commonPayload,
        }),
      })
      if (prepare) {
        const ready = await api<SavedEmail>(`/outbound-emails/${email.id}/mark-ready/`, token, { method: 'POST', body: '{}' })
        setNotice('邮件已进入待发送队列，尚未对外发送。')
        onSaved?.(ready)
      } else {
        setNotice('邮件草稿已保存。')
        onSaved?.(email)
      }
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy('')
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    void save(false)
  }

  return <Modal title={`${sendMode==='bulk'?'一对一群发':'发送邮件'} · ${context.documentNumber}`} onClose={onClose}>
    <form className="email-composer" onSubmit={submit}>
      <div className="email-boundary">
        <ShieldAlert size={18}/>
        <span><b>发送边界</b>{mailboxes.length?'“保存并准备发送”仍只建立可审计任务；必须在发件任务中再次确认“在线发送”才会向外部发送。':'当前没有启用的在线邮箱；保存和准备发送不会向外部邮箱发送。'}</span>
      </div>
      <Notice text={notice}/><Notice text={error} kind="error"/>
      <div className="email-send-mode" role="tablist" aria-label="邮件发送方式"><button type="button" className={sendMode==='single'?'active':''} onClick={()=>setSendMode('single')}><Mail size={15}/>普通邮件</button><button type="button" className={sendMode==='bulk'?'active':''} onClick={()=>setSendMode('bulk')}><Users size={15}/>一对一群发</button><span>{sendMode==='bulk'?'每位收件人独立建稿，不公开其他地址':'发送给单个主要收件人'}</span></div>
      <div className="form-grid">
        <label>发件邮箱<select value={mailboxId} onChange={event => setMailboxId(event.target.value)}><option value="">未指定</option>{mailboxes.map(mailbox => <option key={mailbox.id} value={mailbox.id}>{mailbox.name} · {mailbox.email_address}</option>)}</select></label>
        <label>邮件模板<select value={templateId} onChange={event => chooseTemplate(event.target.value)}><option value="">不使用模板</option>{matchingTemplates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}</select></label>
        <label>语言<select value={language} onChange={event => changeLanguage(event.target.value as 'zh' | 'en' | 'it')}><option value="zh">中文</option><option value="en">English</option><option value="it">Italiano</option></select></label>
        {sendMode==='single'?<label className="wide-field">收件人<input required type="email" value={recipient} onChange={event => setRecipient(event.target.value)} placeholder="customer@example.com"/></label>:<div className="wide-field bulk-recipient-summary"><div><span>一对一发送给</span><b>{bulkRecipients.length} 位收件人</b><small>{bulkRecipients.length?bulkRecipients.slice(0,3).map(item=>item.name).join('、')+(bulkRecipients.length>3?` 等 ${bulkRecipients.length} 位`:''):'请从客户、供应商或手工地址中选择'}</small></div><button type="button" className="primary" onClick={()=>setRecipientPickerOpen(true)}><UserPlus size={15}/>{bulkRecipients.length?'管理收件人':'添加收件人'}</button></div>}
        {sendMode==='bulk'&&<><label>批次名称<input value={campaignName} onChange={event=>setCampaignName(event.target.value)} placeholder="例如：11 月客户回访"/></label><label>发送优先级<select value={priority} onChange={event=>setPriority(event.target.value)}><option value="low">低</option><option value="normal">普通</option><option value="high">高</option></select></label><label>计划时间<input type="datetime-local" value={scheduledAt} onChange={event=>setScheduledAt(event.target.value)}/></label><label>每分钟上限<input type="number" min={1} max={120} value={sendRate} onChange={event=>setSendRate(Number(event.target.value)||1)}/></label></>}
        <label>抄送<input value={cc} onChange={event => setCc(event.target.value)} placeholder="多个地址用逗号分隔"/></label>
        <label>密送<input value={bcc} onChange={event => setBcc(event.target.value)} placeholder="多个地址用逗号分隔"/></label>
        <label className="wide-field">主题<input required value={subject} onChange={event => setSubject(event.target.value)}/></label>
        <div className="wide-field email-macro-toolbar"><span>插入变量</span><button type="button" onClick={()=>insertMacro('{{customer_name}}')}>客户名称</button><button type="button" onClick={()=>insertMacro('{{recipient_email}}')}>收件邮箱</button><button type="button" onClick={()=>insertMacro('{{recipient_code}}')}>客户编码</button><small>{sendMode==='bulk'?'生成任务时会按收件人分别替换':'变量会保留到邮件任务中'}</small></div>
        <div className="wide-field"><span className="field-label">正文</span><RichEmailEditor html={bodyHtml} onChange={(html,text)=>{setBodyHtml(html);setBody(text)}}/></div>
      </div>
      <section className="email-attachments">
        <h4><FileText size={16}/>附件清单 <label className="attachment-upload"><Paperclip size={14}/>{uploading?'上传中…':'上传附件'}<input type="file" disabled={uploading} onChange={event=>{const file=event.target.files?.[0];if(file)void uploadAttachment(file);event.currentTarget.value='' }}/></label></h4>
        {attachments.map((attachment, index) => <div key={`${attachment.kind}-${index}`}><Mail size={14}/><span>{attachment.label}</span><button type="button" onClick={() => setAttachments(list => list.filter((_, itemIndex) => itemIndex !== index))}>移除</button></div>)}
        {!attachments.length && <p>当前没有附件；可先保存草稿，待正式单据生成后补充。</p>}
      </section>
      {showPreview&&<section className="email-preview"><header><div><Eye size={16}/><b>发送预览</b></div>{sendMode==='bulk'&&bulkRecipients.length>1?<select value={previewIndex} onChange={event=>setPreviewIndex(Number(event.target.value))}>{bulkRecipients.map((item,index)=><option key={item.key} value={index}>{item.name} · {item.email}</option>)}</select>:null}</header><dl><div><dt>收件人</dt><dd>{sendMode==='bulk'?bulkRecipients[previewIndex]?.email:recipient}</dd></div><div><dt>主题</dt><dd>{renderRecipient(subject,bulkRecipients[previewIndex])}</dd></div></dl><iframe title="邮件正文预览" sandbox="" srcDoc={`<!doctype html><html><head><meta charset="utf-8"><style>body{font:14px/1.65 Arial,sans-serif;color:#172033;padding:18px}img{max-width:100%}</style></head><body>${renderRecipient(bodyHtml,bulkRecipients[previewIndex])}</body></html>`}/></section>}
      <div className="form-actions"><button type="button" onClick={onClose}>关闭</button><button type="button" onClick={()=>setShowPreview(value=>!value)}><Eye size={15}/>{showPreview?'收起预览':'预览'}</button><button disabled={Boolean(busy)}>{busy === 'save' ? '保存中…' : sendMode==='bulk'?'保存群发草稿':'保存草稿'}</button><button type="button" className="primary" disabled={Boolean(busy)} onClick={() => void save(true)}><Send size={15}/>{busy === 'prepare' ? '准备中…' : sendMode==='bulk'?`生成 ${bulkRecipients.length||0} 个待发送任务`:'保存并准备发送'}</button></div>
    </form>
    {recipientPickerOpen&&<BulkRecipientPicker token={token} selected={bulkRecipients} onChange={setBulkRecipients} onClose={()=>setRecipientPickerOpen(false)}/>} 
  </Modal>
}
