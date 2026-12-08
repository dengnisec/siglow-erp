import type { SupabaseClient } from '@supabase/supabase-js'
import { getSupabase } from '../lib/supabaseClient'
import { rowFromDb, rowToDb, whereColumn } from './rows'
import type {
  CurrencySettings,
  ExchangeRateSettings,
  ImportTemplate,
  InventoryItem,
  OrderDemand,
  PIHeader,
  PILine,
  ProductMaster,
  SeaShipment,
  SeaShipmentLine,
  SkuAliasMapping,
  SupplierProductMapping,
} from '../types'
import type { DatabaseBackupFile } from '../lib/databaseBackup'

type FieldList = Parameters<typeof rowFromDb>[1]

const PAGE = 1000
const UPSERT_CHUNK = 200

function raise(error: { message: string } | null): void {
  if (error) throw new Error(error.message)
}

async function selectAll(supabase: SupabaseClient, table: string): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from(table)
      .select('*')
      .order('id')
      .range(from, from + PAGE - 1)
    raise(error)
    const batch = (data ?? []) as Record<string, unknown>[]
    rows.push(...batch)
    if (batch.length < PAGE) break
  }
  return rows
}

async function upsertAll(supabase: SupabaseClient, table: string, rows: Record<string, unknown>[]): Promise<void> {
  for (let index = 0; index < rows.length; index += UPSERT_CHUNK) {
    const { error } = await supabase.from(table).upsert(rows.slice(index, index + UPSERT_CHUNK), { onConflict: 'id' })
    raise(error)
  }
}

class RemoteTable<T extends { id: string }> {
  private readonly name: string
  private readonly fields: FieldList

  constructor(name: string, fields: FieldList) {
    this.name = name
    this.fields = fields
  }

  private client(): SupabaseClient {
    return getSupabase()
  }

  async toArray(): Promise<T[]> {
    const rows = await selectAll(this.client(), this.name)
    return rows.map((row) => rowFromDb<T>(row, this.fields))
  }

  async get(id: string): Promise<T | undefined> {
    const { data, error } = await this.client().from(this.name).select('*').eq('id', id).maybeSingle()
    raise(error)
    if (!data) return undefined
    return rowFromDb<T>(data as Record<string, unknown>, this.fields)
  }

  async put(record: T): Promise<void> {
    await upsertAll(this.client(), this.name, [rowToDb(record, this.fields)])
  }

  async update(id: string, patch: Partial<T>): Promise<void> {
    const changes = rowToDb(patch, this.fields)
    delete changes.id
    if (Object.keys(changes).length === 0) return
    const { error } = await this.client().from(this.name).update(changes).eq('id', id)
    raise(error)
  }

  async delete(id: string): Promise<void> {
    const { error } = await this.client().from(this.name).delete().eq('id', id)
    raise(error)
  }

  async clear(): Promise<void> {
    const { error } = await this.client().from(this.name).delete().not('id', 'is', null)
    raise(error)
  }

  async bulkPut(records: T[]): Promise<void> {
    if (records.length === 0) return
    await upsertAll(
      this.client(),
      this.name,
      records.map((record) => rowToDb(record, this.fields)),
    )
  }

  async bulkUpdate(updates: Array<{ key: string; changes: Partial<T> }>): Promise<void> {
    for (const update of updates) {
      await this.update(update.key, update.changes)
    }
  }

  where(fieldName: string): {
    equals: (value: string) => {
      toArray: () => Promise<T[]>
      delete: () => Promise<void>
    }
  } {
    const column = whereColumn(fieldName)
    return {
      equals: (value: string) => ({
        toArray: async () => {
          const rows: Record<string, unknown>[] = []
          for (let from = 0; ; from += PAGE) {
            const { data, error } = await this.client()
              .from(this.name)
              .select('*')
              .eq(column, value)
              .order('id')
              .range(from, from + PAGE - 1)
            raise(error)
            const batch = (data ?? []) as Record<string, unknown>[]
            rows.push(...batch)
            if (batch.length < PAGE) break
          }
          return rows.map((row) => rowFromDb<T>(row, this.fields))
        },
        delete: async () => {
          const { error } = await this.client().from(this.name).delete().eq(column, value)
          raise(error)
        },
      }),
    }
  }
}

