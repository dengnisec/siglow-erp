/** Stage 17.1 warehouse floor overview types. */

/**
 * Visual status of a floor-map cell/rack.
 * EMPTY/OCCUPIED/DISABLED/COUNTING/WARNING are computed server-side from
 * locations + product_locations + stocktake_items.
 * SELECTED/SEARCH_MATCH are UI-only overlay states applied client-side and
 * never returned by the service layer.
 */
export const FloorMapStatus = {
  EMPTY: "empty",
  OCCUPIED: "occupied",
  DISABLED: "disabled",
  COUNTING: "counting",
  WARNING: "warning",
  SELECTED: "selected",
  SEARCH_MATCH: "search_match",
} as const;

export type FloorMapStatusValue =
  (typeof FloorMapStatus)[keyof typeof FloorMapStatus];

/** Statuses the service layer may emit for a location cell. */
export type ServerFloorMapStatus = Exclude<
  FloorMapStatusValue,
  typeof FloorMapStatus.SELECTED | typeof FloorMapStatus.SEARCH_MATCH
>;

export const FloorMapBlockType = {
  ZONE: "zone",
  AISLE: "aisle",
  RACK: "rack",
  PASSAGE: "passage",
  WALL: "wall",
  DOOR: "door",
  COLUMN: "column",
  LABEL: "label",
} as const;

export type FloorMapBlockTypeValue =
  (typeof FloorMapBlockType)[keyof typeof FloorMapBlockType];

export type FloorMapOrientation = "horizontal" | "vertical";
export type FloorMapBackgroundType = "none" | "image";

/** Block shape before it has been persisted (no ids yet). */
export interface FloorMapBlockDraft {
  blockType: FloorMapBlockTypeValue;
  /** e.g. "rack" for auto-generated rack blocks. */
  entityType: string | null;
  /** Stable key used to link bindings to this block before it has an id, e.g. "A:1". */
  entityKey: string | null;
  /** Display code, e.g. "A-01". */
  blockCode: string | null;
  label: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  isLocked: boolean;
  metadata: Record<string, unknown> | null;
}

/** Persisted block. */
export interface FloorMapBlock extends FloorMapBlockDraft {
  id: number;
  layoutId: number;
  createdAt: string;
  updatedAt: string;
}

/** Binding of a location to a cell inside a block, before persistence. */
export interface FloorMapBindingDraft {
  /** Must match a block's entityKey in the same draft. */
  blockEntityKey: string;
  locationId: number;
  localRow: number;
  localColumn: number;
}

export interface FloorMapBinding {
  id: number;
  layoutId: number;
  blockId: number;
  locationId: number;
  localRow: number;
  localColumn: number;
  createdAt: string;
}

export interface FloorMapLayoutDraft {
  warehouseId: number;
  name: string;
  canvasWidth: number;
  canvasHeight: number;
  backgroundType: FloorMapBackgroundType;
  backgroundImagePath: string | null;
  orientation: FloorMapOrientation;
  blocks: FloorMapBlockDraft[];
  bindings: FloorMapBindingDraft[];
}

/**
 * Stage 17.2 publish lifecycle. PUBLISHED is the single warehouse-wide
 * layout read by browse mode; DRAFT is edit-mode working state never shown
 * outside edit mode; ARCHIVED rows are retained purely for version history.
 */
export const PublishStatus = {
  DRAFT: "DRAFT",
  PUBLISHED: "PUBLISHED",
  ARCHIVED: "ARCHIVED",
} as const;
export type PublishStatusValue = (typeof PublishStatus)[keyof typeof PublishStatus];

/** A single calibration reference point, in canvas units. */
export interface CalibrationPoint {
  x: number;
  y: number;
}

/** Two-point calibration used to derive units_per_meter. */
export interface LayoutCalibration {
  pointA: CalibrationPoint;
  pointB: CalibrationPoint;
  realDistanceMeters: number;
}

/** Rack-specific metadata stored inside FloorMapBlock.metadata. */
export type RackHorizontalDirection = "LTR" | "RTL";
export type RackVerticalDirection = "TTB" | "BTT";
export type RackLabelPosition = "top" | "bottom" | "left" | "right" | "center";

export interface RackBlockMetadata {
  aisle?: string;
  zone?: number;
  horizontalDirection?: RackHorizontalDirection;
  verticalDirection?: RackVerticalDirection;
  labelPosition?: RackLabelPosition;
  /** Degrees (0-359) the rack "front" faces, independent of block rotation. */
  rackFacing?: number;
}

