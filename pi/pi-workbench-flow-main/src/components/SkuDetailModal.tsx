import { useMemo } from 'react'
import { useWorkbench } from '../store/WorkbenchContext'
import { formatDecimal, formatUnitPrice } from '../lib/amountTotals'
import { buildSkuDetail } from '../lib/skuDetail'
import { SkuAliasIndex } from '../lib/skuAlias'
import { shipmentBreakdownForSku } from '../lib/shipmentSummary'
import type { StatusSummaryRow } from '../types'
import { Modal } from './Modal'
import { ImagePreview } from './ImagePreview'
import { ScrollableTable } from './ScrollableTable'
import {
  DELIVERY_STATUS_LABELS,
  DEMAND_REMAINING_QTY_HINT,
  DEMAND_REMAINING_QTY_LABEL,
  FINAL_STATUS_LABELS,
  PRICE_STATUS_LABELS,
  QUANTITY_STATUS_LABELS,
} from '../lib/labels'
import { StatusBadge } from './StatusBadge'

interface SkuDetailModalProps {
  open: boolean
  row: StatusSummaryRow | null
  onClose: () => void
}

export function SkuDetailModal({ open, row, onClose }: SkuDetailModalProps) {
  const { allPiLines, piHeaders, demands, products, inventory, seaShipments, seaShipmentLines, switchPI, skuAliases } =
    useWorkbench()
  const skuAliasIndex = useMemo(() => SkuAliasIndex.build(skuAliases), [skuAliases])

  const detail = useMemo(() => {
    if (!row) return null
    return buildSkuDetail(row.sku, row.productCode, {
      allPiLines,
      piHeaders,
      demands,
      products,
      inventory,
      summaryRow: row,
      aliasIndex: skuAliasIndex,
    })
  }, [row, allPiLines, piHeaders, demands, products, inventory, skuAliasIndex])

  const shipmentBreakdown = useMemo(() => {
    if (!row) return []
    const piLineIds = row.piLineIds?.length
      ? row.piLineIds
      : detail?.piSources.map((source) => source.lineId) ?? []
    return shipmentBreakdownForSku(row.sku, row.productCode, seaShipments, seaShipmentLines, {
      supplierProductNo: row.supplierProductNo || detail?.supplierProductNo,
      piLineIds,
    }, undefined, skuAliasIndex)
  }, [row, detail, seaShipments, seaShipmentLines, skuAliasIndex])

  const shippedTotal = useMemo(
    () => shipmentBreakdown.reduce((sum, item) => sum + item.quantity, 0),
    [shipmentBreakdown],
  )

  if (!row || !detail) return null

  const handleOpenPi = async (piId: string) => {
    await switchPI(piId)
    onClose()
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`SKU 详情 · ${detail.sku || detail.productCode || '—'}`}
      wide
    >
      <div className="space-y-6">
        <div className="flex flex-wrap gap-5 rounded-lg border border-slate-200 bg-slate-50 p-5">
          <ImagePreview src={detail.productImage} alt={detail.productName} size="lg" />
          <div className="min-w-0 flex-1 space-y-1.5 text-base">
            <div>
              <span className="text-slate-500">SKU：</span>
              <strong>{detail.sku || '—'}</strong>
            </div>
            <div>
              <span className="text-slate-500">产品编号：</span>
              {detail.productCode || '—'}
            </div>
            <div>
              <span className="text-slate-500">产品名称：</span>
              {detail.productName || '—'}
            </div>
            {detail.productUnitPrice != null && (
              <div>
                <span className="text-slate-500">产品明细单价：</span>
                {detail.productUnitPrice}
                {detail.productCurrency ? ` ${detail.productCurrency}` : ''}
              </div>
            )}
            <div className="flex flex-wrap gap-3 pt-1">
              <span
                className="rounded bg-white px-2 py-0.5 ring-1 ring-slate-200"
                title={DEMAND_REMAINING_QTY_HINT}
              >
                {DEMAND_REMAINING_QTY_LABEL} {detail.requiredQty || '—'}
              </span>
              <span
                className="rounded bg-white px-2 py-0.5 ring-1 ring-slate-200"
                title="全部 PI 明细中该 SKU 的数量之和"
              >
                PI 合计 {detail.piTotalQty}
              </span>
              <span
                className="rounded bg-white px-2 py-0.5 ring-1 ring-slate-200"
                title="海运导入中该 SKU 的发货数量合计"
              >
                发货合计 {shipmentBreakdown.length > 0 ? shippedTotal : '—'}
              </span>
              <span
                className={`rounded px-2 py-0.5 ring-1 ${
                  detail.piTotalQty - detail.requiredQty !== 0
                    ? 'bg-red-50 text-red-700 ring-red-200'
                    : 'bg-white ring-slate-200'
                }`}
                title={`PI 合计 − ${DEMAND_REMAINING_QTY_LABEL}`}
              >
                PI 与{DEMAND_REMAINING_QTY_LABEL}差 {detail.piTotalQty - detail.requiredQty > 0 ? '+' : ''}
                {detail.piTotalQty - detail.requiredQty}
              </span>
            </div>
            <div className="flex items-center gap-2 pt-1">
              <StatusBadge status={row.finalStatus} />
              <span className="text-xs text-slate-500">{FINAL_STATUS_LABELS[row.finalStatus]}</span>
            </div>
          </div>
        </div>

        {detail.demands.length > 0 && (
          <section>
            <h4 className="mb-3 text-base font-semibold text-slate-800">下单需求</h4>
            <ScrollableTable maxHeightClass="max-h-52">
              <table className="ui-table">
                <thead>
                  <tr>
                    {['需求单号', DEMAND_REMAINING_QTY_LABEL, '目标价', '币种', '需求交期', '状态', '备注'].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {detail.demands.map((demand) => (
                    <tr key={demand.id} className="border-t border-slate-100">
                      <td>{demand.demandNo || '—'}</td>
                      <td className="tabular-nums">{demand.requiredQty}</td>
                      <td className="tabular-nums">
                        {demand.targetPrice != null ? formatUnitPrice(demand.targetPrice) : '—'}
                      </td>
                      <td>{demand.currency}</td>
                      <td>{demand.requiredDeliveryDate || '—'}</td>
                      <td>{demand.status || '—'}</td>
                      <td className="max-w-[140px] truncate" title={demand.remark}>
                        {demand.remark || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
          </section>
        )}

        <section>
          <h4 className="mb-3 text-base font-semibold text-slate-800">
            出柜信息
            <span className="ml-2 text-sm font-normal text-slate-500">
              {shipmentBreakdown.length > 0
                ? `共 ${shipmentBreakdown.length} 批 · 合计 ${shippedTotal}`
                : '暂无海运发货记录'}
            </span>
          </h4>
          {shipmentBreakdown.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-200 py-6 text-center text-sm text-slate-400">
              该 SKU 暂无出柜记录
            </p>
          ) : (
            <ScrollableTable maxHeightClass="max-h-52">
              <table className="ui-table">
                <thead>
                  <tr>
                    {['出货柜号', '发货日期', '发货数量', '发票号'].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shipmentBreakdown.map((item) => (
                    <tr
                      key={`${item.containerNo}-${item.shipmentDate}-${item.invoiceNo}`}
                      className="border-t border-slate-100"
                    >
                      <td className="font-medium text-indigo-700">{item.containerNo}</td>
                      <td>{item.shipmentDate || '—'}</td>
                      <td className="tabular-nums">{item.quantity}</td>
                      <td>{item.invoiceNo || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
          )}
        </section>

        <section>
          <h4 className="mb-3 text-base font-semibold text-slate-800">
            PI 来源明细
            <span className="ml-2 text-sm font-normal text-slate-500">共 {detail.piSources.length} 行</span>
          </h4>
          {detail.piSources.length === 0 ? (
            <p className="rounded-lg border border-dashed border-slate-200 py-6 text-center text-sm text-slate-400">
              该 SKU 暂无 PI 明细行
            </p>
          ) : (
            <ScrollableTable maxHeightClass="max-h-72">
              <table className="ui-table">
                <thead>
                  <tr>
                    {[
                      'PI 编号',
                      '供应商',
                      'PI 日期',
                      '在途状态',
                      '到仓状态',
                      '发货时间',
                      '预计到仓',
                      '行号',
                      '数量',
                      '单价',
                      '总金额',
                      '币种',
                      'PI 交期',
                      '箱规/装箱',
                      '备注',
                    ].map((h) => (
                      <th key={h} className="whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {detail.piSources.map((source) => (
                    <tr key={source.lineId} className="border-t border-slate-100 hover:bg-slate-50/80">
                      <td>
                        <button
                          type="button"
                          onClick={() => void handleOpenPi(source.piId)}
                          className="font-medium text-indigo-600 hover:underline"
                        >
                          {source.piNo}
                        </button>
                      </td>
                      <td>{source.supplierName}</td>
                      <td>{source.piDate}</td>
                      <td>{source.inTransitStatus || '—'}</td>
                      <td>{source.warehouseArrivalStatus || '—'}</td>
                      <td>{source.shipmentDate || '—'}</td>
                      <td>{source.expectedArrivalDate || '—'}</td>
                      <td>{source.rowNo}</td>
                      <td className="tabular-nums">{source.quantity}</td>
                      <td className="tabular-nums">{formatUnitPrice(source.unitPrice)}</td>
                      <td className="tabular-nums">{formatDecimal(source.totalAmount)}</td>
                      <td>{source.currency}</td>
                      <td>{source.deliveryDate || '—'}</td>
                      <td className="max-w-[120px] truncate" title={source.packingInfo}>
                        {source.packingInfo || '—'}
                      </td>
                      <td className="max-w-[120px] truncate" title={source.remark}>
                        {source.remark || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>数量状态：{QUANTITY_STATUS_LABELS[row.quantityStatus]}</div>
            <div>价格状态：{PRICE_STATUS_LABELS[row.priceStatus]}</div>
            <div>交期状态：{DELIVERY_STATUS_LABELS[row.deliveryStatus]}</div>
            <div>
              目标价 / PI 单价：{row.targetPrice != null ? formatUnitPrice(row.targetPrice) : '—'} /{' '}
              {row.piUnitPrice != null ? formatUnitPrice(row.piUnitPrice) : '—'}
            </div>
            <div>需求交期：{row.requiredDeliveryDate || '—'}</div>
            <div>PI 交期：{row.piDeliveryDate || '—'}</div>
          </div>
        </section>
      </div>
    </Modal>
  )
}
