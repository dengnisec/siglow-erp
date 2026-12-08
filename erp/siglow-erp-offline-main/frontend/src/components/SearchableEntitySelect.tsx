import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Search, X } from 'lucide-react'

export type SearchableOption = {
  value: string | number
  label: string
  description?: string
  keywords?: string
  disabled?: boolean
}

type Props = {
  options: SearchableOption[]
  value: string | number | null | undefined
  onChange: (value: string) => void
  placeholder?: string
  searchPlaceholder?: string
  emptyText?: string
  disabled?: boolean
  required?: boolean
  clearable?: boolean
  maxVisible?: number
}

function useFloatingPanel(open: boolean, trigger: RefObject<HTMLButtonElement | null>, panel: RefObject<HTMLDivElement | null>) {
  const [style, setStyle] = useState<CSSProperties>({})
  useEffect(() => {
    if (!open) return
    const position = () => {
      const anchor = trigger.current
      if (!anchor) return
      const rect = anchor.getBoundingClientRect()
      const gap = 6
      const viewportGap = 12
      const width = Math.min(460, Math.max(320, rect.width), window.innerWidth - viewportGap * 2)
      const left = Math.min(Math.max(viewportGap, rect.left), window.innerWidth - width - viewportGap)
      const panelHeight = panel.current?.offsetHeight || 360
      const roomBelow = window.innerHeight - rect.bottom - viewportGap
      const openAbove = roomBelow < Math.min(300, panelHeight) && rect.top > roomBelow
      const top = openAbove ? Math.max(viewportGap, rect.top - panelHeight - gap) : rect.bottom + gap
      setStyle({ position: 'fixed', left, right: 'auto', top, width, minWidth: width, maxHeight: `calc(100vh - ${viewportGap * 2}px)` })
    }
    position()
    const frame = window.requestAnimationFrame(position)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [open, trigger, panel])
  return style
}

export default function SearchableEntitySelect({
  options,
  value,
  onChange,
  placeholder = '请选择',
  searchPlaceholder = '输入编号或名称搜索',
  emptyText = '没有匹配结果',
  disabled = false,
  required = false,
  clearable = true,
  maxVisible = 100,
}: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const listboxId = useId()
  const panelStyle = useFloatingPanel(open, trigger, panel)
  const normalizedValue = value === null || value === undefined ? '' : String(value)
  const selected = options.find((option) => String(option.value) === normalizedValue)
  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    return options
      .filter((option) => !term || `${option.label} ${option.description || ''} ${option.keywords || ''}`.toLocaleLowerCase().includes(term))
      .slice(0, maxVisible)
  }, [options, query, maxVisible])

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  useEffect(() => {
    if (!open) return
    setActiveIndex(Math.max(0, visible.findIndex((option) => String(option.value) === normalizedValue)))
    window.setTimeout(() => input.current?.focus(), 0)
  }, [open, normalizedValue])

  const choose = (option: SearchableOption) => {
    if (option.disabled) return
    onChange(String(option.value))
    setOpen(false)
    setQuery('')
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((current) => Math.min(visible.length - 1, current + 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((current) => Math.max(0, current - 1))
    } else if (event.key === 'Enter' && visible[activeIndex]) {
      event.preventDefault()
      choose(visible[activeIndex])
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
    }
  }

  return <div className="smart-select entity-smart-select" ref={root}>
    <button
      type="button"
      ref={trigger}
      className="smart-select-trigger"
      disabled={disabled}
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls={listboxId}
      aria-required={required}
      onClick={() => setOpen((current) => !current)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          setOpen(true)
        }
      }}
    >
      <span>{selected ? <><b>{selected.label}</b>{selected.description && <small>{selected.description}</small>}</> : placeholder}</span>
      <ChevronDown size={16}/>
    </button>
    {open && createPortal(<div className="smart-select-panel smart-select-panel-portal" ref={panel} style={panelStyle}>
      <label><Search size={15}/><input ref={input} value={query} onChange={(event) => { setQuery(event.target.value); setActiveIndex(0) }} onKeyDown={handleKeyDown} placeholder={searchPlaceholder} role="combobox" aria-expanded="true" aria-controls={listboxId} aria-autocomplete="list"/></label>
      <div className="smart-select-options" id={listboxId} role="listbox">
        {clearable && !required && <button type="button" className={!normalizedValue ? 'selected' : ''} role="option" aria-selected={!normalizedValue} onClick={() => { onChange(''); setOpen(false); setQuery('') }}><span><b>{placeholder}</b><small>不关联或清除当前选择</small></span>{!normalizedValue && <Check size={15}/>}</button>}
        {visible.map((option, index) => <button type="button" key={String(option.value)} disabled={option.disabled} className={`${String(option.value) === normalizedValue ? 'selected' : ''}${index === activeIndex ? ' keyboard-active' : ''}`} role="option" aria-selected={String(option.value) === normalizedValue} onMouseEnter={() => setActiveIndex(index)} onClick={() => choose(option)}><span><b>{option.label}</b>{option.description && <small>{option.description}</small>}</span>{String(option.value) === normalizedValue && <Check size={15}/>}</button>)}
        {!visible.length && <p>{emptyText}</p>}
      </div>
      <footer className="smart-select-footer"><span>{visible.length} / {options.length} 条</span><button type="button" onClick={() => setOpen(false)}><X size={14}/>关闭</button></footer>
    </div>, document.body)}
  </div>
}

