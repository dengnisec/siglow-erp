import clsx from 'clsx'
import type { FinalStatus } from '../types'
import { finalStatusColor, FINAL_STATUS_LABELS } from '../lib/labels'

export function StatusBadge({ status }: { status: FinalStatus }) {
  return (
    <span className={clsx('inline-flex rounded border px-2 py-0.5 text-xs font-medium', finalStatusColor(status))}>
      {FINAL_STATUS_LABELS[status]}
    </span>
  )
}

export function TagList({
  tags,
  onTagClick,
}: {
  tags: string[]
  onTagClick?: (tag: string) => void
}) {
  if (!tags.length) return <span className="text-slate-400">—</span>
  return (
    <div className="flex flex-wrap gap-1">
      {tags.map((tag) =>
        onTagClick ? (
          <button
            key={tag}
            type="button"
            onClick={() => onTagClick(tag)}
            className="rounded bg-red-50 px-1.5 py-0.5 text-xs text-red-700 ring-1 ring-red-200 transition hover:bg-red-100"
          >
            {tag}
          </button>
        ) : (
          <span key={tag} className="rounded bg-red-50 px-1.5 py-0.5 text-xs text-red-700 ring-1 ring-red-200">
            {tag}
          </span>
        ),
      )}
    </div>
  )
}
