import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
import type { Product } from '../types'
import AuthenticatedProductImage from './AuthenticatedProductImage'

export default function SearchableProductSelect({
  products,
  value,
  token,
  onChange,
  placeholder = '选择商品',
  disabled = false,
}: {
  products: Product[]
  value: number | string | null
  token: string
  onChange: (value: number) => void
  placeholder?: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const numericValue = Number(value || 0)
  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])
  const selected = products.find((item) => item.id === numericValue)
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase()
    return products.filter((item) => !term || `${item.source_reference || ''} ${item.sku} ${item.ean || ''} ${item.name_zh} ${item.name_it || ''} ${item.name_en || ''}`.toLowerCase().includes(term)).slice(0, 80)
  }, [products, query])
  return <div className="smart-select product-smart-select" ref={root}>
    <button type="button" disabled={disabled} className="smart-select-trigger" onClick={() => setOpen((current) => !current)}>
      <span>{selected ? <><b>{selected.source_reference || selected.sku} · {selected.name_zh}</b><small>SKU {selected.sku} · EAN {selected.ean || '—'}</small></> : placeholder}</span>
      <ChevronDown size={16}/>
    </button>
    {open && <div className="smart-select-panel">
      <label><Search size={15}/><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索货号、SKU、EAN 或商品名称"/></label>
      <div className="smart-select-options product-smart-options">
        {visible.map((item) => <button type="button" key={item.id} className={item.id === numericValue ? 'selected' : ''} onClick={() => { onChange(item.id); setOpen(false); setQuery('') }}>
          <AuthenticatedProductImage url={item.image_url} token={token} alt={item.sku}/>
          <span><b>{item.source_reference || item.sku} · {item.name_zh}</b><small>SKU {item.sku} · EAN {item.ean || '—'} · 库存 {Number(item.stock_quantity || 0).toLocaleString('zh-CN')}</small></span>
          {item.id === numericValue && <Check size={15}/>} 
        </button>)}
        {!visible.length && <p>没有匹配商品</p>}
      </div>
    </div>}
  </div>
}
