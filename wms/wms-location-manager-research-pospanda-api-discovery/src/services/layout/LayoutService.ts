import type { SqliteDatabase } from "../../db/connection.js";
import { buildLocationCode } from "../../db/locationCode.js";
import { LocationRepository } from "../../db/repositories/LocationRepository.js";
import { ProductLocationRepository } from "../../db/repositories/ProductLocationRepository.js";
import { ProductRepository } from "../../db/repositories/ProductRepository.js";
import { ShelfTemplateRepository } from "../../db/repositories/ShelfTemplateRepository.js";
import { WarehouseAisleRepository } from "../../db/repositories/WarehouseAisleRepository.js";
import { WarehouseRepository } from "../../db/repositories/WarehouseRepository.js";
import type { Location, LocationStatus, LocationStructureKind } from "../../db/types.js";
import {
  normalizeAisle,
  normalizeWarehouseCode,
  validateLocationStatus,
  validatePositiveInt,
  ValidationError,
} from "../../db/validation.js";
import { expandAisleRange } from "../aisleSequence.js";
import { InventoryService } from "../inventory/InventoryService.js";
import { LocationGenerationService } from "../LocationGenerationService.js";
import type { GenerateLocationsInput } from "../locationGenerationTypes.js";
import {
  countAssociationsInAisle,
  getProtectedLocationIds,
} from "./locationProtection.js";
import type {
  LayoutAisleNode,
  LayoutAisleRenameInput,
  LayoutClearAssociationsResult,
  LayoutDeleteLocationsInput,
  LayoutGeneratePreview,
  LayoutLocationRow,
  LayoutPreviewItem,
  LayoutPreviewResult,
  LayoutPreviewSummary,
  LayoutStatusChangeInput,
  LayoutStructure,
  LayoutStructureByIdsInput,
  LayoutStructureRangeInput,
  LayoutWarehouseSummary,
} from "./layoutTypes.js";

function parseStructureKind(value: unknown): LocationStructureKind {
  if (value === "pillar" || value === "passage" || value === "none") {
    return value;
  }
  throw new ValidationError("INVALID_STRUCTURE_KIND");
}

function assertInclusiveRange(
  label: string,
  start: number,
  end: number,
): void {
  validatePositiveInt(`${label}Start`, start);
  validatePositiveInt(`${label}End`, end);
  if (end < start) {
    throw new ValidationError(`${label.toUpperCase()}_RANGE_INVALID`);
  }
}

function emptySummary(): LayoutPreviewSummary {
  return { create: 0, update: 0, delete: 0, skip: 0, block: 0 };
}

function tally(items: LayoutPreviewItem[]): LayoutPreviewSummary {
  const summary = emptySummary();
  for (const item of items) {
    summary[item.kind] += 1;
  }
  return summary;
}

/**
 * Warehouse structure designer service.
 * All mutating operations expose preview → commit. Never rewrite protected location_code.
 */
export class LayoutService {
  private readonly warehouses: WarehouseRepository;
  private readonly locations: LocationRepository;
  private readonly aisles: WarehouseAisleRepository;
  private readonly templates: ShelfTemplateRepository;
  private readonly generation: LocationGenerationService;
  private readonly productLocations: ProductLocationRepository;
  private readonly products: ProductRepository;
  private readonly inventory: InventoryService;

  constructor(private readonly db: SqliteDatabase) {
    this.warehouses = new WarehouseRepository(db);
    this.locations = new LocationRepository(db);
    this.aisles = new WarehouseAisleRepository(db);
    this.templates = new ShelfTemplateRepository(db);
    this.generation = new LocationGenerationService(db);
    this.productLocations = new ProductLocationRepository(db);
    this.products = new ProductRepository(db);
    this.inventory = new InventoryService(db);
  }

  listWarehouses(): LayoutWarehouseSummary[] {
    return this.warehouses.listAll().map((wh) => {
      const aisleCount = this.aisles.listByWarehouse(wh.id).length;
      const locationCount = this.warehouses.countLocations(wh.id);
      return {
        id: wh.id,
        code: wh.code,
        name: wh.name,
        remark: wh.remark,
        aisleCount,
        locationCount,
      };
    });
  }

