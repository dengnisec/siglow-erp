import type {
  DeliveryStatus,
  FinalStatus,
  MatchStatus,
  PriceStatus,
  QuantityStatus,
} from '../types'

export const QUANTITY_STATUS_LABELS: Record<QuantityStatus, string> = {
  confirmed: '已确认',
  partial: '部分确认',
  over: '超量确认',
  not_in_pi: '未出 PI',
  pi_new: 'PI 新增',
  pending: '待确认',
}

export const PRICE_STATUS_LABELS: Record<PriceStatus, string> = {
  normal: '正常',
  abnormal: '价格异常',
  display_only: '仅展示',
  missing: '信息缺失',
}

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  normal: '正常',
  abnormal: '交期异常',
  missing: '信息缺失',
  display_only: '仅展示',
}

export const MATCH_STATUS_LABELS: Record<MatchStatus, string> = {
  matched: '已匹配',
  pending: '待匹配',
  manual_confirmed: '手动确认',
  history_bound: '历史绑定',
  no_match: '无匹配',
}

export const IN_TRANSIT_STATUS_LABELS: Record<string, string> = {
  '': '未设置',
  not_shipped: '未发货',
  shipped: '已发货',
  in_transit: '在途中',
  customs: '清关中',
  delivered: '已送达',
}

export const WAREHOUSE_ARRIVAL_STATUS_LABELS: Record<string, string> = {
  '': '未设置',
  pending: '待到仓',
  partial: '部分到仓',
  arrived: '已到仓',
}

/** 界面展示：requiredQty 经海运到仓扣减后的值 */
export const DEMAND_REMAINING_QTY_LABEL = '剩余需求'

export const DEMAND_REMAINING_QTY_HINT =
  '海运柜标记「已到仓」后，会从下单需求中扣减对应数量；列表与跟踪表显示的是扣减后的剩余量，不是原始下单量。'

/** 录入/导入时的原始下单量（尚未扣减） */
export const DEMAND_ORIGINAL_QTY_LABEL = '下单数量'

export const DEMAND_ORIGINAL_QTY_HINT =
  '导入或手工录入时为原始下单量；保存后若相关海运柜已到仓，需求列表中将显示扣减后的剩余需求。'

export const FINAL_STATUS_LABELS: Record<FinalStatus, string> = {
  pending_match: '待匹配',
  info_missing: '信息缺失',
  not_in_pi: '未出 PI',
  partial: '部分确认',
  price_abnormal: '价格异常',
  delivery_abnormal: '交期异常',
  over: '超量确认',
  pi_new: 'PI 新增',
  confirmed: '已确认',
}

export const EXCEPTION_TYPE_LABELS: Record<string, string> = {
  not_in_pi: '未出 PI',
  partial: '数量不足',
  over: '超量确认',
  pi_new: 'PI 新增',
  pending_match: '待人工匹配',
  price_abnormal: '价格异常',
  delivery_abnormal: '交期异常',
  info_missing: '信息缺失',
  amount_mismatch: '金额异常',
}

export function finalStatusColor(status: FinalStatus): string {
  const map: Record<FinalStatus, string> = {
    pending_match: 'bg-amber-100 text-amber-800 border-amber-300',
    info_missing: 'bg-slate-100 text-slate-700 border-slate-300',
    not_in_pi: 'bg-red-100 text-red-800 border-red-300',
    partial: 'bg-orange-100 text-orange-800 border-orange-300',
    price_abnormal: 'bg-purple-100 text-purple-800 border-purple-300',
    delivery_abnormal: 'bg-rose-100 text-rose-800 border-rose-300',
    over: 'bg-yellow-100 text-yellow-800 border-yellow-300',
    pi_new: 'bg-blue-100 text-blue-800 border-blue-300',
    confirmed: 'bg-green-100 text-green-800 border-green-300',
  }
  return map[status]
}
