import { api, Page } from './api'

export type QuoteLine={id?:number;product:number;sku?:string;ean?:string;product_name?:string;product_image?:string;uom?:string;description:string;quantity:string;unit_price:string;discount_percent:string;vat_rate:string;price_source?:string;applied_promotion?:number|null;commission_rate?:string;pricing_trace?:Record<string,unknown>;net_total?:string;vat_amount?:string}
export type QuoteFollowUp={id:number;stage:string;stage_label:string;content:string;next_action:string;contacted_at:string;next_follow_up_at:string|null;created_by_name:string}
export type GeneratedDocuments={contract:{id:number;number:string}|null;commercial_invoice:{id:number;number:string}|null;packing_list:{id:number;number:string}|null;order:{id:number;number:string}|null}
export type Quotation={id:number;number:string;document_number:string;version:number;revised_from:number|null;customer:number;customer_name:string;customer_reference:string;sales_owner:number|null;sales_owner_name:string;language:string;language_label:string;contact_name:string;contact_email:string;customer_name_snapshot:string;customer_vat_snapshot:string;billing_address_snapshot:string;shipping_address_snapshot:string;issue_date:string;valid_until:string|null;currency:string;status:string;status_label:string;payment_terms:string;delivery_terms:string;incoterm:string;delivery_lead_days:number|null;notes:string;subtotal:string;vat_total:string;total:string;converted_order:number|null;approved_by_name:string;approved_at:string|null;sent_at:string|null;created_at:string;updated_at:string;lines:QuoteLine[];follow_up_count:number;latest_follow_up:QuoteFollowUp|null;generated_documents:GeneratedDocuments}
export type QuoteSummary={draft:number;pending_approval:number;awaiting_customer:number;expiring:number;accepted_not_converted:number;active_value:string}

export async function loadAll<T>(path:string,token:string){
  const separator=path.includes('?')?'&':'?'
  const first=await api<Page<T>>(`${path}${separator}page_size=200`,token)
  const pages=Math.ceil(first.count/200)
  const rest=pages>1?await Promise.all(Array.from({length:pages-1},(_,i)=>api<Page<T>>(`${path}${separator}page_size=200&page=${i+2}`,token))):[]
  return [...first.results,...rest.flatMap(page=>page.results)]
}

export const quoteMoney=(value:string|number,currency='EUR')=>new Intl.NumberFormat('it-IT',{style:'currency',currency,maximumFractionDigits:2}).format(Number(value)||0)
export const quoteQty=(value:string|number)=>new Intl.NumberFormat('it-IT',{maximumFractionDigits:3}).format(Number(value)||0)
export const today=()=>new Date().toISOString().slice(0,10)