export interface WorkbenchChange {
  selfWrite: boolean
  eventType: string
}

const REALTIME_TABLES = [
  'products',
  'inventory',
  'demands',
  'pi_headers',
  'pi_lines',
  'sea_shipments',
  'sea_shipment_lines',
  'mappings',
  'sku_aliases',
  'templates',
  'exchange_settings',
  'currency_settings',
] as const

export function subscribeWorkbench(listener: (event: WorkbenchChange) => void): () => void {
  const supabase = getSupabase()
  let userId: string | null = null
  let sawSubscribed = false
  const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
    userId = session?.user.id ?? null
  })

  const channel = supabase.channel('workbench-changes')
  for (const table of REALTIME_TABLES) {
    channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table },
      (payload) => {
        const eventType = payload.eventType
        const record = (eventType === 'DELETE' ? payload.old : payload.new) as { updated_by?: string }
        const selfWrite = Boolean(userId && record?.updated_by === userId && eventType !== 'DELETE')
        listener({ selfWrite, eventType })
      },
    )
  }

  channel.subscribe((status) => {
    if (status !== 'SUBSCRIBED') return
    if (!sawSubscribed) {
      sawSubscribed = true
      return
    }
    listener({ selfWrite: false, eventType: 'UPDATE' })
  })

  return () => {
    authListener.subscription.unsubscribe()
    void supabase.removeChannel(channel)
  }
}

async function callRpc(name: string, args: Record<string, unknown>): Promise<void> {
  const { error } = await getSupabase().rpc(name, args)
  raise(error)
}

export function createWorkbenchDb(fields: {
  products: FieldList
  inventory: FieldList
  demands: FieldList
  piHeaders: FieldList
  piLines: FieldList
  seaShipments: FieldList
  seaShipmentLines: FieldList
  mappings: FieldList
  skuAliases: FieldList
  templates: FieldList
  exchangeSettings: FieldList
  currencySettings: FieldList
}) {
  return {
    products: new RemoteTable<ProductMaster>('products', fields.products),
    inventory: new RemoteTable<InventoryItem>('inventory', fields.inventory),
    demands: new RemoteTable<OrderDemand>('demands', fields.demands),
    piHeaders: new RemoteTable<PIHeader>('pi_headers', fields.piHeaders),
    piLines: new RemoteTable<PILine>('pi_lines', fields.piLines),
    seaShipments: new RemoteTable<SeaShipment>('sea_shipments', fields.seaShipments),
    seaShipmentLines: new RemoteTable<SeaShipmentLine>('sea_shipment_lines', fields.seaShipmentLines),
    mappings: new RemoteTable<SupplierProductMapping>('mappings', fields.mappings),
    skuAliases: new RemoteTable<SkuAliasMapping>('sku_aliases', fields.skuAliases),
    templates: new RemoteTable<ImportTemplate>('templates', fields.templates),
    exchangeSettings: new RemoteTable<ExchangeRateSettings & { id: string }>('exchange_settings', fields.exchangeSettings),
    currencySettings: new RemoteTable<CurrencySettings & { id: string }>('currency_settings', fields.currencySettings),
    replaceProducts(rows: ProductMaster[]): Promise<void> {
      return callRpc('replace_products', { p_rows: rows })
    },
    savePi(header: PIHeader, lines: PILine[]): Promise<void> {
      return callRpc('save_pi', { p_header: header, p_lines: lines })
    },
    saveShipment(header: SeaShipment, lines: SeaShipmentLine[]): Promise<void> {
      return callRpc('save_shipment', { p_header: header, p_lines: lines })
    },
    adminClear(scope: string, piId?: string): Promise<void> {
      return callRpc('admin_clear', { p_scope: scope, p_pi_id: piId ?? null })
    },
    importBackup(data: DatabaseBackupFile['data']): Promise<void> {
      return callRpc('import_backup', { p_data: data })
    },
    mergeBackup(data: DatabaseBackupFile['data']): Promise<void> {
      return callRpc('merge_backup', { p_data: data })
    },
  }
}
