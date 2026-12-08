import type { Product } from './types'

/** 对外报价、销售订单和销售发票统一使用商品主档“销售价”。 */
import {api} from './api'

export function externalSalesPrice(product: Pick<Product,'retail_price'>){
  return product.retail_price || '0'
}

export type ResolvedSalesPrice={
  unit_price:string
  price_source:'promotion'|'price_list'|'sales_price'
  price_list:string|null
  maximum_discount_percent:string
  promotion_id:number|null
  promotion_code:string|null
  commission_rate:string
  overlap_count:number
  trace:Record<string,unknown>
}

export async function resolveSalesPrice(token:string,customer:number,product:number,quantity:string|number=1){
  if(!customer)return null
  const query=new URLSearchParams({customer:String(customer),product:String(product),quantity:String(quantity)})
  return api<ResolvedSalesPrice>(`/price-lists/resolve/?${query}`,token)
}