export interface FloorMapLayout {
  id: number;
  warehouseId: number;
  name: string;
  version: number;
  canvasWidth: number;
  canvasHeight: number;
  backgroundType: FloorMapBackgroundType;
  backgroundImagePath: string | null;
  orientation: FloorMapOrientation;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  blocks: FloorMapBlock[];
  bindings: FloorMapBinding[];
  /** Stage 17.2 fields. */
  publishStatus: PublishStatusValue;
  backgroundId: number | null;
  backgroundX: number;
  backgroundY: number;
  backgroundWidth: number | null;
  backgroundHeight: number | null;
  backgroundRotation: number;
  backgroundOpacity: number;
  backgroundVisible: boolean;
  backgroundLocked: boolean;
  calibration: LayoutCalibration | null;
  unitsPerMeter: number | null;
}

/** Payload accepted by WarehouseMapVersionService.saveDraft. */
export interface FloorMapDraftSavePayload {
  name: string;
  canvasWidth: number;
  canvasHeight: number;
  orientation: FloorMapOrientation;
  backgroundId?: number | null;
  backgroundX?: number;
  backgroundY?: number;
  backgroundWidth?: number | null;
  backgroundHeight?: number | null;
  backgroundRotation?: number;
  backgroundOpacity?: number;
  backgroundVisible?: boolean;
  backgroundLocked?: boolean;
  calibration?: LayoutCalibration | null;
  unitsPerMeter?: number | null;
  blocks: FloorMapBlockDraft[];
  bindings: FloorMapBindingDraft[];
}

/** Stage 17.2: an imported warehouse map background image. */
export interface WarehouseMapBackground {
  id: number;
  warehouseId: number;
  originalFilename: string;
  storedFilename: string;
  relativePath: string;
  mimeType: string;
  fileSize: number;
  fileHash: string;
  pixelWidth: number | null;
  pixelHeight: number | null;
  createdAt: string;
  updatedAt: string;
}

export type LayoutVersionStatus = "PUBLISHED" | "ARCHIVED";

/** Stage 17.2: a historical snapshot of a layout, never mutated after insert. */
export interface WarehouseMapLayoutVersion {
  id: number;
  layoutId: number;
  versionNumber: number;
  status: LayoutVersionStatus;
  createdBy: string | null;
  createdAt: string;
  note: string | null;
  sourceVersionId: number | null;
  /** Stage 17.3: diff of this version vs. the layout that replaced it, stored at publish time. */
  diffSummary?: FloorMapDiffSummary | null;
}

export type ValidationSeverity = "ERROR" | "WARNING" | "INFO";

export interface LayoutValidationIssue {
  severity: ValidationSeverity;
  code: string;
  message: string;
  blockId?: number;
  locationId?: number;
  count?: number;
}

export interface PublishDraftResult {
  published: boolean;
  issues: LayoutValidationIssue[];
  layout: FloorMapLayout | null;
  /** Stage 17.3: diff of the outgoing PUBLISHED layout vs. the draft being promoted. Omitted when publish was blocked. */
  diffSummary?: FloorMapDiffSummary;
  highRisk?: PublishHighRiskFlags;
}

export interface GenerateFloorMapOptions {
  orientation?: FloorMapOrientation;
  /** Gap between aisle bands, in canvas units. */
  aisleGap?: number;
  /** Gap between rack blocks within an aisle, in canvas units. */
  zoneGap?: number;
  /** Width of one cell (one position column), in canvas units. */
  cellWidth?: number;
  /** Height of one cell (one level row), in canvas units. */
  cellHeight?: number;
  name?: string;
}

export interface FloorMapCell {
  locationId: number;
  locationCode: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  status: string;
  structureKind: "none" | "pillar" | "passage";
  totalQuantity: number;
  productCount: number;
  floorStatus: ServerFloorMapStatus;
  localRow: number;
  localColumn: number;
}

export interface FloorMapRackBlockView {
  block: FloorMapBlock;
  aisle: string;
  zone: number;
  cells: FloorMapCell[];
  stats: FloorMapStatistics;
}

export interface FloorMapStatistics {
  totalLocations: number;
  empty: number;
  occupied: number;
  disabled: number;
  counting: number;
  warning: number;
  /** occupied / totalLocations, 0 when there are no locations. */
  occupancyRate: number;
}

