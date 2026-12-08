import { useMemo, useState } from 'react'
import { AlertTriangle, Trash2 } from 'lucide-react'
import { useWorkbench } from '../store/WorkbenchContext'
import { Btn } from './DataCard'
import { Modal } from './Modal'

type ClearTargetId =
  | 'all'
  | 'products'
  | 'demands'
  | 'all_pis'
  | 'current_pi'
  | 'current_pi_lines'
  | 'sea_shipments'

interface ClearTarget {
  id: ClearTargetId
  label: string
  description: string
  countLabel?: string
  disabled?: boolean
  danger?: 'high' | 'medium'
  successMessage: string
  onConfirm: () => Promise<void>
}

export function ClearDataPanel() {
  const {
    products,
    demands,
    piHeaders,
    piHeader,
    piLines,
    seaShipments,
    clearAllData,
    clearProducts,
    clearDemands,
    clearAllPIs,
    clearPI,
    clearCurrentPILines,
    clearAllSeaShipments,
  } = useWorkbench()

  const [open, setOpen] = useState(false)
  const [selectedId, setSelectedId] = useState<ClearTargetId | null>(null)
  const [error, setError] = useState('')
  const [clearing, setClearing] = useState(false)

  const targets: ClearTarget[] = useMemo(
    () => [
      {
        id: 'all',
        label: '全部清空',
        description: '删除产品、需求、PI、海运及匹配关系，并重置为空白 PI。',
        danger: 'high',
        successMessage: '已清空全部数据',
        onConfirm: clearAllData,
      },
      {
        id: 'products',
        label: '产品明细',
        description: '删除全部产品主数据（含图片与单价），不影响 PI 明细行。',
        countLabel: `${products.length} 条`,
        disabled: products.length === 0,
        successMessage: '已清空产品明细',
        onConfirm: clearProducts,
      },
      {
        id: 'demands',
        label: '下单需求',
        description: '删除全部下单需求，并清除已绑定的 PI 匹配关系。',
        countLabel: `${demands.length} 行`,
        disabled: demands.length === 0,
        successMessage: '已清空下单需求',
        onConfirm: clearDemands,
      },
      {
        id: 'all_pis',
        label: '全部 PI',
        description: '删除全部 PI 及明细行，并创建一个空白 PI。',
        countLabel: `${piHeaders.length} 个 PI`,
        disabled: piHeaders.length === 0,
        danger: 'high',
        successMessage: '已清空全部 PI',
        onConfirm: clearAllPIs,
      },
      {
        id: 'current_pi',
        label: '删除当前 PI',
        description: piHeader
          ? `删除 PI「${piHeader.piNo || piHeader.fileName || '未命名'}」及其全部明细；若有其他 PI 将自动切换。`
          : '无当前 PI',
        countLabel: piHeader ? `${piLines.length} 行` : undefined,
        disabled: !piHeader,
        danger: 'medium',
        successMessage: '已删除当前 PI',
        onConfirm: clearPI,
      },
      {
        id: 'current_pi_lines',
        label: '当前 PI 明细',
        description: '仅删除当前 PI 的全部明细行，PI 基本信息保留，可重新导入。',
        countLabel: `${piLines.length} 行`,
        disabled: !piHeader || piLines.length === 0,
        successMessage: '已清空当前 PI 明细',
        onConfirm: clearCurrentPILines,
      },
      {
        id: 'sea_shipments',
        label: '海运出货',
        description: '删除全部海运出货记录，并同步清除 PI 上的柜号、发货时间与在途/到仓状态。',
        countLabel: `${seaShipments.length} 柜`,
        disabled: seaShipments.length === 0,
        successMessage: '已清空海运出货记录，并清除 PI 海运匹配',
        onConfirm: clearAllSeaShipments,
      },
    ],
    [
      products.length,
      demands.length,
      piHeaders.length,
      piHeader,
      piLines.length,
      seaShipments.length,
      clearAllData,
      clearProducts,
      clearDemands,
      clearAllPIs,
      clearPI,
      clearCurrentPILines,
      clearAllSeaShipments,
    ],
  )

  const selected = targets.find((t) => t.id === selectedId) ?? null

  const resetModal = () => {
    setSelectedId(null)
    setError('')
  }

  const handleClose = () => {
    if (clearing) return
    setOpen(false)
    resetModal()
  }

  const handleConfirm = async () => {
    if (!selected) return
    setClearing(true)
    setError('')
    try {
      await selected.onConfirm()
      window.alert(selected.successMessage)
      handleClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '清空失败，请稍后重试')
    } finally {
      setClearing(false)
    }
  }

  return (
    <>
      <p className="mb-3 text-sm text-slate-600">
        所有删除操作集中在此，仅管理员可用。确认后由服务器校验管理员身份再执行，不再使用本地清空密码。
      </p>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700"
      >
        <Trash2 size={16} />
        选择清空范围
      </button>

      <Modal open={open} onClose={handleClose} title="选择清空范围" wide>
        <div className="space-y-4">
          <p className="text-sm text-slate-600">请选择要清空的数据类型。此操作会立即删除云端数据，其他同事也会看到结果。</p>

          <div className="grid gap-2 sm:grid-cols-2">
            {targets.map((target) => {
              const active = selectedId === target.id
              return (
                <button
                  key={target.id}
                  type="button"
                  disabled={target.disabled || clearing}
                  onClick={() => {
                    setSelectedId(target.id)
                    setError('')
                  }}
                  className={`rounded-lg border p-3 text-left transition disabled:cursor-not-allowed disabled:opacity-45 ${
                    active
                      ? 'border-red-400 bg-red-50 ring-2 ring-red-200'
                      : target.danger === 'high'
                        ? 'border-red-200 bg-red-50/40 hover:border-red-300'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-medium text-slate-800">{target.label}</span>
                    {target.countLabel && (
                      <span className="shrink-0 text-xs text-slate-500">{target.countLabel}</span>
                    )}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">{target.description}</p>
                  {target.danger === 'high' && (
                    <span className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-red-700">
                      <AlertTriangle size={12} />
                      高风险操作
                    </span>
                  )}
                </button>
              )
            })}
          </div>

          {selected && (
            <div className="rounded-lg border border-red-200 bg-red-50/60 p-3 text-sm text-red-900">
              即将清空：<strong>{selected.label}</strong>
            </div>
          )}

          {error && <p className="text-sm text-red-600">{error}</p>}

          <div className="flex justify-end gap-2">
            <Btn variant="secondary" onClick={handleClose} disabled={clearing}>
              取消
            </Btn>
            <Btn
              variant="danger"
              onClick={() => void handleConfirm()}
              disabled={clearing || !selected}
            >
              {clearing ? '清空中...' : '确认清空'}
            </Btn>
          </div>
        </div>
      </Modal>
    </>
  )
}
