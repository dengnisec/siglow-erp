import fs from "node:fs";
import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, validatePositiveInt } from "../../db/validation.js";
import { WarehouseMapBackgroundService } from "./WarehouseMapBackgroundService.js";
import {
  type BindingRow,
  type BlockRow,
  type LayoutRow,
  mapBlockRow,
} from "./WarehouseFloorMapService.js";
import { FloorMapBlockType, type LayoutValidationIssue } from "./types.js";
import { effectiveRect, rectsOverlap } from "./geometry.js";

/**
 * Stage 17.2: read-only layout health checks run before a draft can be
 * published. Never mutates any table.
 */
export class LayoutValidationService {
  private readonly backgrounds: WarehouseMapBackgroundService;

  constructor(
    private readonly db: SqliteDatabase,
    backgroundsDir: string,
  ) {
    this.backgrounds = new WarehouseMapBackgroundService(db, backgroundsDir);
  }

  validateLayoutForPublish(layoutId: number): LayoutValidationIssue[] {
    const id = validatePositiveInt("layoutId", layoutId);
    const layoutRow = this.db
      .prepare(`SELECT * FROM warehouse_map_layouts WHERE id = ?`)
      .get(id) as LayoutRow | undefined;
    if (!layoutRow) {
      throw new NotFoundError(`Layout not found: ${id}`);
    }

    const issues: LayoutValidationIssue[] = [];
    const blockRows = this.db
      .prepare(`SELECT * FROM warehouse_map_blocks WHERE layout_id = ?`)
      .all(id) as BlockRow[];
    const bindingRows = this.db
      .prepare(`SELECT * FROM warehouse_map_location_bindings WHERE layout_id = ?`)
      .all(id) as BindingRow[];
    const blockById = new Map(blockRows.map((b) => [b.id, b]));

    if (blockRows.length === 0) {
      issues.push({
        severity: "WARNING",
        code: "EMPTY_LAYOUT",
        message: "This layout has no blocks yet.",
      });
    }

    // Duplicate cell bindings: two bindings landing on the same (block, row, column).
    const cellKeySeen = new Map<string, number>();
    for (const binding of bindingRows) {
      const key = `${binding.block_id}:${binding.local_row}:${binding.local_column}`;
      const prevCount = cellKeySeen.get(key) ?? 0;
      cellKeySeen.set(key, prevCount + 1);
      if (prevCount >= 1) {
        issues.push({
          severity: "ERROR",
          code: "DUPLICATE_CELL_BINDING",
          message: `Multiple locations are bound to the same cell in block ${binding.block_id}.`,
          blockId: binding.block_id,
          locationId: binding.location_id,
        });
      }
    }

    // Orphan bindings: block no longer exists, or location no longer exists.
    let orphanBlockCount = 0;
    let orphanLocationCount = 0;
    const existingLocationIds = new Set(
      (
        this.db
          .prepare(`SELECT id FROM locations WHERE id IN (${bindingRows.map(() => "?").join(", ") || "NULL"})`)
          .all(...bindingRows.map((b) => b.location_id)) as Array<{ id: number }>
      ).map((r) => r.id),
    );
    for (const binding of bindingRows) {
      if (!blockById.has(binding.block_id)) {
        orphanBlockCount += 1;
      }
      if (!existingLocationIds.has(binding.location_id)) {
        orphanLocationCount += 1;
      }
    }
    if (orphanBlockCount > 0) {
      issues.push({
        severity: "ERROR",
        code: "ORPHAN_BINDING_MISSING_BLOCK",
        message: `${orphanBlockCount} binding(s) reference a block that no longer exists.`,
        count: orphanBlockCount,
      });
    }
    if (orphanLocationCount > 0) {
      issues.push({
        severity: "WARNING",
        code: "ORPHAN_BINDING_MISSING_LOCATION",
        message: `${orphanLocationCount} binding(s) reference a location that no longer exists.`,
        count: orphanLocationCount,
      });
    }

    // Missing locations: warehouse locations that are not bound to any block.
    const boundLocationIds = new Set(bindingRows.map((b) => b.location_id));
    const allLocationRows = this.db
      .prepare(`SELECT id FROM locations WHERE warehouse_id = ?`)
      .all(layoutRow.warehouse_id) as Array<{ id: number }>;
    const missingCount = allLocationRows.filter((l) => !boundLocationIds.has(l.id)).length;
    if (missingCount > 0) {
      issues.push({
        severity: "WARNING",
        code: "LOCATIONS_NOT_ON_MAP",
        message: `${missingCount} location(s) in this warehouse are not placed on the map.`,
        count: missingCount,
      });
    }

    // Rack overlap.
    const rackRects = blockRows
      .filter((b) => b.block_type === FloorMapBlockType.RACK)
      .map((b) => ({ id: b.id, ...effectiveRect(b) }));
    for (let i = 0; i < rackRects.length; i += 1) {
      for (let j = i + 1; j < rackRects.length; j += 1) {
        if (rectsOverlap(rackRects[i]!, rackRects[j]!)) {
          issues.push({
            severity: "ERROR",
            code: "RACK_OVERLAP",
            message: `Rack blocks ${rackRects[i]!.id} and ${rackRects[j]!.id} overlap.`,
            blockId: rackRects[i]!.id,
          });
        }
      }
    }

    // Background file presence.
    if (layoutRow.background_id !== null) {
      try {
        const background = this.backgrounds.getBackground(layoutRow.background_id);
        const filePath = this.backgrounds.resolveBackgroundFilePath(background.relativePath);
        if (!fs.existsSync(filePath)) {
          issues.push({
            severity: "ERROR",
            code: "BACKGROUND_FILE_MISSING",
            message: "The layout's background image file is missing on disk.",
          });
        }
      } catch {
        issues.push({
          severity: "ERROR",
          code: "BACKGROUND_FILE_MISSING",
          message: "The layout's background image could not be resolved.",
        });
      }
    }

    // Calibration presence — informational only, never blocks publish.
    if (layoutRow.background_id !== null && !layoutRow.units_per_meter) {
      issues.push({
        severity: "INFO",
        code: "CALIBRATION_NOT_SET",
        message: "No scale calibration is set for this background image.",
      });
    }

    // Sanity: label/rack blocks reference block rows that were actually mapped (guards against corrupt metadata).
    for (const block of blockRows) {
      try {
        mapBlockRow(block);
      } catch {
        issues.push({
          severity: "ERROR",
          code: "CORRUPT_BLOCK_METADATA",
          message: `Block ${block.id} has metadata that could not be parsed.`,
          blockId: block.id,
        });
      }
    }

    return issues;
  }
}
