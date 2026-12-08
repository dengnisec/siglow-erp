import { ClipboardList, Package, Ship, TableProperties, Warehouse } from 'lucide-react'
import type { ReactNode } from 'react'

export type PiProcessStepId = 'basic' | 'demand' | 'pi' | 'shipping' | 'tracking'

export interface PiProcessStep {
  id: PiProcessStepId
  label: string
  hint: string
  icon: ReactNode
}

export const PI_PROCESS_STEPS: PiProcessStep[] = [
  { id: 'basic', label: '基础数据', hint: '产品主数据', icon: <Package size={16} /> },
  { id: 'demand', label: '下单需求', hint: '需求清单', icon: <ClipboardList size={16} /> },
  { id: 'pi', label: 'PI 管理', hint: 'PI 列表 / 明细', icon: <TableProperties size={16} /> },
  { id: 'shipping', label: '海运出运', hint: 'INV&PL / 柜号', icon: <Ship size={16} /> },
  { id: 'tracking', label: '状态跟踪', hint: '汇总与导出', icon: <Warehouse size={16} /> },
]

interface PiProcessNavProps {
  activeStep: PiProcessStepId
  onStepChange: (step: PiProcessStepId) => void
  stats?: Partial<Record<PiProcessStepId, string>>
}

export function PiProcessNav({ activeStep, onStepChange, stats }: PiProcessNavProps) {
  return (
    <nav className="rounded-xl border border-slate-200 bg-white p-2 shadow-sm" aria-label="PI 流程">
      <div className="mb-2 px-2 pt-1 text-xs font-medium uppercase tracking-wide text-slate-400">
        PI 业务流程
      </div>
      <ol className="grid gap-1 md:grid-cols-5">
        {PI_PROCESS_STEPS.map((step, index) => {
          const active = step.id === activeStep
          return (
            <li key={step.id}>
              <button
                type="button"
                onClick={() => onStepChange(step.id)}
                className={`flex w-full flex-col items-start rounded-lg px-3 py-2.5 text-left transition ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className="flex w-full items-center gap-2 text-sm font-semibold">
                  <span
                    className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                      active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {index + 1}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    {step.icon}
                    {step.label}
                  </span>
                </span>
                <span className={`mt-1 pl-7 text-xs ${active ? 'text-indigo-100' : 'text-slate-500'}`}>
                  {stats?.[step.id] ?? step.hint}
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
