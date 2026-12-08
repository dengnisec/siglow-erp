import type { SqliteDatabase } from "../../db/connection.js";
import { WarehouseRepository } from "../../db/repositories/WarehouseRepository.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import { WarehouseMapService } from "../WarehouseMapService.js";
import type {
  WarehouseMapLocationDetail,
  WarehouseMapZoneView,
} from "../warehouseMapTypes.js";
import { computeFloorMapStatistics, resolveFloorMapStatus } from "./floorMapOccupancy.js";
import { WarehouseFloorMapGenerator } from "./WarehouseFloorMapGenerator.js";
import {
  FloorMapBlockType,
  type FloorMapBinding,
  type FloorMapBlock,
  type FloorMapBlockEditInput,
  type FloorMapCell,
  type FloorMapEditOptions,
  type FloorMapLayout,
  type FloorMapLayoutDraft,
  type FloorMapOverviewData,
  type FloorMapRackBlockView,
  type FloorMapSearchResult,
  type FloorMapStatistics,
  type FloorMapViewState,
  type GenerateFloorMapOptions,
  type PublishStatusValue,
  PublishStatus,
} from "./types.js";

const MIN_SCALE = 0.2;
const MAX_SCALE = 5;
const MAX_SEARCH_RESULTS = 50;

function nowIso(): string {
  return new Date().toISOString();
}

function escapeLike(value: string): string {
  return value.replace(/([\\%_])/g, "\\$1");
}

function normalizeQuery(raw: unknown): string | null {
  if (typeof raw !== "string") {
    throw new ValidationError("search query must be a string");
  }
  const normalized = raw.trim().replace(/\s+/g, " ");
  return normalized === "" ? null : normalized;
}

/**
 * Throws when editing is not permitted. There is no real admin-role model in
 * this app yet, so editing is allowed by default; callers (e.g. tests) can
 * pass allowEdit: false to simulate a permission gate.
 */
export function assertCanEditLayout(opts?: FloorMapEditOptions): void {
  if (opts?.allowEdit === false) {
    throw new ValidationError("Editing this layout is not permitted");
  }
}

export interface BlockRow {
  id: number;
  layout_id: number;
  block_type: string;
  entity_type: string | null;
  entity_key: string | null;
  block_code: string | null;
  label: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  z_index: number;
  metadata_json: string | null;
  is_locked: number;
  created_at: string;
  updated_at: string;
}

export interface BindingRow {
  id: number;
  layout_id: number;
  block_id: number;
  location_id: number;
  local_row: number;
  local_column: number;
  created_at: string;
}

export interface LayoutRow {
  id: number;
  warehouse_id: number;
  name: string;
  version: number;
  canvas_width: number;
  canvas_height: number;
  background_type: string;
  background_image_path: string | null;
  orientation: string;
  is_active: number;
  created_at: string;
  updated_at: string;
  publish_status: string;
  background_id: number | null;
  background_x: number;
  background_y: number;
  background_width: number | null;
  background_height: number | null;
  background_rotation: number;
  background_opacity: number;
  background_visible: number;
  background_locked: number;
  calibration_json: string | null;
  units_per_meter: number | null;
}

export interface LocationAggRow {
  id: number;
  location_code: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  status: string;
  structure_kind: string | null;
  total_quantity: number | null;
  product_count: number | null;
  is_counting: number;
}

function parseStructureKind(
  value: string | null | undefined,
): FloorMapCell["structureKind"] {
  if (value === "pillar" || value === "passage") return value;
  return "none";
}

export function mapCellRow(
  row: LocationAggRow,
  localRow: number,
  localColumn: number,
): FloorMapCell {
  const totalQuantity = Number(row.total_quantity ?? 0);
  const productCount = Number(row.product_count ?? 0);
  const structureKind = parseStructureKind(row.structure_kind);
  return {
    locationId: row.id,
    locationCode: row.location_code,
    aisle: row.aisle,
    zone: row.zone,
    level: row.level,
    position: row.position,
    status: row.status,
    structureKind,
    totalQuantity,
    productCount,
    floorStatus: resolveFloorMapStatus({
      status: row.status,
      totalQuantity,
      productCount,
      isCounting: row.is_counting === 1,
      structureKind,
    }),
    localRow,
    localColumn,
  };
}

