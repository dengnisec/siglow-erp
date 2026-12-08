import { useState, type ReactNode } from 'react'
import { useWorkbenchRole } from '../context/WorkbenchRoleContext'
import { Btn } from './DataCard'
import { Modal } from './Modal'

interface PasswordClearButtonProps {
  label?: string
  modalTitle: string
  description: ReactNode
  successMessage: string
  onConfirm: () => Promise<void>
  disabled?: boolean
  variant?: 'danger' | 'secondary' | 'ghost'
  compact?: boolean
}

export function PasswordClearButton({
  label = '一键清空',
  modalTitle,
  description,
  successMessage,
  onConfirm,
  disabled,
  variant = 'danger',
  compact,
}: PasswordClearButtonProps) {
  const { isSuperAdmin } = useWorkbenchRole()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [clearing, setClearing] = useState(false)

  const handleClose = () => {
    if (clearing) return
    setOpen(false)
    setError('')
  }

  const handleConfirm = async () => {
    if (!isSuperAdmin) {
      setError('仅终极管理员可以清空数据')
      return
    }
    setClearing(true)
    setError('')
    try {
      await onConfirm()
      setOpen(false)
      window.alert(successMessage)
    } catch (err) {
      setError(err instanceof Error ? err.message : '清空失败，请稍后重试')
    } finally {
      setClearing(false)
    }
  }

  const buttonClass = compact
    ? 'inline-flex shrink-0 items-center rounded-lg bg-red-600 px-2 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50'
    : undefined

  return (
    <>
      {compact ? (
        <button type="button" disabled={disabled} onClick={() => setOpen(true)} className={buttonClass}>
          {label}
        </button>
      ) : (
        <Btn variant={variant} onClick={() => setOpen(true)} disabled={disabled}>
          {label}
        </Btn>
      )}

      <Modal open={open} onClose={handleClose} title={modalTitle}>
        <div className="space-y-4">
          <div className="text-sm text-slate-600">{description}</div>
          <p className="text-sm text-slate-600">确认后由服务器校验管理员身份。此操作会删除云端数据。</p>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end gap-2">
            <Btn variant="secondary" onClick={handleClose} disabled={clearing}>
              取消
            </Btn>
            <Btn variant="danger" onClick={() => void handleConfirm()} disabled={clearing}>
              {clearing ? '清空中...' : '确认清空'}
            </Btn>
          </div>
        </div>
      </Modal>
    </>
  )
}
