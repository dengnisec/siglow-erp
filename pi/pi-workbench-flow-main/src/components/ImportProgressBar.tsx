import type { ImageImportProgress } from '../lib/imageImport'
import { PHASE_LABELS } from '../lib/imageImport'

interface ImportProgressBarProps {
  progress: ImageImportProgress
}

export function ImportProgressBar({ progress }: ImportProgressBarProps) {
  const { phase, currentIndex, total, fileName, percent } = progress

  return (
    <div className="rounded-xl border border-blue-200 bg-blue-50/80 p-4">
      <div className="mb-2 flex items-center justify-between text-sm">
        <span className="font-medium text-blue-900">{PHASE_LABELS[phase]}</span>
        <span className="tabular-nums text-blue-700">{percent}%</span>
      </div>

      <div className="h-2.5 overflow-hidden rounded-full bg-blue-100">
        <div
          className="h-full rounded-full bg-gradient-to-r from-blue-500 to-indigo-500 transition-all duration-300 ease-out"
          style={{ width: `${percent}%` }}
        />
      </div>

      <div className="mt-2 flex items-center justify-between text-xs text-blue-700/80">
        <span className="truncate pr-4" title={fileName}>
          {fileName ? `正在处理: ${fileName}` : '准备中...'}
        </span>
        <span className="shrink-0 tabular-nums">
          {total > 0 ? `${Math.min(currentIndex, total)} / ${total}` : ''}
        </span>
      </div>

      {total > 1 && (
        <div className="mt-3 flex gap-1">
          {Array.from({ length: total }, (_, i) => {
            const done = i < currentIndex - 1 || phase === 'complete'
            const active = i === currentIndex - 1 && phase !== 'complete'
            return (
              <div
                key={i}
                className={`h-1 flex-1 rounded-full transition-colors ${
                  done ? 'bg-blue-500' : active ? 'bg-indigo-400 animate-pulse' : 'bg-blue-200'
                }`}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}