export interface FloorMapWarehouseRef {
  id: number;
  code: string;
  name: string;
}

export interface FloorMapOverviewData {
  warehouse: FloorMapWarehouseRef;
  layout: Omit<FloorMapLayout, "blocks" | "bindings"> | null;
  racks: FloorMapRackBlockView[];
  /** Non-rack blocks (passage/wall/door/column/label) for background rendering. */
  otherBlocks: FloorMapBlock[];
  stats: FloorMapStatistics;
}

export type FloorMapSearchMatchKind = "location_code" | "product";

export interface FloorMapSearchResult {
  locationId: number;
  locationCode: string;
  warehouseId: number;
  aisle: string;
  zone: number;
  matchKind: FloorMapSearchMatchKind;
  productId: number | null;
  reference: string | null;
  productName: string | null;
  barcode: string | null;
  quantity: number | null;
}

export interface FloorMapViewState {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export interface FloorMapBlockEditInput {
  id: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  label?: string | null;
  isLocked?: boolean;
}

export interface FloorMapEditOptions {
  /** Defaults to true (no real admin-role model in this app yet). */
  allowEdit?: boolean;
}

/** Stage 17.3: full point-in-time snapshot shape stored in version rows and used for diffing. */
export interface LayoutSnapshot {
  layout: Omit<FloorMapLayout, "blocks" | "bindings">;
  blocks: FloorMapBlock[];
  bindings: FloorMapBinding[];
}

/* ------------------------------------------------------------------ */
/* Stage 17.3: layout diff                                            */
/* ------------------------------------------------------------------ */

export const DiffChangeType = {
  BLOCK_ADDED: "BLOCK_ADDED",
  BLOCK_REMOVED: "BLOCK_REMOVED",
  BLOCK_MOVED: "BLOCK_MOVED",
  BLOCK_RESIZED: "BLOCK_RESIZED",
  BLOCK_ROTATED: "BLOCK_ROTATED",
  BLOCK_LOCK_CHANGED: "BLOCK_LOCK_CHANGED",
  BLOCK_LABEL_CHANGED: "BLOCK_LABEL_CHANGED",
  BLOCK_DIRECTION_CHANGED: "BLOCK_DIRECTION_CHANGED",
  BACKGROUND_CHANGED: "BACKGROUND_CHANGED",
  CALIBRATION_CHANGED: "CALIBRATION_CHANGED",
  BINDING_ADDED: "BINDING_ADDED",
  BINDING_REMOVED: "BINDING_REMOVED",
  BINDING_CHANGED: "BINDING_CHANGED",
} as const;
export type DiffChangeTypeValue = (typeof DiffChangeType)[keyof typeof DiffChangeType];

export type DiffSeverity = "LOW" | "MEDIUM" | "HIGH";

export interface FloorMapDiffChange {
  type: DiffChangeTypeValue;
  severity: DiffSeverity;
  entityKind: "block" | "binding" | "background" | "calibration";
  /** Stable identity for the changed entity: block key (entityKey/blockCode/id) or locationId for bindings. */
  key: string;
  blockId?: number | null;
  locationId?: number | null;
  label?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  /** Euclidean distance in canvas units, only present for BLOCK_MOVED. */
  distance?: number;
}

export interface FloorMapDiffMeta {
  layoutId?: number;
  versionId?: number;
  label?: string;
}

export interface FloorMapDiffResult {
  changes: FloorMapDiffChange[];
  fromMeta?: FloorMapDiffMeta;
  toMeta?: FloorMapDiffMeta;
}

export interface FloorMapDiffSummary {
  totalChanges: number;
  byType: Partial<Record<DiffChangeTypeValue, number>>;
  bySeverity: Record<DiffSeverity, number>;
  blocksAdded: number;
  blocksRemoved: number;
  blocksMoved: number;
  blocksResized: number;
  blocksRotated: number;
  bindingsAdded: number;
  bindingsRemoved: number;
  bindingsChanged: number;
  backgroundChanged: boolean;
  calibrationChanged: boolean;
}

/** Reference to either an archived version row or a live layout row (PUBLISHED/DRAFT). */
export interface DiffRef {
  versionId?: number;
  layoutId?: number;
}

/** Stage 17.3: high-risk publish flags surfaced to the UI publish-confirmation modal. */
export interface PublishHighRiskFlags {
  deletedBoundRacks: boolean;
  deletedBoundRacksCount: number;
  largeBindingMoves: boolean;
  largeBindingMovesCount: number;
  backgroundChanged: boolean;
  calibrationChangedMuch: boolean;
  deletedBlockRatioExceeded: boolean;
  deletedBlockRatio: number;
}

/* ------------------------------------------------------------------ */
/* Stage 17.3: batch edit                                             */
/* ------------------------------------------------------------------ */

/** A minimal geometric block shape accepted by the pure batch-edit functions. */
export interface BatchEditableBlock {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  metadata?: Record<string, unknown> | null;
}

/** Result of a batch-edit / auto-arrange computation — geometry only, never persisted directly. */
export interface BatchEditResult {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}

export interface ArrangeOptions {
  gap?: number;
  startX?: number;
  startY?: number;
  columns?: number;
}

/* ------------------------------------------------------------------ */
/* Stage 17.3: guides                                                 */
/* ------------------------------------------------------------------ */

export interface FloorMapGuideDraft {
  orientation: FloorMapOrientation;
  position: number;
  label?: string | null;
  isLocked?: boolean;
}

export interface FloorMapGuide {
  id: number;
  layoutId: number;
  orientation: FloorMapOrientation;
  position: number;
  label: string | null;
  isLocked: boolean;
  createdAt: string;
  updatedAt: string;
}

/* ------------------------------------------------------------------ */
/* Stage 17.3: export options / templates                             */
/* ------------------------------------------------------------------ */

export type ExportColorMode = "status" | "blockType" | "monochrome";

export interface FloorMapExportOptions {
  includeBackground?: boolean;
  source?: "PUBLISHED" | "DRAFT";
  includeLegend?: boolean;
  includeStats?: boolean;
  includeScale?: boolean;
  includeCodes?: boolean;
  colorMode?: ExportColorMode;
  title?: string | null;
}

export type PageSize = "A4" | "A3";
export type PageOrientation = "portrait" | "landscape";

export interface FloorMapExportPdfOptions extends FloorMapExportOptions {
  pageSize?: PageSize;
  pageOrientation?: PageOrientation;
  marginMm?: number;
  overlapMm?: number;
  tile?: boolean;
}

export interface FloorMapExportPngOptions extends FloorMapExportOptions {
  scale?: number;
  maxEdgePx?: number;
}

export type ExportTemplateKind =
  | "overview"
  | "staff"
  | "stocktake"
  | "empty"
  | "warning"
  | "custom";

export interface ExportTemplateDraft {
  warehouseId?: number | null;
  name: string;
  kind: ExportTemplateKind;
  settings: FloorMapExportOptions & Record<string, unknown>;
}

export interface ExportTemplate {
  id: number;
  warehouseId: number | null;
  name: string;
  kind: ExportTemplateKind;
  settings: FloorMapExportOptions & Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/* ------------------------------------------------------------------ */
/* Stage 17.3: backup / restore                                       */
/* ------------------------------------------------------------------ */

export interface BackupManifestBackgroundFile {
  relativePath: string;
  sha256: string;
  size: number;
}

export interface BackupManifest {
  schemaVersion: 1;
  appVersion: string;
  databaseSchemaVersion: string;
  createdAt: string;
  backgroundFiles: BackupManifestBackgroundFile[];
}

export interface CreateBackupResult {
  outputPath: string;
  manifest: BackupManifest;
  sizeBytes: number;
}

export interface RestoreBackupResult {
  restored: boolean;
  preRestoreBackupPath: string | null;
  manifest: BackupManifest;
}

export interface BackupRunRecord {
  id: number;
  backupPath: string;
  appVersion: string;
  schemaVersion: string;
  createdAt: string;
  createdBy: string | null;
}

/* ------------------------------------------------------------------ */
/* Stage 17.3: stocktake overlay layer                                */
/* ------------------------------------------------------------------ */

export type StocktakeLayerStatus =
  | "not_started"
  | "counting"
  | "completed"
  | "diff"
  | "review";

export interface FloorMapLayerStocktakeCell {
  locationId: number;
  status: StocktakeLayerStatus;
  stocktakeOrderId: number | null;
}

export interface FloorMapLayerStocktakeData {
  warehouseId: number;
  cells: FloorMapLayerStocktakeCell[];
}
