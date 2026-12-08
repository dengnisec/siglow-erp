import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
import { Customer } from '../types'

export default function SearchableCustomerSelect({customers,value,onChange,placeholder='选择客户'}:{customers:Customer[];value:number;onChange:(value:number)=>void;placeholder?:string}){
 const [open,setOpen]=useState(false),[query,setQuery]=useState('');const root=useRef<HTMLDivElement>(null)
 useEffect(()=>{const close=(event:MouseEvent)=>{if(root.current&&!root.current.contains(event.target as Node))setOpen(false)};document.addEventListener('mousedown',close);return()=>document.removeEventListener('mousedown',close)},[])
 const selected=customers.find(item=>item.id===value)
 const visible=useMemo(()=>{const term=query.trim().toLowerCase();return customers.filter(item=>!term||`${item.code} ${item.name} ${item.vat_number} ${item.email}`.toLowerCase().includes(term)).slice(0,100)},[customers,query])
 return <div className="smart-select" ref={root}><button type="button" className="smart-select-trigger" onClick={()=>setOpen(value=>!value)}><span>{selected?<><b>{selected.code} · {selected.name}</b><small>{selected.vat_number||selected.email||'无 VAT/邮箱'}</small></>:placeholder}</span><ChevronDown size={16}/></button>{open&&<div className="smart-select-panel"><label><Search size={15}/><input autoFocus value={query} onChange={e=>setQuery(e.target.value)} placeholder="按客户代码、名称、VAT 或邮箱搜索"/></label><div className="smart-select-options">{visible.map(item=><button type="button" key={item.id} className={item.id===value?'selected':''} onClick={()=>{onChange(item.id);setOpen(false);setQuery('')}}><span><b>{item.code} · {item.name}</b><small>{item.vat_number||'无 VAT'} · {item.email||'无邮箱'}</small></span>{item.id===value&&<Check size={15}/>}</button>)}{!visible.length&&<p>没有匹配客户</p>}</div></div>}</div>
}