  createWarehouse(input: {
    code: string;
    name: string;
    remark?: string | null;
  }): LayoutWarehouseSummary {
    const created = this.warehouses.create(input);
    return {
      id: created.id,
      code: created.code,
      name: created.name,
      remark: created.remark,
      aisleCount: 0,
      locationCount: 0,
    };
  }

  updateWarehouse(
    id: number,
    input: { code?: string; name?: string; remark?: string | null },
  ): LayoutWarehouseSummary {
    const updated = this.warehouses.update(id, input);
    const aisleCount = this.aisles.listByWarehouse(id).length;
    return {
      id: updated.id,
      code: updated.code,
      name: updated.name,
      remark: updated.remark,
      aisleCount,
      locationCount: this.warehouses.countLocations(id),
    };
  }

  /**
   * Delete warehouse only when it has no protected locations.
   * Empty warehouses / unprotected-only locations may be removed after preview.
   */
  previewDeleteWarehouse(warehouseId: number): LayoutPreviewResult {
    const wh = this.requireWarehouse(warehouseId);
    const locs = this.locations.listByWarehouse(warehouseId);
    const protectedIds = getProtectedLocationIds(
      this.db,
      locs.map((l) => l.id),
    );
    const items: LayoutPreviewItem[] = [];
    if (protectedIds.size > 0) {
      items.push({
        kind: "block",
        message: `Warehouse ${wh.code} has ${protectedIds.size} protected location(s)`,
      });
    } else if (locs.length === 0) {
      items.push({
        kind: "delete",
        message: `Delete empty warehouse ${wh.code}`,
      });
    } else {
      items.push({
        kind: "delete",
        message: `Delete warehouse ${wh.code} and ${locs.length} unprotected location(s)`,
      });
      const historyHint = this.countWarehouseHistoryDeps(
        warehouseId,
        locs.map((l) => l.id),
      );
      if (historyHint > 0) {
        items.push({
          kind: "delete",
          message: `Also remove ${historyHint} related ledger/order/stocktake row(s)`,
        });
      }
    }
    const summary = tally(items);
    return {
      summary,
      items,
      canCommit: summary.block === 0 && summary.delete > 0,
    };
  }

  commitDeleteWarehouse(warehouseId: number): void {
    const preview = this.previewDeleteWarehouse(warehouseId);
    if (!preview.canCommit) {
      throw new ValidationError("WAREHOUSE_DELETE_BLOCKED");
    }
    this.warehouses.deleteById(warehouseId);
  }

  getStructure(warehouseId: number, aisleFilter?: string): LayoutStructure {
    const wh = this.requireWarehouse(warehouseId);
    this.syncAislesFromLocations(warehouseId);
    const aisleRows = this.aisles.listByWarehouse(warehouseId);
    const aisles: LayoutAisleNode[] = aisleRows.map((row) => {
      const stats = countAssociationsInAisle(this.db, warehouseId, row.aisle);
      return {
        aisle: row.aisle,
        sortOrder: row.sort_order,
        locationCount: stats.locationCount,
        protectedCount: stats.protectedCount,
        canDelete: stats.locationCount === 0,
        canRename: stats.protectedCount === 0,
      };
    });

    const filter = aisleFilter ? normalizeAisle(aisleFilter) : null;
    const locationRows = this.locations
      .listByWarehouse(warehouseId)
      .filter((l) => (filter ? l.aisle === filter : true));
    const protectedIds = getProtectedLocationIds(
      this.db,
      locationRows.map((l) => l.id),
    );
    const qtyMap = this.loadQuantities(locationRows.map((l) => l.id));

    const locations: LayoutLocationRow[] = locationRows.map((l) => ({
      id: l.id,
      locationCode: l.location_code,
      aisle: l.aisle,
      zone: l.zone,
      level: l.level,
      position: l.position,
      status: l.status,
      structureKind: l.structure_kind,
      isProtected: protectedIds.has(l.id),
      totalQuantity: qtyMap.get(l.id) ?? 0,
    }));

    return {
      warehouse: {
        id: wh.id,
        code: wh.code,
        name: wh.name,
        remark: wh.remark,
        aisleCount: aisles.length,
        locationCount: this.warehouses.countLocations(warehouseId),
      },
      aisles,
      locations,
    };
  }

