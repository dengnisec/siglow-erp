import type { StatusScope } from '../types'

interface StatusScopeToggleProps {
  scope: StatusScope
  currentPiNo?: string
  piCount: number
  onChange: (scope: StatusScope) => void
}

export function StatusScopeToggle({ scope, currentPiNo, piCount, onChange }: StatusScopeToggleProps) {
  if (piCount <= 1) return null

  return (
    <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1 text-base shadow-sm">
      <button
        type="button"
        onClick={() => onChange('current')}
        className={`rounded-md px-4 py-2 transition ${
          scope === 'current' ? 'bg-indigo-100 font-medium text-indigo-800' : 'text-slate-600 hover:bg-slate-50'
        }`}
      >
        当前 PI{currentPiNo ? `（${currentPiNo}）` : ''}
      </button>
      <button
        type="button"
        onClick={() => onChange('all')}
        className={`rounded-md px-4 py-2 transition ${
          scope === 'all' ? 'bg-indigo-100 font-medium text-indigo-800' : 'text-slate-600 hover:bg-slate-50'
        }`}
      >
        全部 PI 合并（{piCount} 个）
      </button>
    </div>
  )
}
