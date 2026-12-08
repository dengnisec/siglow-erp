export const sourceLabels:Record<string,string>={
  manual:'手工录入',
  excel:'Excel 导入',
  friend:'友购',
  yougou:'友购',
  quotation:'报价单转订单',
  api:'API 接口',
}

export const statusLabels:Record<string,string>={
  draft:'草稿',pending:'待处理',approved:'已批准',rejected:'已拒绝',cancelled:'已取消',
  open:'开放',locked:'已锁定',active:'启用',inactive:'停用',normal:'正常',held:'已冻结',
  reconciling:'对账中',reconciled:'已完成',allocated:'已分摊',posted:'已入账',
  generated:'已生成',confirmed:'已确认',sent:'已发送',supplier_confirmed:'供应商已确认',
  partially_received:'部分到货',received:'已完成',planned:'计划中',departed:'已离港',
  in_transit:'运输中',customs:'清关中',arrived:'已到港',ready:'可处理',failed:'失败',
  imported:'已导入',uploaded:'已上传',suggested:'建议采购',exception:'待处理',
  excluded:'已排除',converted:'已转换',superseded:'已替代',completed:'已完成',
  in_progress:'进行中',todo:'待开始',done:'已完成',blocked:'受阻',paused:'已暂停',
  issued:'已开具',partially_paid:'部分回款',paid:'已结清',overdue:'已逾期',
  pending_approval:'待审批',pending_signature:'待签署',terminated:'已终止',
  picking:'配货中',partially_shipped:'部分发货',shipped:'已发货',invoiced:'已开票',
  unchecked:'待检查',unallocated:'待分配',partial:'部分覆盖',covered:'已覆盖',
  accepted:'客户已接受',partially_allocated:'部分分配',refunded:'已退款',
}

export const approvalTypeLabels:Record<string,string>={
  credit_hold:'信用冻结',credit_limit:'信用额度',discount:'折扣',sales_discount:'销售折扣',
  landed_cost:'落地成本',purchase_cost:'采购成本',exception:'异常事项',
}

export const allocationMethodLabels:Record<string,string>={
  value:'按货值',quantity:'按数量',weight:'按重量',volume:'按体积',
}

export function labelOf(value:string|null|undefined,labels:Record<string,string>=statusLabels,fallback='—'){
  if(value===null||value===undefined||value==='')return fallback
  return labels[value]||value
}