  createAisle(warehouseId: number, aisle: string): LayoutAisleNode {
    this.requireWarehouse(warehouseId);
    const created = this.aisles.create(warehouseId, aisle);
    return {
      aisle: created.aisle,
      sortOrder: created.sort_order,
      locationCount: 0,
      protectedCount: 0,
      canDelete: true,
      canRename: true,
    };
  }

  previewRenameAisle(input: LayoutAisleRenameInput): LayoutPreviewResult {
    this.requireWarehouse(input.warehouseId);
    const from = normalizeAisle(input.fromAisle);
    const to = normalizeAisle(input.toAisle);
    const stats = countAssociationsInAisle(this.db, input.warehouseId, from);
    const items: LayoutPreviewItem[] = [];
    if (!this.aisles.find(input.warehouseId, from)) {
      items.push({ kind: "block", message: `Aisle not found: ${from}` });
    } else if (stats.protectedCount > 0) {
      items.push({
        kind: "block",
        message: `Cannot rename aisle ${from}: ${stats.protectedCount} protected location(s). Prefer deactivate + create new aisle.`,
        aisle: from,
      });
    } else if (this.aisles.find(input.warehouseId, to) && from !== to) {
      items.push({ kind: "block", message: `Target aisle exists: ${to}` });
    } else {
      items.push({
        kind: "update",
        message: `Rename aisle ${from} → ${to} (${stats.locationCount} location codes will be regenerated)`,
        aisle: from,
      });
    }
    const summary = tally(items);
    return {
      summary,
      items,
      canCommit: summary.block === 0 && summary.update > 0,
    };
  }

  commitRenameAisle(input: LayoutAisleRenameInput): void {
    const preview = this.previewRenameAisle(input);
    if (!preview.canCommit) {
      throw new ValidationError("AISLE_RENAME_BLOCKED");
    }
    const from = normalizeAisle(input.fromAisle);
    const to = normalizeAisle(input.toAisle);
    const run = this.db.transaction(() => {
      const locs = this.locations
        .listByWarehouse(input.warehouseId)
        .filter((l) => l.aisle === from);
      // Double-check protection inside transaction
      const protectedIds = getProtectedLocationIds(
        this.db,
        locs.map((l) => l.id),
      );
      if (protectedIds.size > 0) {
        throw new ValidationError("AISLE_RENAME_BLOCKED");
      }
      for (const loc of locs) {
        this.locations.update(loc.id, { aisle: to });
      }
      this.aisles.rename(input.warehouseId, from, to);
    });
    run();
  }

  previewDeleteAisle(
    warehouseId: number,
    aisle: string,
  ): LayoutPreviewResult {
    this.requireWarehouse(warehouseId);
    const normalized = normalizeAisle(aisle);
    const stats = countAssociationsInAisle(this.db, warehouseId, normalized);
    const items: LayoutPreviewItem[] = [];
    if (!this.aisles.find(warehouseId, normalized) && stats.locationCount === 0) {
      items.push({ kind: "block", message: `Aisle not found: ${normalized}` });
    } else if (stats.locationCount > 0) {
      items.push({
        kind: "block",
        message: `Aisle ${normalized} still has ${stats.locationCount} location(s). Delete or deactivate locations first.`,
        aisle: normalized,
      });
    } else {
      items.push({
        kind: "delete",
        message: `Delete empty aisle ${normalized}`,
        aisle: normalized,
      });
    }
    const summary = tally(items);
    return {
      summary,
      items,
      canCommit: summary.block === 0 && summary.delete > 0,
    };
  }

  commitDeleteAisle(warehouseId: number, aisle: string): void {
    const preview = this.previewDeleteAisle(warehouseId, aisle);
    if (!preview.canCommit) {
      throw new ValidationError("AISLE_DELETE_BLOCKED");
    }
    this.aisles.delete(warehouseId, aisle);
  }

