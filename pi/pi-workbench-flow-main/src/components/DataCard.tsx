import { FileSpreadsheet, ImageIcon } from 'lucide-react'
import type { ReactNode } from 'react'

interface DataCardProps {
  title: string
  count: number
  description: string
  onImportExcel: () => void
  onImportImage?: () => void
  children?: ReactNode
  extraActions?: ReactNode
}

export function DataCard({
  title,
  count,
  description,
  onImportExcel,
  onImportImage,
  children,
  extraActions,
}: DataCardProps) {
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="space-y-3 border-b border-slate-100 px-5 py-4">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-slate-800">{title}</h3>
          <p className="mt-0.5 text-sm leading-relaxed text-slate-500">{description}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {extraActions}
          <button
            type="button"
            onClick={onImportExcel}
            className="card-btn bg-emerald-600 text-white hover:bg-emerald-700"
          >
            <FileSpreadsheet size={16} />
            导入 Excel
          </button>
          {onImportImage && (
            <button
              type="button"
              onClick={onImportImage}
              className="card-btn bg-blue-600 text-white hover:bg-blue-700"
            >
              <ImageIcon size={16} />
              导入图片
            </button>
          )}
        </div>
      </div>
      <div className="px-5 py-4">
        <div className="mb-2 text-3xl font-bold tabular-nums text-slate-700">{count}</div>
        {children}
      </div>
    </div>
  )
}

export function SectionCard({
  title,
  actions,
  children,
  id,
}: {
  title: string
  actions?: ReactNode
  children: ReactNode
  id?: string
}) {
  return (
    <section id={id} className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <h2 className="text-lg font-semibold text-slate-800">{title}</h2>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      <div className="p-5">{children}</div>
    </section>
  )
}

export function Btn({
  children,
  onClick,
  variant = 'primary',
  disabled,
  title,
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost'
  disabled?: boolean
  title?: string
}) {
  const styles = {
    primary: 'bg-indigo-600 text-white hover:bg-indigo-700',
    secondary: 'bg-white text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50',
    danger: 'bg-red-600 text-white hover:bg-red-700',
    ghost: 'text-slate-600 hover:bg-slate-100',
  }
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={title}
      className={`rounded-lg px-4 py-2 text-base font-medium disabled:opacity-50 ${styles[variant]}`}
    >
      {children}
    </button>
  )
}
