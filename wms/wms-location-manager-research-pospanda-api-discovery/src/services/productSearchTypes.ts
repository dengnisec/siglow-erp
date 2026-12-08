export interface ProductLocationSummary {
  locationId: number;
  warehouseId: number;
  warehouseCode: string;
  warehouseName: string;
  locationCode: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  /** Aggregated quantity across batches at this location. */
  quantity: number;
  batchCount: number;
}

export interface ProductSearchResult {
  productId: number;
  reference: string;
  barcode: string | null;
  name: string;
  totalQuantity: number;
  locationCount: number;
  locations: ProductLocationSummary[];
}

export type ProductMatchKind =
  | "reference_exact"
  | "barcode_exact"
  | "name_exact"
  | "name_prefix"
  | "name_contains";