  reorderAisles(warehouseId: number, aisleOrder: string[]): void {
    this.requireWarehouse(warehouseId);
    this.aisles.reorder(warehouseId, aisleOrder);
  }

  previewGenerate(input: GenerateLocationsInput): LayoutGeneratePreview {
    const plan = this.generation.plan(input);
    const existing = this.loadExistingCoordKeys(
      input.warehouseId,
      plan.aisles,
      input.zoneStart,
      input.zoneEnd,
    );
    const items: LayoutPreviewItem[] = [];
    let willCreate = 0;
    let willSkip = 0;
    const sampleCodes: string[] = [];

    for (const aisle of plan.aisles) {
      for (let z = input.zoneStart; z <= input.zoneEnd; z += 1) {
        for (let level = input.levelStart; level <= input.levelEnd; level += 1) {
          for (
            let position = input.positionStart;
            position <= input.positionEnd;
            position += 1
          ) {
            const key = `${aisle}|${z}|${level}|${position}`;
            const code = buildLocationCode(aisle, z, level, position);
            if (existing.has(key)) {
              willSkip += 1;
              items.push({
                kind: "skip",
                message: `Exists: ${code}`,
                locationCode: code,
                aisle,
              });
            } else {
              willCreate += 1;
              items.push({
                kind: "create",
                message: `Create: ${code}`,
                locationCode: code,
                aisle,
              });
              if (sampleCodes.length < 20) sampleCodes.push(code);
            }
          }
        }
      }
    }

    // Cap items returned for huge plans (summary still exact)
    const capped =
      items.length > 500
        ? [
            ...items.filter((i) => i.kind === "create").slice(0, 250),
            ...items.filter((i) => i.kind === "skip").slice(0, 250),
            {
              kind: "skip" as const,
              message: `… ${items.length - 500} more changes omitted from detail list`,
            },
          ]
        : items;

    const summary = {
      create: willCreate,
      update: 0,
      delete: 0,
      skip: willSkip,
      block: 0,
    };

    return {
      summary,
      items: capped,
      canCommit: willCreate > 0,
      plannedCount: plan.plannedCount,
      willCreate,
      willSkip,
      sampleCodes,
    };
  }

  commitGenerate(input: GenerateLocationsInput): {
    created: number;
    skipped: number;
  } {
    const preview = this.previewGenerate(input);
    if (!preview.canCommit) {
      throw new ValidationError("NOTHING_TO_GENERATE");
    }
    const plan = this.generation.plan(input);
    for (const aisle of plan.aisles) {
      this.aisles.ensure(input.warehouseId, aisle);
    }
    const result = this.generation.generate(input);
    return {
      created: result.createdCount,
      skipped: result.skippedCount,
    };
  }

  previewStatusChange(input: LayoutStatusChangeInput): LayoutPreviewResult {
    this.requireWarehouse(input.warehouseId);
    const status = validateLocationStatus(input.status) as LocationStatus;
    const ids = uniquePositiveIds(input.locationIds);
    const items: LayoutPreviewItem[] = [];
    for (const id of ids) {
      const loc = this.locations.findById(id);
      if (!loc || loc.warehouse_id !== input.warehouseId) {
        items.push({
          kind: "block",
          message: `Location not found in warehouse: ${id}`,
          locationId: id,
        });
        continue;
      }
      if (loc.status === status) {
        items.push({
          kind: "skip",
          message: `${loc.location_code} already ${status}`,
          locationId: id,
          locationCode: loc.location_code,
        });
      } else {
        items.push({
          kind: "update",
          message: `${loc.location_code}: ${loc.status} → ${status}`,
          locationId: id,
          locationCode: loc.location_code,
        });
      }
    }
    const summary = tally(items);
    return {
      summary,
      items,
      canCommit: summary.block === 0 && summary.update > 0,
    };
  }

