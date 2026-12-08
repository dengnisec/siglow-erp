import type { PiProcessStepId } from '../components/PiProcessNav'
import type { ExcelImportMode } from './importModes'
import type { DataSourceType } from '../types'

export type WorkbenchRole = 'admin' | 'domestic' | 'overseas'

export const WORKBENCH_ROLE_LABELS: Record<WorkbenchRole, string> = {
  admin: '管理员（全部可编辑）',
  domestic: '国内同事',
  overseas: '海外同事',
}

const DOMESTIC_EDIT_STEPS = new Set<PiProcessStepId>(['pi', 'shipping'])
const OVERSEAS_EDIT_STEPS = new Set<PiProcessStepId>(['demand'])

export function canEditStep(role: WorkbenchRole, step: PiProcessStepId): boolean {
  if (role === 'admin') return true
  if (role === 'domestic') return DOMESTIC_EDIT_STEPS.has(step)
  if (role === 'overseas') return OVERSEAS_EDIT_STEPS.has(step)
  return false
}

export function canEditSystemConfig(role: WorkbenchRole): boolean {
  return role === 'admin'
}

export function excelImportStep(importMode: ExcelImportMode): PiProcessStepId | null {
  switch (importMode) {
    case 'product':
    case 'inventory':
      return 'basic'
    case 'demand':
    case 'demandList':
      return 'demand'
    case 'pi':
    case 'standardPi':
    case 'standardCi':
      return 'pi'
    case 'seaFreight':
      return 'shipping'
    default:
      return null
  }
}

export function imageImportStep(sourceType: DataSourceType): PiProcessStepId {
  return sourceType === 'product' ? 'basic' : 'pi'
}