export function mapBlockRow(row: BlockRow): FloorMapBlock {
  return {
    id: row.id,
    layoutId: row.layout_id,
    blockType: row.block_type as FloorMapBlock["blockType"],
    entityType: row.entity_type,
    entityKey: row.entity_key,
    blockCode: row.block_code,
    label: row.label,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    rotation: row.rotation,
    zIndex: row.z_index,
    isLocked: row.is_locked === 1,
    metadata: row.metadata_json ? (JSON.parse(row.metadata_json) as Record<string, unknown>) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapBindingRow(row: BindingRow): FloorMapBinding {
  return {
    id: row.id,
    layoutId: row.layout_id,
    blockId: row.block_id,
    locationId: row.location_id,
    localRow: row.local_row,
    localColumn: row.local_column,
    createdAt: row.created_at,
  };
}

export function mapLayoutRow(row: LayoutRow): Omit<FloorMapLayout, "blocks" | "bindings"> {
  return {
    id: row.id,
    warehouseId: row.warehouse_id,
    name: row.name,
    version: row.version,
    canvasWidth: row.canvas_width,
    canvasHeight: row.canvas_height,
    backgroundType: row.background_type as FloorMapLayout["backgroundType"],
    backgroundImagePath: row.background_image_path,
    orientation: row.orientation as FloorMapLayout["orientation"],
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishStatus: (row.publish_status as FloorMapLayout["publishStatus"]) ?? PublishStatus.PUBLISHED,
    backgroundId: row.background_id,
    backgroundX: row.background_x,
    backgroundY: row.background_y,
    backgroundWidth: row.background_width,
    backgroundHeight: row.background_height,
    backgroundRotation: row.background_rotation,
    backgroundOpacity: row.background_opacity,
    backgroundVisible: row.background_visible === 1,
    backgroundLocked: row.background_locked === 1,
    calibration: row.calibration_json
      ? (JSON.parse(row.calibration_json) as FloorMapLayout["calibration"])
      : null,
    unitsPerMeter: row.units_per_meter,
  };
}

/** Axis-aligned bounding rect after applying rotation (90/270 swap w/h). */
function effectiveRect(block: {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}): { x: number; y: number; width: number; height: number } {
  const swapped = block.rotation === 90 || block.rotation === 270;
  const width = swapped ? block.height : block.width;
  const height = swapped ? block.width : block.height;
  const x = block.x - (width - block.width) / 2;
  const y = block.y - (height - block.height) / 2;
  return { x, y, width, height };
}

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

const ALLOWED_ROTATIONS = new Set([0, 90, 180, 270]);

/**
 * Stage 17.1 warehouse floor overview service.
 * Reads/writes only warehouse_map_* tables — never touches locations,
 * product_locations, or inventory_transactions.
 */
export class WarehouseFloorMapService {
  private readonly warehouses: WarehouseRepository;
  private readonly generator: WarehouseFloorMapGenerator;
  private readonly mapService: WarehouseMapService;

  constructor(private readonly db: SqliteDatabase) {
    this.warehouses = new WarehouseRepository(db);
    this.generator = new WarehouseFloorMapGenerator(db);
    this.mapService = new WarehouseMapService(db);
  }

  getActiveLayout(warehouseId: number): FloorMapLayout | null {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);

    const layoutRow = this.db
      .prepare(
        `SELECT * FROM warehouse_map_layouts WHERE warehouse_id = ? AND publish_status = 'PUBLISHED'`,
      )
      .get(id) as LayoutRow | undefined;
    if (!layoutRow) return null;

    return this.loadFullLayout(layoutRow);
  }

  generatePreview(
    warehouseId: number,
    options: GenerateFloorMapOptions = {},
  ): FloorMapLayoutDraft {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);
    return this.generator.generatePreview(id, options);
  }

  saveLayout(warehouseId: number, payload: FloorMapLayoutDraft): FloorMapLayout {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);

    if (!payload || typeof payload !== "object") {
      throw new ValidationError("layout payload is required");
    }
    if (typeof payload.name !== "string" || payload.name.trim() === "") {
      throw new ValidationError("layout name is required");
    }
    if (!Array.isArray(payload.blocks) || !Array.isArray(payload.bindings)) {
      throw new ValidationError("layout blocks and bindings are required");
    }

    const entityKeys = new Set<string>();
    for (const block of payload.blocks) {
      if (block.entityKey) {
        if (entityKeys.has(block.entityKey)) {
          throw new ValidationError(
            `Duplicate block entityKey in payload: ${block.entityKey}`,
          );
        }
        entityKeys.add(block.entityKey);
      }
    }
    for (const binding of payload.bindings) {
      if (!entityKeys.has(binding.blockEntityKey)) {
        throw new ValidationError(
          `Binding references unknown block entityKey: ${binding.blockEntityKey}`,
        );
      }
    }
    this.assertNoRackOverlap(
      payload.blocks.filter((b) => b.blockType === FloorMapBlockType.RACK),
    );

    const ts = nowIso();

    const run = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE warehouse_map_layouts SET is_active = 0, publish_status = 'ARCHIVED', updated_at = ?
           WHERE warehouse_id = ? AND is_active = 1`,
        )
        .run(ts, id);

      const nextVersionRow = this.db
        .prepare(
          `SELECT COALESCE(MAX(version), 0) + 1 AS next_version
           FROM warehouse_map_layouts WHERE warehouse_id = ?`,
        )
        .get(id) as { next_version: number };

      const layoutResult = this.db
        .prepare(
          `INSERT INTO warehouse_map_layouts (
             warehouse_id, name, version, canvas_width, canvas_height,
             background_type, background_image_path, orientation,
             is_active, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          id,
          payload.name.trim(),
          nextVersionRow.next_version,
          payload.canvasWidth,
          payload.canvasHeight,
          payload.backgroundType,
          payload.backgroundImagePath,
          payload.orientation,
          ts,
          ts,
        );
      const layoutId = Number(layoutResult.lastInsertRowid);

      const entityKeyToBlockId = new Map<string, number>();
      const insertBlock = this.db.prepare(
        `INSERT INTO warehouse_map_blocks (
           layout_id, block_type, entity_type, entity_key, block_code, label,
           x, y, width, height, rotation, z_index, metadata_json, is_locked,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const block of payload.blocks) {
        const result = insertBlock.run(
          layoutId,
          block.blockType,
          block.entityType,
          block.entityKey,
          block.blockCode,
          block.label,
          block.x,
          block.y,
          block.width,
          block.height,
          block.rotation,
          block.zIndex,
          block.metadata ? JSON.stringify(block.metadata) : null,
          block.isLocked ? 1 : 0,
          ts,
          ts,
        );
        if (block.entityKey) {
          entityKeyToBlockId.set(block.entityKey, Number(result.lastInsertRowid));
        }
      }

      const insertBinding = this.db.prepare(
        `INSERT INTO warehouse_map_location_bindings (
           layout_id, block_id, location_id, local_row, local_column, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const seenLocations = new Set<number>();
      for (const binding of payload.bindings) {
        if (seenLocations.has(binding.locationId)) {
          throw new ValidationError(
            `Duplicate binding for location ${binding.locationId} in payload`,
          );
        }
        seenLocations.add(binding.locationId);
        const blockId = entityKeyToBlockId.get(binding.blockEntityKey);
        if (blockId === undefined) {
          throw new ValidationError(
            `Binding references unknown block entityKey: ${binding.blockEntityKey}`,
          );
        }
        insertBinding.run(
          layoutId,
          blockId,
          binding.locationId,
          binding.localRow,
          binding.localColumn,
          ts,
        );
      }

      return layoutId;
    });

    const layoutId = run();
    const layout = this.getActiveLayout(id);
    if (!layout || layout.id !== layoutId) {
      throw new Error("Failed to read layout after save");
    }
    return layout;
  }

  deleteLayout(layoutId: number): { deleted: boolean } {
    const id = validatePositiveInt("layoutId", layoutId);
    const existing = this.db
      .prepare(`SELECT id FROM warehouse_map_layouts WHERE id = ?`)
      .get(id);
    if (!existing) {
      return { deleted: false };
    }
    // ON DELETE CASCADE removes warehouse_map_blocks / warehouse_map_location_bindings.
    // locations / product_locations are never touched.
    this.db.prepare(`DELETE FROM warehouse_map_layouts WHERE id = ?`).run(id);
    return { deleted: true };
  }

  /** Browse mode: reads the PUBLISHED layout only, never a DRAFT. */
  getOverviewData(warehouseId: number): FloorMapOverviewData {
    return this.buildOverviewData(warehouseId, PublishStatus.PUBLISHED);
  }

  /** Edit mode: reads the DRAFT layout only, never affects PUBLISHED data. */
  getDraftOverview(warehouseId: number): FloorMapOverviewData {
    return this.buildOverviewData(warehouseId, PublishStatus.DRAFT);
  }

  /**
   * Recomputes cell view data for a specific set of location ids without a
   * full overview reload — used by the UI for partial refresh after an
   * inventory-affecting operation elsewhere in the app.
   */
  invalidateLocations(locationIds: number[]): FloorMapCell[] {
    if (!Array.isArray(locationIds) || locationIds.length === 0) return [];
    const ids = locationIds.map((v) => validatePositiveInt("locationIds[]", v));
    const placeholders = ids.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT
           l.id, l.location_code, l.aisle, l.zone, l.level, l.position, l.status,
           l.structure_kind,
           COALESCE(SUM(pl.quantity), 0) AS total_quantity,
           COUNT(DISTINCT pl.product_id) AS product_count,
           EXISTS (
             SELECT 1 FROM stocktake_items si
             INNER JOIN stocktake_orders so ON so.id = si.stocktake_order_id
             WHERE si.location_id = l.id AND so.status = 'counting'
           ) AS is_counting,
           (SELECT b.local_row FROM warehouse_map_location_bindings b WHERE b.location_id = l.id LIMIT 1) AS local_row,
           (SELECT b.local_column FROM warehouse_map_location_bindings b WHERE b.location_id = l.id LIMIT 1) AS local_column
         FROM locations l
         LEFT JOIN product_locations pl ON pl.location_id = l.id
         WHERE l.id IN (${placeholders})
         GROUP BY l.id, l.location_code, l.aisle, l.zone, l.level, l.position, l.status, l.structure_kind`,
      )
      .all(...ids) as Array<LocationAggRow & { local_row: number | null; local_column: number | null }>;

    return rows.map((row) => mapCellRow(row, row.local_row ?? 0, row.local_column ?? 0));
  }

  private buildOverviewData(
    warehouseId: number,
    status: PublishStatusValue,
  ): FloorMapOverviewData {
    const id = validatePositiveInt("warehouseId", warehouseId);
    const warehouse = this.requireWarehouse(id);

    const cellRows = this.loadLocationAggregates(id);
    const cellByLocationId = new Map(cellRows.map((row) => [row.id, row]));

    const layoutRow = this.db
      .prepare(
        `SELECT * FROM warehouse_map_layouts WHERE warehouse_id = ? AND publish_status = ?`,
      )
      .get(id, status) as LayoutRow | undefined;

    const racks: FloorMapRackBlockView[] = [];
    const otherBlocks: FloorMapBlock[] = [];
    let layout: Omit<FloorMapLayout, "blocks" | "bindings"> | null = null;

    if (layoutRow) {
      layout = mapLayoutRow(layoutRow);
      const blockRows = this.db
        .prepare(`SELECT * FROM warehouse_map_blocks WHERE layout_id = ?`)
        .all(layoutRow.id) as BlockRow[];
      const bindingRows = this.db
        .prepare(
          `SELECT * FROM warehouse_map_location_bindings WHERE layout_id = ?`,
        )
        .all(layoutRow.id) as BindingRow[];

      const bindingsByBlockId = new Map<number, BindingRow[]>();
      for (const binding of bindingRows) {
        const list = bindingsByBlockId.get(binding.block_id) ?? [];
        list.push(binding);
        bindingsByBlockId.set(binding.block_id, list);
      }

      for (const blockRow of blockRows) {
        const block = mapBlockRow(blockRow);
        if (block.blockType !== FloorMapBlockType.RACK) {
          otherBlocks.push(block);
          continue;
        }
        const meta = (block.metadata ?? {}) as { aisle?: string; zone?: number };
        const bindings = bindingsByBlockId.get(block.id) ?? [];
        const cells: FloorMapCell[] = [];
        for (const binding of bindings) {
          const aggRow = cellByLocationId.get(binding.location_id);
          if (!aggRow) continue; // location removed since layout was saved
          cells.push(mapCellRow(aggRow, binding.local_row, binding.local_column));
        }
        cells.sort((a, b) =>
          a.localRow !== b.localRow
            ? b.localRow - a.localRow
            : a.localColumn - b.localColumn,
        );
        racks.push({
          block,
          aisle: meta.aisle ?? "",
          zone: meta.zone ?? 0,
          cells,
          stats: computeFloorMapStatistics(cells.map((c) => c.floorStatus)),
        });
      }
    }

    const stats = computeFloorMapStatistics(
      cellRows.map((row) =>
        resolveFloorMapStatus({
          status: row.status,
          totalQuantity: Number(row.total_quantity ?? 0),
          productCount: Number(row.product_count ?? 0),
          isCounting: row.is_counting === 1,
          structureKind: row.structure_kind,
        }),
      ),
    );

    return { warehouse, layout, racks, otherBlocks, stats };
  }

  getStatistics(warehouseId: number): FloorMapStatistics {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);
    const rows = this.loadLocationAggregates(id);
    return computeFloorMapStatistics(
      rows.map((row) =>
        resolveFloorMapStatus({
          status: row.status,
          totalQuantity: Number(row.total_quantity ?? 0),
          productCount: Number(row.product_count ?? 0),
          isCounting: row.is_counting === 1,
          structureKind: row.structure_kind,
        }),
      ),
    );
  }

  search(warehouseId: number | null, rawQuery: unknown): FloorMapSearchResult[] {
    const query = normalizeQuery(rawQuery);
    if (query === null) return [];
    if (warehouseId !== null) {
      validatePositiveInt("warehouseId", warehouseId);
    }

    const results: FloorMapSearchResult[] = [];
    const seenLocationIds = new Set<number>();

    const likePrefix = `${escapeLike(query)}%`;
    const warehouseFilter = warehouseId !== null ? "AND l.warehouse_id = ?" : "";
    const locationArgs: unknown[] = [likePrefix];
    if (warehouseId !== null) locationArgs.push(warehouseId);

    const locationRows = this.db
      .prepare(
        `SELECT l.id, l.location_code, l.warehouse_id, l.aisle, l.zone
         FROM locations l
         WHERE l.location_code LIKE ? ESCAPE '\\' ${warehouseFilter}
         ORDER BY l.location_code
         LIMIT ${MAX_SEARCH_RESULTS}`,
      )
      .all(...locationArgs) as Array<{
      id: number;
      location_code: string;
      warehouse_id: number;
      aisle: string;
      zone: number;
    }>;

    for (const row of locationRows) {
      if (seenLocationIds.has(row.id)) continue;
      seenLocationIds.add(row.id);
      results.push({
        locationId: row.id,
        locationCode: row.location_code,
        warehouseId: row.warehouse_id,
        aisle: row.aisle,
        zone: row.zone,
        matchKind: "location_code",
        productId: null,
        reference: null,
        productName: null,
        barcode: null,
        quantity: null,
      });
    }

    // Products: reference/barcode exact (leading-zero-safe TEXT compare, no
    // numeric coercion), name prefix/contains.
    const likeContains = `%${escapeLike(query)}%`;
    const productRows = this.db
      .prepare(
        `SELECT id, reference, barcode, name FROM products
         WHERE reference = ?
            OR (barcode IS NOT NULL AND barcode = ?)
            OR name LIKE ? ESCAPE '\\' COLLATE NOCASE
         LIMIT ${MAX_SEARCH_RESULTS}`,
      )
      .all(query, query, likeContains) as Array<{
      id: number;
      reference: string;
      barcode: string | null;
      name: string;
    }>;

    if (productRows.length > 0) {
      const productIds = productRows.map((p) => p.id);
      const placeholders = productIds.map(() => "?").join(", ");
      const locArgs: unknown[] = [...productIds];
      let locFilter = "";
      if (warehouseId !== null) {
        locFilter = "AND l.warehouse_id = ?";
        locArgs.push(warehouseId);
      }
      const productLocationRows = this.db
        .prepare(
          `SELECT
             pl.product_id AS product_id,
             l.id AS location_id,
             l.location_code AS location_code,
             l.warehouse_id AS warehouse_id,
             l.aisle AS aisle,
             l.zone AS zone,
             COALESCE(SUM(pl.quantity), 0) AS quantity
           FROM product_locations pl
           INNER JOIN locations l ON l.id = pl.location_id
           WHERE pl.product_id IN (${placeholders}) ${locFilter}
           GROUP BY pl.product_id, l.id, l.location_code, l.warehouse_id, l.aisle, l.zone`,
        )
        .all(...locArgs) as Array<{
        product_id: number;
        location_id: number;
        location_code: string;
        warehouse_id: number;
        aisle: string;
        zone: number;
        quantity: number;
      }>;

      const productById = new Map(productRows.map((p) => [p.id, p]));
      for (const row of productLocationRows) {
        if (seenLocationIds.has(row.location_id)) continue;
        seenLocationIds.add(row.location_id);
        const product = productById.get(row.product_id);
        results.push({
          locationId: row.location_id,
          locationCode: row.location_code,
          warehouseId: row.warehouse_id,
          aisle: row.aisle,
          zone: row.zone,
          matchKind: "product",
          productId: row.product_id,
          reference: product?.reference ?? null,
          productName: product?.name ?? null,
          barcode: product?.barcode ?? null,
          quantity: Number(row.quantity),
        });
      }
    }

    return results.slice(0, MAX_SEARCH_RESULTS);
  }

  getRackDetail(
    warehouseId: number,
    aisle: string,
    zone: number,
  ): WarehouseMapZoneView {
    return this.mapService.getZoneView(warehouseId, aisle, zone);
  }

  getLocationDetails(locationId: number): WarehouseMapLocationDetail {
    return this.mapService.getLocationDetail(locationId);
  }

  getViewState(warehouseId: number): FloorMapViewState {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);
    const row = this.db
      .prepare(
        `SELECT scale, offset_x, offset_y FROM warehouse_map_view_state WHERE warehouse_id = ?`,
      )
      .get(id) as { scale: number; offset_x: number; offset_y: number } | undefined;
    if (!row) {
      return { scale: 1, offsetX: 0, offsetY: 0 };
    }
    return { scale: row.scale, offsetX: row.offset_x, offsetY: row.offset_y };
  }

  setViewState(warehouseId: number, state: FloorMapViewState): FloorMapViewState {
    const id = validatePositiveInt("warehouseId", warehouseId);
    this.requireWarehouse(id);

    if (
      typeof state?.scale !== "number" ||
      !Number.isFinite(state.scale) ||
      state.scale < MIN_SCALE ||
      state.scale > MAX_SCALE
    ) {
      throw new ValidationError(
        `scale must be a number between ${MIN_SCALE} and ${MAX_SCALE}`,
      );
    }
    if (
      typeof state.offsetX !== "number" ||
      !Number.isFinite(state.offsetX) ||
      typeof state.offsetY !== "number" ||
      !Number.isFinite(state.offsetY)
    ) {
      throw new ValidationError("offsetX and offsetY must be finite numbers");
    }

    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO warehouse_map_view_state (warehouse_id, scale, offset_x, offset_y, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(warehouse_id) DO UPDATE SET
           scale = excluded.scale,
           offset_x = excluded.offset_x,
           offset_y = excluded.offset_y,
           updated_at = excluded.updated_at`,
      )
      .run(id, state.scale, state.offsetX, state.offsetY, ts);

    return { scale: state.scale, offsetX: state.offsetX, offsetY: state.offsetY };
  }

  saveEditedBlocks(
    layoutId: number,
    edits: FloorMapBlockEditInput[],
    opts?: FloorMapEditOptions,
  ): FloorMapBlock[] {
    assertCanEditLayout(opts);
    const id = validatePositiveInt("layoutId", layoutId);

    if (!Array.isArray(edits)) {
      throw new ValidationError("blocks must be an array");
    }

    const existingRows = this.db
      .prepare(`SELECT * FROM warehouse_map_blocks WHERE layout_id = ?`)
      .all(id) as BlockRow[];
    if (existingRows.length === 0) {
      const layoutExists = this.db
        .prepare(`SELECT id FROM warehouse_map_layouts WHERE id = ?`)
        .get(id);
      if (!layoutExists) {
        throw new NotFoundError(`Layout not found: ${id}`);
      }
    }
    const existingById = new Map(existingRows.map((r) => [r.id, r]));

    const editsById = new Map<number, FloorMapBlockEditInput>();
    for (const edit of edits) {
      const blockId = validatePositiveInt("blocks[].id", edit.id);
      if (!existingById.has(blockId)) {
        throw new NotFoundError(`Block not found in layout ${id}: ${blockId}`);
      }
      if (edit.rotation !== undefined && !ALLOWED_ROTATIONS.has(edit.rotation)) {
        throw new ValidationError("rotation must be one of 0, 90, 180, 270");
      }
      if (
        (edit.width !== undefined && edit.width <= 0) ||
        (edit.height !== undefined && edit.height <= 0)
      ) {
        throw new ValidationError("width and height must be > 0");
      }
      if (edit.isLocked !== undefined && existingById.get(blockId)?.is_locked === 1) {
        // Locked blocks may still be unlocked explicitly; allow that, but
        // reject other geometry edits while locked.
      }
      editsById.set(blockId, edit);
    }

    // Build the post-edit rect list for rack blocks and reject overlaps.
    const rackRects: Array<{
      id: number;
      x: number;
      y: number;
      width: number;
      height: number;
      rotation: number;
    }> = [];
    for (const row of existingRows) {
      if (row.block_type !== FloorMapBlockType.RACK) continue;
      if (row.is_locked === 1 && editsById.has(row.id)) {
        const edit = editsById.get(row.id)!;
        const movesGeometry =
          edit.x !== undefined ||
          edit.y !== undefined ||
          edit.width !== undefined ||
          edit.height !== undefined ||
          edit.rotation !== undefined;
        if (movesGeometry) {
          throw new ValidationError(`Block ${row.id} is locked`);
        }
      }
      const edit = editsById.get(row.id);
      rackRects.push({
        id: row.id,
        x: edit?.x ?? row.x,
        y: edit?.y ?? row.y,
        width: edit?.width ?? row.width,
        height: edit?.height ?? row.height,
        rotation: edit?.rotation ?? row.rotation,
      });
    }
    this.assertNoRackOverlap(rackRects);

    const ts = nowIso();
    const run = this.db.transaction(() => {
      for (const [blockId, edit] of editsById) {
        const row = existingById.get(blockId)!;
        this.db
          .prepare(
            `UPDATE warehouse_map_blocks SET
               x = ?, y = ?, width = ?, height = ?, rotation = ?,
               label = ?, is_locked = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            edit.x ?? row.x,
            edit.y ?? row.y,
            edit.width ?? row.width,
            edit.height ?? row.height,
            edit.rotation ?? row.rotation,
            edit.label !== undefined ? edit.label : row.label,
            edit.isLocked !== undefined ? (edit.isLocked ? 1 : 0) : row.is_locked,
            ts,
            blockId,
          );
      }
    });
    run();

    const updatedRows = this.db
      .prepare(`SELECT * FROM warehouse_map_blocks WHERE layout_id = ? ORDER BY z_index, id`)
      .all(id) as BlockRow[];
    return updatedRows.map(mapBlockRow);
  }

  private assertNoRackOverlap(
    blocks: Array<{
      id?: number;
      x: number;
      y: number;
      width: number;
      height: number;
      rotation: number;
    }>,
  ): void {
    const rects = blocks.map((b) => ({ id: b.id, ...effectiveRect(b) }));
    for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        if (rectsOverlap(rects[i]!, rects[j]!)) {
          throw new ValidationError(
            `Rack blocks overlap (ids ${rects[i]!.id ?? "?"} and ${rects[j]!.id ?? "?"})`,
          );
        }
      }
    }
  }

  private loadFullLayout(layoutRow: LayoutRow): FloorMapLayout {
    const blockRows = this.db
      .prepare(`SELECT * FROM warehouse_map_blocks WHERE layout_id = ? ORDER BY z_index, id`)
      .all(layoutRow.id) as BlockRow[];
    const bindingRows = this.db
      .prepare(`SELECT * FROM warehouse_map_location_bindings WHERE layout_id = ?`)
      .all(layoutRow.id) as BindingRow[];
    return {
      ...mapLayoutRow(layoutRow),
      blocks: blockRows.map(mapBlockRow),
      bindings: bindingRows.map(mapBindingRow),
    };
  }

  private loadLocationAggregates(warehouseId: number): LocationAggRow[] {
    return this.db
      .prepare(
        `SELECT
           l.id,
           l.location_code,
           l.aisle,
           l.zone,
           l.level,
           l.position,
           l.status,
           l.structure_kind,
           COALESCE(SUM(pl.quantity), 0) AS total_quantity,
           COUNT(DISTINCT pl.product_id) AS product_count,
           EXISTS (
             SELECT 1 FROM stocktake_items si
             INNER JOIN stocktake_orders so ON so.id = si.stocktake_order_id
             WHERE si.location_id = l.id AND so.status = 'counting'
           ) AS is_counting
         FROM locations l
         LEFT JOIN product_locations pl ON pl.location_id = l.id
         WHERE l.warehouse_id = ?
         GROUP BY l.id, l.location_code, l.aisle, l.zone, l.level, l.position, l.status, l.structure_kind`,
      )
      .all(warehouseId) as LocationAggRow[];
  }

  private requireWarehouse(warehouseId: number): { id: number; code: string; name: string } {
    const warehouse = this.warehouses.findById(warehouseId);
    if (!warehouse) {
      throw new NotFoundError(`Warehouse not found: ${warehouseId}`);
    }
    return { id: warehouse.id, code: warehouse.code, name: warehouse.name };
  }
}
