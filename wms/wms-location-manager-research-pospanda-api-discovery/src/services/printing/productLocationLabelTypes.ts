/** Stage 17 product-location label selection / queue types. */

export interface LocationLabelFilter {
  query?: string;
  reference?: string;
  barcode?: string;
  warehouseId?: number | null;
  aisle?: string | null;
  locationCode?: string | null;
  batch?: string | null;
  /** Limit to these products (product DB entry). */
  productIds?: number[];
  includeZeroQty?: boolean;
  /** Default true. */
  activeOnly?: boolean;
}

export type BatchSelection =
  | {
      mode: "explicit";
      includedKeys: string[];
    }
  | {
      mode: "allFiltered";
      filterSnapshot: LocationLabelFilter;
      excludedKeys: string[];
    };

export type PlLabelSort =
  | "location"
  | "product"
  | "warehouse"
  | "added";

export type {
  QueueSortField,
  QueueSortDirection,
} from "./queueSort.js";

export interface ProductLocationLabelItem {
  key: string;
  productId: number;
  locationId: number;
  batchNo: string | null;
  reference: string;
  barcode: string | null;
  productName: string;
  warehouseId: number;
  warehouseCode: string;
  warehouseName: string;
  locationCode: string;
  aisle: string;
  quantity: number;
  locationStatus: string;
}

export interface ProductLocationLabelItemsPage {
  page: number;
  pageSize: number;
  totalRows: number;
  pageCount: number;
  filter: LocationLabelFilter;
  rows: ProductLocationLabelItem[];
}

export interface ProductLocationLabelFilterOptions {
  warehouses: Array<{ id: number; code: string; name: string }>;
  aisles: string[];
}

export interface ProductLocationLabelTemplateDef {
  id: string;
  nameKey: string;
  widthMm: number;
  heightMm: number;
  orientation: "portrait" | "landscape";
  showProductName: boolean;
  showBarcode: boolean;
  showQrCode: boolean;
  showWarehouse: boolean;
  showBatch: boolean;
  showQuantity: boolean;
}

export interface ResolveSelectionResult {
  items: ProductLocationLabelItem[];
  selectionCount: number;
  missingKeys: string[];
  changes: string[];
}

export interface LabelQuantityMap {
  /** key -> 1..999 */
  [key: string]: number;
}

export interface ProductLocationLabelJobRequest {
  selection: BatchSelection;
  /** Queue order (keys). When omitted, uses resolve order. */
  queueOrder?: string[];
  quantities?: LabelQuantityMap;
  defaultQuantity?: number;
  /** Queue sort (applied on Main after DB re-read). Default: added/asc. */
  sortField?: import("./queueSort.js").QueueSortField;
  sortDirection?: import("./queueSort.js").QueueSortDirection;
  templateId: string;
  pageMode: "single_label" | "a4_sheet";
  widthMm: number;
  heightMm: number;
  orientation?: "portrait" | "landscape";
  marginMm?: number;
  a4?: unknown;
  layout?: Record<string, unknown>;
  language?: "zh-CN" | "it-IT";
  createdBy?: string | null;
}

export interface LabelPrintJobRow {
  id: number;
  job_no: string;
  created_at: string;
  template_id: string;
  output_mode: string;
  selection_count: number;
  label_count: number;
  result: string;
  created_by: string | null;
  remark: string | null;
}

export const MAX_LABEL_QTY = 999;
export const MAX_TOTAL_LABELS = 10_000;
export const DEFAULT_PL_PAGE_SIZE = 100;
export const MAX_PL_PAGE_SIZE = 500;

export function makePlKey(
  productId: number,
  locationId: number,
  batchNo: string | null,
): string {
  return `${productId}|${locationId}|${batchNo ?? ""}`;
}

export function parsePlKey(key: string): {
  productId: number;
  locationId: number;
  batchNo: string | null;
} {
  const parts = key.split("|");
  if (parts.length < 3) {
    throw new Error(`invalid pl key: ${key}`);
  }
  const productId = Number(parts[0]);
  const locationId = Number(parts[1]);
  const batchRaw = parts.slice(2).join("|");
  return {
    productId,
    locationId,
    batchNo: batchRaw === "" ? null : batchRaw,
  };
}
