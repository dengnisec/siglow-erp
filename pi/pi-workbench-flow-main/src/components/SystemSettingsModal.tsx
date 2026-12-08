import type { ReactNode } from 'react'
import { Modal } from './Modal'
import { SystemCurrencyPanel } from './SystemCurrencyPanel'
import { AppUpdatePanel } from './AppUpdatePanel'
import { DatabaseBackupPanel } from './DatabaseBackupPanel'
import { ClearDataPanel } from './ClearDataPanel'
import { SkuAliasPanel } from './SkuAliasPanel'
import { WorkbenchAccountPanel } from './WorkbenchAccountPanel'
import { useWorkbenchRole } from '../context/WorkbenchRoleContext'

interface SystemSettingsModalProps {
  open: boolean
  onClose: () => void
}

function SettingsSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-slate-200 pb-6 last:border-b-0 last:pb-0">
      <h3 className="mb-4 text-base font-semibold text-slate-800">{title}</h3>
      {children}
    </section>
  )
}

export function SystemSettingsModal({ open, onClose }: SystemSettingsModalProps) {
  const { isSuperAdmin } = useWorkbenchRole()

  return (
    <Modal open={open} onClose={onClose} title="系统设置" wide extraWide>
      <div className="max-h-[78vh] space-y-6 overflow-y-auto pr-1">
        <SettingsSection title="工作台账号与权限">
          <WorkbenchAccountPanel />
        </SettingsSection>

        <SettingsSection title="货币与汇率">
          <SystemCurrencyPanel embedded readOnly={!isSuperAdmin} />
        </SettingsSection>

        <SettingsSection title="新老货号对照">
          <SkuAliasPanel readOnly={!isSuperAdmin} />
        </SettingsSection>

        <SettingsSection title="软件更新">
          <AppUpdatePanel />
        </SettingsSection>

        <SettingsSection title="数据备份">
          <DatabaseBackupPanel />
        </SettingsSection>

        {isSuperAdmin ? (
          <SettingsSection title="清空数据">
            <ClearDataPanel />
          </SettingsSection>
        ) : null}
      </div>
    </Modal>
  )
}
