import type { PILine } from '../types'
import { piLineAmount, roundMoney, roundUnitPrice } from './amountTotals'

export interface ValidationIssue {
  field: string
  message: string
  severity: 'error' | 'warning'
}

export function validatePILine(line: Partial<PILine>): ValidationIssue[] {
  const issues: ValidationIssue[] = []

  if (line.quantity == null || line.quantity === 0) {
    issues.push({ field: 'quantity', message: '数量不能为空', severity: 'error' })
  }
  if (line.unitPrice == null || line.unitPrice === 0) {
    issues.push({ field: 'unitPrice', message: '单价不能为空', severity: 'error' })
  }
  if (!line.currency?.trim()) {
    issues.push({ field: 'currency', message: '币种不能为空', severity: 'error' })
  }
  if (!line.deliveryDate?.trim()) {
    issues.push({ field: 'deliveryDate', message: '交期为空', severity: 'warning' })
  }
  if (!line.sku?.trim() && !line.productCode?.trim()) {
    issues.push({ field: 'sku', message: 'SKU 和产品编号均为空，需人工匹配', severity: 'warning' })
  }

  const qty = Number(line.quantity) || 0
  const price = roundUnitPrice(Number(line.unitPrice) || 0)
  const total = roundMoney(Number(line.totalAmount) || 0)
  const expected = piLineAmount({ quantity: qty, unitPrice: price })
  if (qty && price && total && Math.abs(expected - total) > 0.01) {
    issues.push({
      field: 'totalAmount',
      message: `总金额(${total})与数量×单价(${expected})不一致`,
      severity: 'warning',
    })
  }

  return issues
}

export function getRecognitionStatus(issues: ValidationIssue[]): PILine['recognitionStatus'] {
  if (issues.some((i) => i.severity === 'error')) return 'error'
  if (issues.some((i) => i.severity === 'warning')) return 'warning'
  return 'ok'
}
