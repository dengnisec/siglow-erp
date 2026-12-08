import clsx from 'clsx'
import type { ReactNode } from 'react'

interface ScrollableTableProps {
  children: ReactNode
  className?: string
  maxHeightClass?: string
}

export function ScrollableTable({
  children,
  className,
  maxHeightClass = 'max-h-[min(70vh,720px)]',
}: ScrollableTableProps) {
  return (
    <div className={clsx('overflow-auto rounded-lg border border-slate-200', maxHeightClass, className)}>
      {children}
    </div>
  )
}
