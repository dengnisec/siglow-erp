import { useEffect, useMemo, useState } from 'react'
import { Building2, Check, Search, Trash2, Upload, UserRound, Users, X } from 'lucide-react'
import { all, api } from '../api'

export type BulkRecipient = {
  key: string
  email: string
  name: string
  code?: string
  source: 'customer' | 'supplier' | 'manual'
  sourceId?: number
  organization?: string
  department?: string
  jobTitle?: string
  language?: string
  tags?: string[]
  consentStatus?: string
}

type Customer = { id:number;code:string;name:string;email:string;market:string;active:boolean }
type Supplier = { id:number;code:string;name:string;email:string;country:string;active:boolean }
type BusinessContact = {id:number;owner_type:'customer'|'supplier';owner_name:string;owner_code:string;name:string;email:string;department:string;job_title:string;language:string;tags:string[];consent_status:string;active:boolean}
type RecipientTab = 'customer' | 'supplier' | 'manual'

const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function recipientKey(source:string,id:number|string,email:string) {
  return `${source}:${id}:${email.trim().toLowerCase()}`
}

function parseManualRecipients(value:string) {
  const invalid:string[]=[]
  const rows:BulkRecipient[]=[]
  value.split(/[\n;,]+/).map(item=>item.trim()).filter(Boolean).forEach((entry,index)=>{
    const matched=entry.match(/^(.+?)\s*<([^>]+)>$/)
    const email=(matched?.[2]||entry).trim().toLowerCase()
    const name=(matched?.[1]||email.split('@')[0]).trim()
    if(!validEmail.test(email)){invalid.push(entry);return}
    rows.push({key:recipientKey('manual',index,email),email,name,source:'manual'})
  })
  return {rows,invalid}
}