  commitStatusChange(input: LayoutStatusChangeInput): number {
    const preview = this.previewStatusChange(input);
    if (!preview.canCommit) {
      throw new ValidationError("STATUS_CHANGE_BLOCKED");
    }
    const status = validateLocationStatus(input.status) as LocationStatus;
    const update = this.db.prepare(
      `UPDATE locations SET status = ?, updated_at = ? WHERE id = ?`,
    );
    const ts = new Date().toISOString();
    let updated = 0;
    const run = this.db.transaction(() => {
      for (const item of preview.items) {
        if (item.kind !== "update" || item.locationId === undefined) continue;
        update.run(status, ts, item.locationId);
        updated += 1;
      }
    });
    run();
    return updated;
  }

  previewStructureByRange(
    input: LayoutStructureRangeInput,
  ): LayoutPreviewResult {
    const kind = parseStructureKind(input.kind);
    this.requireWarehouse(input.warehouseId);
    assertInclusiveRange("zone", input.zoneStart, input.zoneEnd);
    assertInclusiveRange("position", input.positionStart, input.positionEnd);
    if (kind !== "pillar") {
      assertInclusiveRange("level", input.levelStart, input.levelEnd);
    }
    const aisles = expandAisleRange(input.aisleStart, input.aisleEnd);
    const targets = this.resolveStructureTargetsByRange({
      warehouseId: input.warehouseId,
      kind,
      aisles,
      zoneStart: input.zoneStart,
      zoneEnd: input.zoneEnd,
      positionStart: input.positionStart,
      positionEnd: input.positionEnd,
      levelStart: input.levelStart,
      levelEnd: input.levelEnd,
    });
    return this.buildStructurePreview(input.warehouseId, kind, targets);
  }

  commitStructureByRange(input: LayoutStructureRangeInput): number {
    const preview = this.previewStructureByRange(input);
    if (!preview.canCommit) {
      throw new ValidationError("STRUCTURE_CHANGE_BLOCKED");
    }
    return this.applyStructureUpdates(
      parseStructureKind(input.kind),
      preview.items,
    );
  }

  previewStructureByIds(
    input: LayoutStructureByIdsInput,
  ): LayoutPreviewResult {
    const kind = parseStructureKind(input.kind);
    this.requireWarehouse(input.warehouseId);
    const ids = uniquePositiveIds(input.locationIds);
    const expandPillar =
      kind === "pillar" && input.expandPillarLevels !== false;
    const targets = this.resolveStructureTargetsByIds(
      input.warehouseId,
      ids,
      expandPillar,
    );
    return this.buildStructurePreview(input.warehouseId, kind, targets);
  }

  commitStructureByIds(input: LayoutStructureByIdsInput): number {
    const preview = this.previewStructureByIds(input);
    if (!preview.canCommit) {
      throw new ValidationError("STRUCTURE_CHANGE_BLOCKED");
    }
    return this.applyStructureUpdates(
      parseStructureKind(input.kind),
      preview.items,
    );
  }

  previewDeleteLocations(
    input: LayoutDeleteLocationsInput,
  ): LayoutPreviewResult {
    this.requireWarehouse(input.warehouseId);
    const ids = uniquePositiveIds(input.locationIds);
    const protectedIds = getProtectedLocationIds(this.db, ids);
    const items: LayoutPreviewItem[] = [];
    for (const id of ids) {
      const loc = this.locations.findById(id);
      if (!loc || loc.warehouse_id !== input.warehouseId) {
        items.push({
          kind: "block",
          message: `Location not found in warehouse: ${id}`,
          locationId: id,
        });
        continue;
      }
      if (protectedIds.has(id)) {
        items.push({
          kind: "block",
          message: `${loc.location_code} has product association — deactivate instead of delete`,
          locationId: id,
          locationCode: loc.location_code,
        });
      } else {
        items.push({
          kind: "delete",
          message: `Delete ${loc.location_code}`,
          locationId: id,
          locationCode: loc.location_code,
        });
      }
    }
    const summary = tally(items);
    return {
      summary,
      items,
      canCommit: summary.block === 0 && summary.delete > 0,
    };
  }

