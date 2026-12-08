import {FormEvent,useEffect,useMemo,useState} from 'react'
import {Edit3,Languages,Plus,RefreshCw,Search,ShieldCheck,Trash2,Users} from 'lucide-react'
import {all,api} from '../api'
import Modal from '../components/Modal'
import Notice from '../components/Notice'
import { dialog } from '../dialog'

type PriceList={id:number;code:string;name:string;active:boolean}
type CustomerMarket={
 id:number;code:string;name_zh:string;name_it:string;name_en:string
 default_language:string;default_currency:string;default_price_list:number|null;default_price_list_name?:string;discount_1:string;discount_2:string;discount_3:string;no_discount:boolean;sort_order:number
 system:boolean;active:boolean;customer_count:number
}

const blank={code:'',name_zh:'',name_it:'',name_en:'',default_language:'zh',default_currency:'EUR',default_price_list:null,discount_1:'0',discount_2:'0',discount_3:'0',no_discount:false,sort_order:'100',active:true}
const languageLabels:Record<string,string>={zh:'中文',it:'意大利语',en:'英语'}

export default function CustomerMarketPage({token}:{token:string}){
 const [rows,setRows]=useState<CustomerMarket[]>([]),[priceLists,setPriceLists]=useState<PriceList[]>([]),[query,setQuery]=useState(''),[form,setForm]=useState<Record<string,unknown>>(blank)
 const [open,setOpen]=useState(false),[loading,setLoading]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('')
 const filtered=useMemo(()=>{const q=query.trim().toLowerCase();return rows.filter(row=>!q||[row.code,row.name_zh,row.name_it,row.name_en,row.default_currency].join(' ').toLowerCase().includes(q))},[rows,query])
 const totals=useMemo(()=>({active:rows.filter(row=>row.active).length,customers:rows.reduce((sum,row)=>sum+row.customer_count,0)}),[rows])
 async function load(){setLoading(true);setError('');try{setRows(await all<CustomerMarket>('/customer-markets/?ordering=sort_order,code',token))}catch(err){setError((err as Error).message)}finally{setLoading(false)}}
 useEffect(()=>{void load();void all<PriceList>('/price-lists/',token).then(setPriceLists).catch(err=>setError((err as Error).message))},[token])
 function create(){setForm(blank);setOpen(true)}
 function edit(row:CustomerMarket){setForm({...row,sort_order:String(row.sort_order)});setOpen(true)}
 async function save(e:FormEvent){e.preventDefault();setError('');try{const id=Number(form.id||0);const payload={...form,code:String(form.code||'').trim().toLowerCase(),default_currency:String(form.default_currency||'EUR').trim().toUpperCase(),sort_order:Number(form.sort_order||0)};await api<CustomerMarket>('/customer-markets/'+(id?id+'/':''),token,{method:id?'PATCH':'POST',body:JSON.stringify(payload)});setOpen(false);setNotice(id?'客户市场已更新。':'客户市场已创建。');await load()}catch(err){setError((err as Error).message)}}
 async function remove(row:CustomerMarket){if(row.system||row.customer_count>0)return;if(!await dialog.confirm(`确认删除未使用的客户市场“${row.name_zh}”吗？`))return;setError('');try{await api<void>('/customer-markets/'+row.id+'/',token,{method:'DELETE'});setNotice('客户市场已删除。');await load()}catch(err){setError((err as Error).message)}}
 return <section className="customer-market-page">
  <header className="customer-market-hero"><div><span className="eyebrow">客户主数据</span><h2>客户市场</h2><p>集中维护客户分组、默认语言与币种。停用市场不会影响历史客户，但不再用于新客户。</p></div><div className="actions"><button onClick={()=>void load()} disabled={loading}><RefreshCw size={16}/>{loading?'刷新中':'刷新'}</button><button className="primary" onClick={create}><Plus size={16}/>新建市场</button></div></header>
  <Notice text={notice}/><Notice text={error} kind="error"/>
  <div className="market-kpis"><article><Languages/><span><small>市场总数</small><b>{rows.length}</b></span></article><article><ShieldCheck/><span><small>启用市场</small><b>{totals.active}</b></span></article><article><Users/><span><small>已归类客户</small><b>{totals.customers}</b></span></article></div>
  <div className="market-panel"><div className="market-toolbar"><label><Search size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索编码、中文/意大利文/英文名称"/></label><span>共 {filtered.length} 条</span></div>
   <div className="market-table-wrap"><table className="market-table"><thead><tr><th>排序</th><th>市场</th><th>多语言名称</th><th>业务默认值</th><th>客户数</th><th>状态</th><th>操作</th></tr></thead><tbody>{filtered.map(row=><tr key={row.id}><td>{row.sort_order}</td><td><b>{row.name_zh}</b><small>{row.code}</small>{row.system&&<em>系统保护</em>}</td><td><span>IT：{row.name_it||'—'}</span><small>EN：{row.name_en||'—'}</small></td><td><span>{languageLabels[row.default_language]||row.default_language}</span><small>{row.default_currency} · {row.default_price_list_name||'商品默认售价'}</small></td><td><b>{row.customer_count}</b></td><td><i className={row.active?'active':'inactive'}>{row.active?'启用':'停用'}</i></td><td><div className="market-row-actions"><button onClick={()=>edit(row)}><Edit3 size={14}/>编辑</button><button className="danger-button" disabled={row.system||row.customer_count>0} title={row.system?'系统市场不可删除':row.customer_count>0?'已有客户使用，只能停用':'删除'} onClick={()=>void remove(row)}><Trash2 size={14}/>删除</button></div></td></tr>)}{!filtered.length&&<tr><td colSpan={7}><div className="empty compact">没有匹配的客户市场</div></td></tr>}</tbody></table></div>
  </div>
  {open&&<Modal title={form.id?'编辑客户市场':'新建客户市场'} onClose={()=>setOpen(false)}><form className="market-editor-form" onSubmit={save}>
   <section><header><span>01</span><div><h3>市场标识</h3><p>编码用于接口与客户资料关联，创建后不可修改。</p></div></header><div className="market-form-grid"><label><span>市场编码 <em>*</em></span><input required disabled={Boolean(form.id)} pattern="[a-z0-9_-]+" value={String(form.code||'')} placeholder="例如 retail_it" onChange={e=>setForm({...form,code:e.target.value.toLowerCase()})}/></label><label><span>中文名称 <em>*</em></span><input required value={String(form.name_zh||'')} placeholder="例如 意大利零售市场" onChange={e=>setForm({...form,name_zh:e.target.value})}/></label></div></section>
   <section><header><span>02</span><div><h3>多语言与默认值</h3><p>用于界面显示，并为后续单据提供语言和币种默认值。</p></div></header><div className="market-form-grid"><label><span>意大利文名称</span><input value={String(form.name_it||'')} placeholder="Nome italiano" onChange={e=>setForm({...form,name_it:e.target.value})}/></label><label><span>英文名称</span><input value={String(form.name_en||'')} placeholder="English name" onChange={e=>setForm({...form,name_en:e.target.value})}/></label><label><span>默认语言</span><select value={String(form.default_language||'zh')} onChange={e=>setForm({...form,default_language:e.target.value})}><option value="zh">中文</option><option value="it">意大利语</option><option value="en">英语</option></select></label><label><span>默认币种</span><input required maxLength={3} value={String(form.default_currency||'EUR')} onChange={e=>setForm({...form,default_currency:e.target.value.toUpperCase()})}/></label><label><span>默认价目表</span><select value={String(form.default_price_list||'')} onChange={e=>setForm({...form,default_price_list:e.target.value?Number(e.target.value):null})}><option value="">商品默认售价</option>{priceLists.filter(x=>x.active).map(x=><option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}</select></label><label><span>折扣 1 %</span><input type="number" min="0" max="100" step="0.01" value={String(form.discount_1||0)} onChange={e=>setForm({...form,discount_1:e.target.value})}/></label><label><span>折扣 2 %</span><input type="number" min="0" max="100" step="0.01" value={String(form.discount_2||0)} onChange={e=>setForm({...form,discount_2:e.target.value})}/></label><label><span>折扣 3 %</span><input type="number" min="0" max="100" step="0.01" value={String(form.discount_3||0)} onChange={e=>setForm({...form,discount_3:e.target.value})}/></label><label><span>显示顺序</span><input type="number" min="0" value={String(form.sort_order||0)} onChange={e=>setForm({...form,sort_order:e.target.value})}/></label><label className="check"><input type="checkbox" checked={Boolean(form.no_discount)} onChange={e=>setForm({...form,no_discount:e.target.checked})}/>禁止促销折扣</label></div></section>
   <label className="market-active-card"><span><b>启用此市场</b><small>{form.system?'系统保护市场必须保持启用。':'停用后保留已有客户归类，但新建/编辑客户时不再提供此选项。'}</small></span><input type="checkbox" disabled={Boolean(form.system)} checked={Boolean(form.active)} onChange={e=>setForm({...form,active:e.target.checked})}/><i aria-hidden="true"/></label>
   <footer><span><em>*</em> 为必填字段</span><div><button type="button" onClick={()=>setOpen(false)}>取消</button><button className="primary">保存市场</button></div></footer>
  </form></Modal>}
 </section>
}