export default function BulkRecipientPicker({token,selected,onChange,onClose}:{
  token:string
  selected:BulkRecipient[]
  onChange:(items:BulkRecipient[])=>void
  onClose:()=>void
}) {
  const [tab,setTab]=useState<RecipientTab>('customer')
  const [customers,setCustomers]=useState<Customer[]>([])
  const [suppliers,setSuppliers]=useState<Supplier[]>([])
  const [contacts,setContacts]=useState<BusinessContact[]>([])
  const [search,setSearch]=useState('')
  const [language,setLanguage]=useState('')
  const [consent,setConsent]=useState('')
  const [manual,setManual]=useState('')
  const [error,setError]=useState('')
  const [contactFormOpen,setContactFormOpen]=useState(false)
  const [savingContact,setSavingContact]=useState(false)
  const [contactForm,setContactForm]=useState({ownerType:'customer',ownerId:'',name:'',email:'',language:'it',consentStatus:'business'})

  useEffect(()=>{
    Promise.all([all<Customer>('/customers/?active=true',token),all<Supplier>('/suppliers/?active=true',token),all<BusinessContact>('/business-contacts/?active=true',token)])
      .then(([customerRows,supplierRows,contactRows])=>{setCustomers(customerRows);setSuppliers(supplierRows);setContacts(contactRows)})
      .catch(err=>setError(err instanceof Error?err.message:'收件人资料加载失败'))
  },[token])

  const available=useMemo<BulkRecipient[]>(()=>{
    const query=search.trim().toLowerCase()
    const contactRows=contacts.filter(item=>item.owner_type===tab).map(item=>({key:recipientKey(item.owner_type,item.id,item.email),email:item.email||'',name:item.name,code:item.owner_code,source:item.owner_type,sourceId:item.id,organization:item.owner_name,department:item.department,jobTitle:item.job_title,language:item.language,tags:item.tags,consentStatus:item.consent_status}))
    const fallback:BulkRecipient[]=tab==='customer'
      ? customers.map(item=>({key:recipientKey('customer',item.id,item.email),email:item.email||'',name:item.name,code:item.code,source:'customer' as const,sourceId:item.id,organization:item.name,consentStatus:'unknown'}))
      : suppliers.map(item=>({key:recipientKey('supplier',item.id,item.email),email:item.email||'',name:item.name,code:item.code,source:'supplier' as const,sourceId:item.id,organization:item.name,consentStatus:'unknown'}))
    const source=contactRows.length?contactRows:fallback
    return source.filter(item=>item.email&&validEmail.test(item.email)&&item.consentStatus!=='opted_out'&&(!language||item.language===language)&&(!consent||item.consentStatus===consent)&&(!query||`${item.code} ${item.name} ${item.organization||''} ${item.email} ${(item.tags||[]).join(' ')}`.toLowerCase().includes(query)))
  },[tab,customers,suppliers,contacts,search,language,consent])
  const missingEmailCount=tab==='customer'?customers.filter(item=>!item.email||!validEmail.test(item.email)).length:suppliers.filter(item=>!item.email||!validEmail.test(item.email)).length
  const selectedEmails=new Set(selected.map(item=>item.email.toLowerCase()))

  function merge(items:BulkRecipient[]) {
    const map=new Map(selected.map(item=>[item.email.toLowerCase(),item]))
    items.forEach(item=>{if(!map.has(item.email.toLowerCase()))map.set(item.email.toLowerCase(),item)})
    onChange([...map.values()].slice(0,100))
  }

  function toggle(item:BulkRecipient) {
    const exists=selectedEmails.has(item.email.toLowerCase())
    onChange(exists?selected.filter(row=>row.email.toLowerCase()!==item.email.toLowerCase()):[...selected,item].slice(0,100))
  }

  function addManual() {
    const parsed=parseManualRecipients(manual)
    if(parsed.invalid.length){setError(`以下地址格式无效：${parsed.invalid.slice(0,3).join('、')}${parsed.invalid.length>3?'…':''}`);return}
    if(!parsed.rows.length){setError('请至少输入一个有效邮箱地址。');return}
    merge(parsed.rows)
    setManual('')
    setError('')
  }

  async function createContact(){
    if(!contactForm.ownerId||!contactForm.name.trim()||!validEmail.test(contactForm.email.trim())){setError('请选择所属公司，并填写联系人姓名和有效邮箱。');return}
    setSavingContact(true);setError('')
    try{await api('/business-contacts/',token,{method:'POST',body:JSON.stringify({customer:contactForm.ownerType==='customer'?Number(contactForm.ownerId):null,supplier:contactForm.ownerType==='supplier'?Number(contactForm.ownerId):null,name:contactForm.name.trim(),email:contactForm.email.trim(),language:contactForm.language,consent_status:contactForm.consentStatus,active:true})});const rows=await all<BusinessContact>('/business-contacts/?active=true',token);setContacts(rows);setContactFormOpen(false);setContactForm({...contactForm,ownerId:'',name:'',email:''})}catch(err){setError((err as Error).message)}finally{setSavingContact(false)}
  }

  return <div className="bulk-recipient-layer" role="dialog" aria-modal="true" aria-label="添加群发收件人">
    <button type="button" className="bulk-recipient-backdrop" aria-label="关闭收件人选择" onClick={onClose}/>
    <aside className="bulk-recipient-drawer">
      <header><div><span className="eyebrow">一对一群发</span><h3>添加收件人</h3><p>每位收件人会生成一封独立邮件，邮箱地址不会相互暴露。</p></div><button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><X size={19}/></button></header>
      <nav className="bulk-recipient-tabs" aria-label="收件人来源">
        <button type="button" className={tab==='customer'?'active':''} onClick={()=>setTab('customer')}><Users size={15}/>客户邮箱</button>
        <button type="button" className={tab==='supplier'?'active':''} onClick={()=>setTab('supplier')}><Building2 size={15}/>供应商邮箱</button>
        <button type="button" className={tab==='manual'?'active':''} onClick={()=>setTab('manual')}><Upload size={15}/>手工录入</button>
        <button type="button" onClick={()=>setContactFormOpen(value=>!value)}>+ 新增联系人</button>
      </nav>
      {contactFormOpen&&<section className="bulk-contact-form"><header><div><b>新增业务联系人</b><small>联系人将归入客户或供应商资料，供后续筛选复用。</small></div><button type="button" onClick={()=>setContactFormOpen(false)}><X size={15}/></button></header><div><label>类型<select value={contactForm.ownerType} onChange={event=>setContactForm({...contactForm,ownerType:event.target.value,ownerId:''})}><option value="customer">客户联系人</option><option value="supplier">供应商联系人</option></select></label><label>所属公司<select value={contactForm.ownerId} onChange={event=>setContactForm({...contactForm,ownerId:event.target.value})}><option value="">请选择</option>{(contactForm.ownerType==='customer'?customers:suppliers).map(item=><option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></label><label>姓名<input value={contactForm.name} onChange={event=>setContactForm({...contactForm,name:event.target.value})}/></label><label>邮箱<input type="email" value={contactForm.email} onChange={event=>setContactForm({...contactForm,email:event.target.value})}/></label><label>语言<select value={contactForm.language} onChange={event=>setContactForm({...contactForm,language:event.target.value})}><option value="it">意大利语</option><option value="en">英语</option><option value="zh">中文</option></select></label><label>许可依据<select value={contactForm.consentStatus} onChange={event=>setContactForm({...contactForm,consentStatus:event.target.value})}><option value="business">已有业务往来</option><option value="opted_in">已明确同意</option><option value="unknown">待确认</option></select></label></div><footer><button type="button" onClick={()=>setContactFormOpen(false)}>取消</button><button type="button" className="primary" disabled={savingContact} onClick={()=>void createContact()}>{savingContact?'保存中…':'保存联系人'}</button></footer></section>}
      {tab!=='manual'?<>
        <div className="bulk-recipient-filters"><div className="bulk-recipient-search"><Search size={16}/><input value={search} onChange={event=>setSearch(event.target.value)} placeholder="搜索联系人、公司、邮箱或标签"/></div><select value={language} onChange={event=>setLanguage(event.target.value)}><option value="">全部语言</option><option value="zh">中文</option><option value="en">英语</option><option value="it">意大利语</option></select><select value={consent} onChange={event=>setConsent(event.target.value)}><option value="">全部许可状态</option><option value="business">业务往来</option><option value="opted_in">已同意</option><option value="unknown">未确认</option></select></div>
        <div className="bulk-recipient-list-head"><span>可选 {available.length} 位</span><button type="button" disabled={!available.length} onClick={()=>merge(available)}>全选当前结果</button></div>
        <div className="bulk-recipient-list">{available.map(item=><button type="button" key={item.key} className={selectedEmails.has(item.email.toLowerCase())?'selected':''} onClick={()=>toggle(item)}><span className="recipient-avatar"><UserRound size={16}/></span><span><b>{item.name}</b><small>{item.organization||item.code}{item.department?` · ${item.department}`:''} · {item.email}</small>{item.tags?.length?<em>{item.tags.slice(0,3).join(' · ')}</em>:null}</span><i>{selectedEmails.has(item.email.toLowerCase())?<Check size={16}/>:null}</i></button>)}{!available.length&&<div className="bulk-recipient-empty">当前筛选没有可用联系人；已退订地址不会出现在列表中。</div>}</div>
        {missingEmailCount>0&&<p className="bulk-recipient-warning">另有 {missingEmailCount} 条资料缺少有效邮箱，未列入可选范围。</p>}
      </>:<section className="bulk-manual-entry"><h4>粘贴邮箱地址</h4><p>支持每行一个地址，也支持“姓名 &lt;email@example.com&gt;”、逗号或分号分隔。</p><textarea rows={10} value={manual} onChange={event=>setManual(event.target.value)} placeholder={'Mario Rossi <mario@example.com>\ninfo@example.org'}/><button type="button" className="primary" onClick={addManual}>校验并加入</button></section>}
      {error&&<div className="notice error">{error}</div>}
      <section className="bulk-selected-panel"><header><h4>已选择 {selected.length} / 100</h4>{selected.length>0&&<button type="button" onClick={()=>onChange([])}>清空</button>}</header><div>{selected.map(item=><span key={item.key}>{item.name}<small>{item.email}</small><button type="button" aria-label={`移除 ${item.email}`} onClick={()=>onChange(selected.filter(row=>row.email.toLowerCase()!==item.email.toLowerCase()))}><Trash2 size={13}/></button></span>)}{!selected.length&&<p>尚未选择收件人。</p>}</div></section>
      <footer><button type="button" onClick={onClose}>取消</button><button type="button" className="primary" disabled={!selected.length} onClick={onClose}>确定（{selected.length}）</button></footer>
    </aside>
  </div>
}
