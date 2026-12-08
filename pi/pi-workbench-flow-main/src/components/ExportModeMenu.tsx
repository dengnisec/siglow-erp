import { ChevronDown, Download } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ListExportMode } from '../lib/listExport'

interface ExportModeMenuProps {
  disabled?: boolean
  onExport: (mode: ListExportMode) => void | Promise<void>
  className?: string
}

export function ExportModeMenu({ disabled, onExport, className }: ExportModeMenuProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open])

  const pick = (mode: ListExportMode) => {
    setOpen(false)
    void onExport(mode)
  }

  return (
    <div ref={rootRef} className={`relative ${className ?? ''}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className="card-btn border border-sky-300 bg-sky-50 text-sky-800 hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Download size={16} />
        导出 Excel
        <ChevronDown size={14} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 min-w-[10rem] overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          <button
            type="button"
            onClick={() => pick('list')}
            className="block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-sky-50"
          >
            导出列表
            <span className="mt-0.5 block text-xs text-slate-400">按 PI / 柜号汇总</span>
          </button>
          <button
            type="button"
            onClick={() => pick('detail')}
            className="block w-full px-4 py-2 text-left text-sm text-slate-700 hover:bg-sky-50"
          >
            导出明细
            <span className="mt-0.5 block text-xs text-slate-400">全部行级数据</span>
          </button>
        </div>
      )}
    </div>
  )
}
