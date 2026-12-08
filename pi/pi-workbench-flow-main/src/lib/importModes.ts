import type { DataSourceType } from '../types'
import { getTargetFields } from './importConverters'

/** 全部 Excel 导入模式（含专用模板） */
export type ExcelImportMode = DataSourceType | 'demandList' | 'standardPi' | 'standardCi' | 'seaFreight'

export const DOCUMENT_FIELD_LABELS: Record<string, string> = {
  demandNo: '需求单号',
  piNo: 'PI 编号',
  supplierName: '供应商',
  piDate: 'PI 日期',
  remark: '备注',
  invoiceNo: '发票号',
  containerNo: '柜号',
  shipmentDate: '发货日期',
}

export function getDocumentFields(mode: ExcelImportMode): readonly string[] {
  switch (mode) {
    case 'demandList':
      return ['demandNo']
    case 'standardPi':
      return ['piNo', 'supplierName', 'piDate']
    case 'standardCi':
      return ['piNo', 'supplierName', 'piDate', 'remark']
    case 'seaFreight':
      return ['invoiceNo', 'containerNo', 'shipmentDate']
    default:
      return []
  }
}

export function getLineTargetFields(mode: ExcelImportMode): readonly string[] {
  switch (mode) {
    case 'demandList':
      return ['sku', 'productCode', 'supplierProductNo', 'productName', 'requiredQty', 'targetPrice', 'remark']
    case 'standardPi':
    case 'standardCi':
      return getTargetFields('pi')
    case 'seaFreight':
      return [
        'productCode',
        'artNo',
        'productName',
        'quantity',
        'unitPrice',
        'amount',
        'cartons',
        'grossWeight',
        'netWeight',
        'cbm',
      ]
    default:
      return getTargetFields(mode)
  }
}

export function usesImportCurrency(mode: ExcelImportMode): boolean {
  return (
    mode === 'product' ||
    mode === 'pi' ||
    mode === 'demand' ||
    mode === 'demandList' ||
    mode === 'standardPi' ||
    mode === 'standardCi'
  )
}

export function usesSheetSegmentStep(mode: ExcelImportMode): boolean {
  return mode === 'demand' || mode === 'pi'
}

export function getImportWizardTitle(mode: ExcelImportMode): string {
  switch (mode) {
    case 'product':
      return '产品明细导入'
    case 'inventory':
      return '库存导入'
    case 'demand':
      return '需求 Excel 导入'
    case 'demandList':
      return '需求清单导入'
    case 'pi':
      return 'PI Excel 导入'
    case 'standardPi':
      return '标准 PI 导入'
    case 'standardCi':
      return '标准 CI 导入'
    case 'seaFreight':
      return '海运出货 Excel 导入'
  }
}

export function templateSourceType(mode: ExcelImportMode): DataSourceType {
  if (mode === 'demandList') return 'demand'
  if (mode === 'standardPi' || mode === 'standardCi' || mode === 'seaFreight') return 'pi'
  return mode
}

export function defaultSheetNamesForMode(mode: ExcelImportMode, sheetNames: string[]): string[] {
  if (mode === 'seaFreight') {
    const preferred = sheetNames.filter((n) => ['ci', 'pl'].includes(n.toLowerCase()))
    return preferred.length ? preferred : sheetNames
  }
  return sheetNames.slice(0, 1)
}

export function supportsPerFieldSheetMapping(mode: ExcelImportMode): boolean {
  return !usesSheetSegmentStep(mode)
}

export type StructuredImportMode = 'demandList' | 'standardPi' | 'standardCi' | 'seaFreight'

export function isStructuredImportMode(mode: ExcelImportMode): mode is StructuredImportMode {
  return mode === 'demandList' || mode === 'standardPi' || mode === 'standardCi' || mode === 'seaFreight'
}

export function isPiStructuredImportMode(mode: ExcelImportMode): boolean {
  return mode === 'standardPi' || mode === 'standardCi'
}

export function structuredImportHint(mode: StructuredImportMode): string {
  switch (mode) {
    case 'demandList':
      return '标准需求清单：C 列=产品编号，G 列=供应商编号；自动识别表头与数量/名称列。'
    case 'standardPi':
      return 'Siglow 标准 PI：SKU=Siglow Art Code，产品编号=Siglow Barcode，供应商编号=Factory Code 列。支持一次选择多个 Excel 文件批量导入。'
    case 'standardCi':
      return '清关 CI：从 CI 表读取 INV. NO. / DATE / BILL TO；SKU=Art No.，产品编号=Barcode，供应商编号=Supplier Code。支持一次选择多个清关资料 Excel 批量导入。'
    case 'seaFreight':
      return '标准 INV&PL：CI/PL 表含 Barcode 或 Art No. 列即可识别；柜号未识别时可在确认页手动填写。支持一次选择多个文件批量导入。'
  }
}
