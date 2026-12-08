import type {
  LocationStatus,
  LocationStructureKind,
} from "../../db/types.js";
import type { GenerateLocationsInput } from "../locationGenerationTypes.js";

export type { LocationStructureKind };

export type LayoutChangeKind = "create" | "update" | "delete" | "skip" | "block";

export interface LayoutPreviewSummary {
  create: number;
  update: number;
  delete: number;
  skip: number;
  block: number;
}

export interface LayoutPreviewItem {
  kind: LayoutChangeKind;
  message: string;
  locationId?: number;
  locationCode?: string;
  aisle?: string;
}

export interface LayoutPreviewResult {
  summary: LayoutPreviewSummary;
  items: LayoutPreviewItem[];
  canCommit: boolean;
}

export interface LayoutWarehouseSummary {
  id: number;
  code: string;
  name: string;
  remark: string | null;
  aisleCount: number;
  locationCount: number;
}

export interface LayoutAisleNode {
  aisle: string;
  sortOrder: number;
  locationCount: number;
  protectedCount: number;
  canDelete: boolean;
  canRename: boolean;
}

export interface LayoutLocationRow {
  id: number;
  locationCode: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  status: LocationStatus;
  structureKind: LocationStructureKind;
  isProtected: boolean;
  totalQuantity: number;
}

export interface LayoutStructure {
  warehouse: LayoutWarehouseSummary;
  aisles: LayoutAisleNode[];
  /** Locations for selected aisle (optional filter). */
  locations: LayoutLocationRow[];
}

export interface LayoutGeneratePreview extends LayoutPreviewResult {
  plannedCount: number;
  willCreate: number;
  willSkip: number;
  sampleCodes: string[];
}

export type LayoutGenerateInput = GenerateLocationsInput;

export interface LayoutStatusChangeInput {
  warehouseId: number;
  locationIds: number[];
  status: LocationStatus;
}

/** Range-based structure mark (pillar / passage / clear). */
export interface LayoutStructureRangeInput {
  warehouseId: number;
  kind: LocationStructureKind;
  aisleStart: string;
  aisleEnd: string;
  zoneStart: number;
  zoneEnd: number;
  positionStart: number;
  positionEnd: number;
  /** Used for passage / none. Ignored for pillar (all levels of the column). */
  levelStart: number;
  levelEnd: number;
}

/**
 * Structure mark for selected locations.
 * Pillar defaults to expanding each column (aisle/zone/position) across all levels.
 */
export interface LayoutStructureByIdsInput {
  warehouseId: number;
  kind: LocationStructureKind;
  locationIds: number[];
  /** When kind is pillar, expand vertically. Default true. */
  expandPillarLevels?: boolean;
}

export interface LayoutDeleteLocationsInput {
  warehouseId: number;
  locationIds: number[];
}

export interface LayoutClearAssociationsResult {
  associationsRemoved: number;
  quantityCleared: number;
}

export interface LayoutAisleRenameInput {
  warehouseId: number;
  fromAisle: string;
  toAisle: string;
}

export interface LayoutExportResult {
  cancelled: boolean;
  bytesWritten?: number;
}
