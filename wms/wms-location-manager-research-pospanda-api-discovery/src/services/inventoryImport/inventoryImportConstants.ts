/** Stage 12 inventory import constants. */

export const MAX_INVENTORY_IMPORT_ROWS = 50_000;

export const MAX_QUANTITY_PER_ROW = 2_147_483_647;

export const INVENTORY_IMPORT_SAMPLE_ROWS = 20;

export const INVENTORY_IMPORT_PAGE_SIZE = 100;

export const IMPORT_SESSION_TTL_MS = 60 * 60 * 1000;

export const MAX_IMPORT_SESSIONS = 8;

export const REFERENCE_HEADER_ALIASES = [
  "reference",
  "sku",
  "codice articolo",
  "codice",
  "货号",
  "产品编码",
  "产品货号",
] as const;

export const AISLE_HEADER_ALIASES = [
  "aisle",
  "corsia",
  "通道",
] as const;

export const ZONE_HEADER_ALIASES = [
  "zone",
  "zona",
  "区域",
  "区",
] as const;

export const LEVEL_HEADER_ALIASES = [
  "level",
  "livello",
  "层级",
  "层",
] as const;

export const POSITION_HEADER_ALIASES = [
  "position",
  "pos",
  "posizione",
  "位置",
  "位",
] as const;

export const BATCH_HEADER_ALIASES = [
  "batch",
  "batch no",
  "batch_no",
  "lotto",
  "numero lotto",
  "批次",
] as const;

export const QUANTITY_HEADER_ALIASES = [
  "quantity",
  "qty",
  "quantità",
  "quantita",
  "giacenza",
  "数量",
  "库存",
] as const;
