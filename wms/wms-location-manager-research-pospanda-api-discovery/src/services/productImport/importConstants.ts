/** Stage 10 product import constants. */

export const MAX_PRODUCT_IMPORT_ROWS = 50_000;

export const PRODUCT_IMPORT_SAMPLE_ROWS = 20;

export const PRODUCT_IMPORT_PAGE_SIZE = 100;

/** Header aliases → field (lowercase, trimmed, punctuation stripped loosely). */
export const REFERENCE_HEADER_ALIASES = [
  "reference",
  "ref",
  "sku",
  "codice",
  "codicearticolo",
  "cod.",
  "articolo",
  "货号",
  "产品货号",
  "编码",
  "产品编码",
  "物料号",
  "item",
  "item code",
  "itemcode",
  "product code",
  "productcode",
] as const;

export const BARCODE_HEADER_ALIASES = [
  "barcode",
  "bar code",
  "ean",
  "upc",
  "gtin",
  "codice a barre",
  "codicebarre",
  "条码",
  "条形码",
  "商品条码",
] as const;

export const NAME_HEADER_ALIASES = [
  "name",
  "product name",
  "productname",
  "description",
  "desc",
  "nome",
  "nome prodotto",
  "descrizione",
  "名称",
  "产品名称",
  "品名",
  "商品名称",
] as const;