  commitDeleteLocations(input: LayoutDeleteLocationsInput): number {
    const preview = this.previewDeleteLocations(input);
    if (!preview.canCommit) {
      throw new ValidationError("LOCATION_DELETE_BLOCKED");
    }
    let deleted = 0;
    const run = this.db.transaction(() => {
      for (const item of preview.items) {
        if (item.kind !== "delete" || item.locationId === undefined) continue;
        // Re-check protection inside transaction
        const again = getProtectedLocationIds(this.db, [item.locationId]);
        if (again.size > 0) {
          throw new ValidationError("LOCATION_DELETE_BLOCKED");
        }
        this.locations.deleteById(item.locationId);
        deleted += 1;
      }
    });
    run();
    return deleted;
  }

  /**
   * Clear product_locations on selected locations (unprotect).
   * Positive stock is zeroed via inventory ledger first.
   */
  previewClearAssociations(
    input: LayoutDeleteLocationsInput,
  ): LayoutPreviewResult {
    this.requireWarehouse(input.warehouseId);
    const ids = uniquePositiveIds(input.locationIds);
    const items: LayoutPreviewItem[] = [];
    for (const id of ids) {
      const loc = this.locations.findById(id);
      if (!loc || loc.warehouse_id !== input.warehouseId) {
        items.push({
          kind: "block",
          message: `Location not found in warehouse: ${id}`,
          locationId: id,
        });
        continue;
      }
      const rows = this.productLocations.listByLocation(id);
      if (rows.length === 0) {
        items.push({
          kind: "skip",
          message: `${loc.location_code}: no associations`,
          locationId: id,
          locationCode: loc.location_code,
        });
        continue;
      }
      for (const row of rows) {
        const product = this.products.findById(row.product_id);
        const ref = product?.reference ?? `#${row.product_id}`;
        if (row.quantity > 0) {
          items.push({
            kind: "update",
            message: `${loc.location_code}: clear qty ${row.quantity} of ${ref}, then remove association`,
            locationId: id,
            locationCode: loc.location_code,
          });
        } else {
          items.push({
            kind: "delete",
            message: `${loc.location_code}: remove zero-qty association ${ref}`,
            locationId: id,
            locationCode: loc.location_code,
          });
        }
      }
    }
    const summary = tally(items);
    return {
      summary,
      items,
      canCommit: summary.block === 0 && summary.update + summary.delete > 0,
    };
  }

  commitClearAssociations(
    input: LayoutDeleteLocationsInput,
  ): LayoutClearAssociationsResult {
    const preview = this.previewClearAssociations(input);
    if (!preview.canCommit) {
      throw new ValidationError("CLEAR_ASSOCIATIONS_BLOCKED");
    }
    const locationIds = [
      ...new Set(
        preview.items
          .filter((item) => item.kind === "update" || item.kind === "delete")
          .map((item) => item.locationId)
          .filter((id): id is number => typeof id === "number"),
      ),
    ];
    return this.inventory.clearLocationAssociations({
      locationIds,
      sourceRef: `layout-clear-${input.warehouseId}-${Date.now()}`,
      remark: "layout clear association",
    });
  }

  listTemplates() {
    return this.templates.listAll();
  }

  saveTemplate(input: {
    name: string;
    levels: number;
    positions: number;
    defaultStatus?: LocationStatus;
  }) {
    return this.templates.create(input);
  }

  deleteTemplate(id: number): boolean {
    return this.templates.deleteById(id);
  }

  buildStructureCsv(warehouseId: number): string {
    const structure = this.getStructure(warehouseId);
    const BOM = "\uFEFF";
    const header = [
      "Warehouse",
      "Location Code",
      "Aisle",
      "Zone",
      "Level",
      "Position",
      "Status",
    ].join(",");
    // Export all locations (ignore aisle filter)
    const all = this.getStructure(warehouseId);
    const lines = [header];
    for (const loc of all.locations) {
      lines.push(
        [
          structure.warehouse.code,
          loc.locationCode,
          loc.aisle,
          String(loc.zone),
          String(loc.level),
          String(loc.position),
          loc.status,
        ]
          .map(csvEscape)
          .join(","),
      );
    }
    return BOM + lines.join("\r\n") + "\r\n";
  }

  private requireWarehouse(warehouseId: number) {
    const id = validatePositiveInt("warehouseId", warehouseId);
    const wh = this.warehouses.findById(id);
    if (!wh) throw new ValidationError(`Warehouse not found: ${id}`);
    return wh;
  }

