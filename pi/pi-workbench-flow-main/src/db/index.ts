import { createWorkbenchDb } from './supabaseDb'
import {
  currencyFields,
  demandFields,
  exchangeFields,
  inventoryFields,
  mappingFields,
  piHeaderFields,
  piLineFields,
  productFields,
  seaLineFields,
  seaShipmentFields,
  skuAliasFields,
  templateFields,
} from './rows'

export const db = createWorkbenchDb({
  products: productFields,
  inventory: inventoryFields,
  demands: demandFields,
  piHeaders: piHeaderFields,
  piLines: piLineFields,
  seaShipments: seaShipmentFields,
  seaShipmentLines: seaLineFields,
  mappings: mappingFields,
  skuAliases: skuAliasFields,
  templates: templateFields,
  exchangeSettings: exchangeFields,
  currencySettings: currencyFields,
})

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`
}

export { subscribeWorkbench } from './supabaseDb'