export function SearchableEntityMultiSelect({
  options,
  values,
  onChange,
  placeholder = '请选择一项或多项',
  searchPlaceholder = '输入编号或名称搜索',
  disabled = false,
  maxVisible = 100,
}: {
  options: SearchableOption[]
  values: Array<string | number>
  onChange: (values: string[]) => void
  placeholder?: string
  searchPlaceholder?: string
  disabled?: boolean
  maxVisible?: number
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const listboxId = useId()
  const panelStyle = useFloatingPanel(open, trigger, panel)
  const selectedValues = values.map(String)
  const selected = options.filter((option) => selectedValues.includes(String(option.value)))
  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    return options.filter((option) => !term || `${option.label} ${option.description || ''} ${option.keywords || ''}`.toLocaleLowerCase().includes(term)).slice(0, maxVisible)
  }, [options, query, maxVisible])
  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node) && !panel.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])
  const toggle = (option: SearchableOption) => {
    const key = String(option.value)
    onChange(selectedValues.includes(key) ? selectedValues.filter((value) => value !== key) : [...selectedValues, key])
  }
  return <div className="smart-select entity-smart-select" ref={root}>
    <button type="button" ref={trigger} className="smart-select-trigger" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-controls={listboxId} onClick={() => setOpen((current) => !current)}>
      <span>{selected.length ? <><b>已选择 {selected.length} 项</b><small>{selected.slice(0, 3).map((option) => option.label).join('；')}{selected.length > 3 ? '…' : ''}</small></> : placeholder}</span><ChevronDown size={16}/>
    </button>
    {open && createPortal(<div className="smart-select-panel smart-select-panel-portal" ref={panel} style={panelStyle}>
      <label><Search size={15}/><input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') setOpen(false) }} placeholder={searchPlaceholder}/></label>
      <div className="smart-select-options" id={listboxId} role="listbox" aria-multiselectable="true">
        {visible.map((option) => { const checked = selectedValues.includes(String(option.value)); return <button type="button" key={String(option.value)} disabled={option.disabled} className={checked ? 'selected' : ''} role="option" aria-selected={checked} onClick={() => toggle(option)}><span><b>{option.label}</b>{option.description && <small>{option.description}</small>}</span>{checked && <Check size={15}/>}</button> })}
        {!visible.length && <p>没有匹配结果</p>}
      </div>
      <footer className="smart-select-footer"><span>已选 {selected.length} · 显示 {visible.length}/{options.length}</span><span><button type="button" onClick={() => onChange([])}>清空</button><button type="button" onClick={() => setOpen(false)}><Check size={14}/>完成</button></span></footer>
    </div>, document.body)}
  </div>
}