  private syncAislesFromLocations(warehouseId: number): void {
    const fromLoc = this.locations.listAisles(warehouseId);
    for (const aisle of fromLoc) {
      this.aisles.ensure(warehouseId, aisle);
    }
  }

  private loadExistingCoordKeys(
    warehouseId: number,
    aisles: string[],
    zoneStart: number,
    zoneEnd: number,
  ): Set<string> {
    if (aisles.length === 0) return new Set();
    const placeholders = aisles.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT aisle, zone, level, position FROM locations
         WHERE warehouse_id = ?
           AND aisle IN (${placeholders})
           AND zone BETWEEN ? AND ?`,
      )
      .all(warehouseId, ...aisles, zoneStart, zoneEnd) as Array<{
      aisle: string;
      zone: number;
      level: number;
      position: number;
    }>;
    return new Set(
      rows.map((r) => `${r.aisle}|${r.zone}|${r.level}|${r.position}`),
    );
  }

  private loadQuantities(locationIds: number[]): Map<number, number> {
    const map = new Map<number, number>();
    if (locationIds.length === 0) return map;
    const chunkSize = 400;
    for (let i = 0; i < locationIds.length; i += chunkSize) {
      const chunk = locationIds.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => "?").join(",");
      const rows = this.db
        .prepare(
          `SELECT location_id AS id, COALESCE(SUM(quantity), 0) AS qty
           FROM product_locations
           WHERE location_id IN (${placeholders})
           GROUP BY location_id`,
        )
        .all(...chunk) as Array<{ id: number; qty: number }>;
      for (const row of rows) map.set(row.id, Number(row.qty));
    }
    return map;
  }

  private resolveStructureTargetsByRange(input: {
    warehouseId: number;
    kind: LocationStructureKind;
    aisles: string[];
    zoneStart: number;
    zoneEnd: number;
    positionStart: number;
    positionEnd: number;
    levelStart: number;
    levelEnd: number;
  }): Location[] {
    const all = this.locations.listByWarehouse(input.warehouseId);
    const aisleSet = new Set(input.aisles);
    return all.filter((loc) => {
      if (!aisleSet.has(loc.aisle)) return false;
      if (loc.zone < input.zoneStart || loc.zone > input.zoneEnd) return false;
      if (
        loc.position < input.positionStart ||
        loc.position > input.positionEnd
      ) {
        return false;
      }
      if (input.kind === "pillar") return true;
      return loc.level >= input.levelStart && loc.level <= input.levelEnd;
    });
  }

  private resolveStructureTargetsByIds(
    warehouseId: number,
    locationIds: number[],
    expandPillar: boolean,
  ): Location[] {
    const selected: Location[] = [];
    for (const id of locationIds) {
      const loc = this.locations.findById(id);
      if (!loc || loc.warehouse_id !== warehouseId) continue;
      selected.push(loc);
    }
    if (!expandPillar) return selected;

    const columns = new Set(
      selected.map((l) => `${l.aisle}|${l.zone}|${l.position}`),
    );
    return this.locations
      .listByWarehouse(warehouseId)
      .filter((loc) => columns.has(`${loc.aisle}|${loc.zone}|${loc.position}`));
  }

  private buildStructurePreview(
    warehouseId: number,
    kind: LocationStructureKind,
    targets: Location[],
  ): LayoutPreviewResult {
    const items: LayoutPreviewItem[] = [];
    if (targets.length === 0) {
      return {
        summary: emptySummary(),
        items: [
          {
            kind: "block",
            message: "No matching locations for structure change",
          },
        ],
        canCommit: false,
      };
    }

    const qtyMap = this.loadQuantities(targets.map((l) => l.id));
    const seen = new Set<number>();
    for (const loc of targets) {
      if (seen.has(loc.id)) continue;
      seen.add(loc.id);
      if (loc.warehouse_id !== warehouseId) {
        items.push({
          kind: "block",
          message: `Location not found in warehouse: ${loc.id}`,
          locationId: loc.id,
        });
        continue;
      }
      const qty = qtyMap.get(loc.id) ?? 0;
      if (kind !== "none" && qty > 0) {
        items.push({
          kind: "block",
          message: `${loc.location_code} has stock (${qty}) — clear stock before marking structure`,
          locationId: loc.id,
          locationCode: loc.location_code,
          aisle: loc.aisle,
        });
        continue;
      }
      if (loc.structure_kind === kind) {
        items.push({
          kind: "skip",
          message: `${loc.location_code} already ${kind}`,
          locationId: loc.id,
          locationCode: loc.location_code,
          aisle: loc.aisle,
        });
        continue;
      }
      items.push({
        kind: "update",
        message: `${loc.location_code}: structure ${loc.structure_kind} → ${kind}`,
        locationId: loc.id,
        locationCode: loc.location_code,
        aisle: loc.aisle,
      });
    }

    const capped =
      items.length > 500
        ? [
            ...items.filter((i) => i.kind === "block").slice(0, 100),
            ...items.filter((i) => i.kind === "update").slice(0, 200),
            ...items.filter((i) => i.kind === "skip").slice(0, 200),
            {
              kind: "skip" as const,
              message: `… ${items.length - 500} more changes omitted from detail list`,
            },
          ]
        : items;

    const summary = tally(items);
    return {
      summary,
      items: capped,
      canCommit: summary.block === 0 && summary.update > 0,
    };
  }

  private applyStructureUpdates(
    kind: LocationStructureKind,
    items: LayoutPreviewItem[],
  ): number {
    const update = this.db.prepare(
      `UPDATE locations
       SET structure_kind = ?,
           location_role = CASE
             WHEN ? IN ('pillar', 'passage') THEN 'non_pickable'
             WHEN location_role = 'non_pickable' THEN 'storage'
             ELSE location_role
           END,
           status = CASE
             WHEN ? IN ('pillar', 'passage') THEN 'blocked'
             WHEN ? = 'none' AND status = 'blocked' THEN 'active'
             ELSE status
           END,
           updated_at = ?
       WHERE id = ?`,
    );
    const ts = new Date().toISOString();
    let updated = 0;
    const run = this.db.transaction(() => {
      for (const item of items) {
        if (item.kind !== "update" || item.locationId === undefined) continue;
        update.run(kind, kind, kind, kind, ts, item.locationId);
        updated += 1;
      }
    });
    run();
    return updated;
  }

  /** Rows that would block DELETE locations / warehouses without CASCADE cleanup. */
  private countWarehouseHistoryDeps(
    warehouseId: number,
    locationIds: number[],
  ): number {
    let total = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM stocktake_orders WHERE warehouse_id = ?`,
        )
        .get(warehouseId) as { c: number }
    ).c;
    if (locationIds.length === 0) return total;
    const chunkSize = 400;
    const queries = [
      `SELECT COUNT(*) AS c FROM inventory_transactions WHERE location_id IN (__PH__)`,
      `SELECT COUNT(*) AS c FROM inbound_order_items WHERE location_id IN (__PH__)`,
      `SELECT COUNT(*) AS c FROM outbound_order_items WHERE location_id IN (__PH__)`,
      `SELECT COUNT(*) AS c FROM transfer_order_items
         WHERE source_location_id IN (__PH__) OR target_location_id IN (__PH__)`,
      `SELECT COUNT(*) AS c FROM stocktake_items WHERE location_id IN (__PH__)`,
    ];
    for (let i = 0; i < locationIds.length; i += chunkSize) {
      const chunk = locationIds.slice(i, i + chunkSize);
      const ph = chunk.map(() => "?").join(",");
      for (const sql of queries) {
        const params = sql.includes("source_location_id")
          ? [...chunk, ...chunk]
          : chunk;
        total += (
          this.db.prepare(sql.replaceAll("__PH__", ph)).get(...params) as {
            c: number;
          }
        ).c;
      }
    }
    return total;
  }
}

function uniquePositiveIds(ids: number[]): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (const raw of ids) {
    const id = validatePositiveInt("locationId", Number(raw));
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export { normalizeWarehouseCode, expandAisleRange };
