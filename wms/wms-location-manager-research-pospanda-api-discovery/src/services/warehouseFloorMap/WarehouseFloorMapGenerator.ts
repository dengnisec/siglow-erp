import type { SqliteDatabase } from "../../db/connection.js";
import { formatCoordPart } from "../../db/locationCode.js";
import { ValidationError } from "../../db/validation.js";
import { aisleToNumber } from "../aisleSequence.js";
import { FloorMapBlockType } from "./types.js";
import type {
  FloorMapBindingDraft,
  FloorMapBlockDraft,
  FloorMapLayoutDraft,
  GenerateFloorMapOptions,
} from "./types.js";

interface LocationRow {
  id: number;
  aisle: string;
  zone: number;
  level: number;
  position: number;
}

const DEFAULTS = {
  orientation: "horizontal" as const,
  aisleGap: 60,
  zoneGap: 20,
  cellWidth: 40,
  cellHeight: 32,
  canvasMargin: 40,
};

function rackEntityKey(aisle: string, zone: number): string {
  return `${aisle}:${zone}`;
}

function rackBlockCode(aisle: string, zone: number): string {
  return `${aisle}-${formatCoordPart(zone)}`;
}

/**
 * Builds an auto-generated floor-map layout preview from existing locations.
 * Never invents coordinates — groups strictly by (aisle, zone) already
 * present in the locations table. Does not save anything.
 */
export class WarehouseFloorMapGenerator {
  constructor(private readonly db: SqliteDatabase) {}

  generatePreview(
    warehouseId: number,
    options: GenerateFloorMapOptions = {},
  ): FloorMapLayoutDraft {
    const orientation = options.orientation ?? DEFAULTS.orientation;
    const aisleGap = options.aisleGap ?? DEFAULTS.aisleGap;
    const zoneGap = options.zoneGap ?? DEFAULTS.zoneGap;
    const cellWidth = options.cellWidth ?? DEFAULTS.cellWidth;
    const cellHeight = options.cellHeight ?? DEFAULTS.cellHeight;

    for (const [name, value] of [
      ["aisleGap", aisleGap],
      ["zoneGap", zoneGap],
      ["cellWidth", cellWidth],
      ["cellHeight", cellHeight],
    ] as const) {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        throw new ValidationError(`${name} must be a non-negative number`);
      }
    }
    if (cellWidth <= 0 || cellHeight <= 0) {
      throw new ValidationError("cellWidth and cellHeight must be > 0");
    }

    const rows = this.db
      .prepare(
        `SELECT id, aisle, zone, level, position
         FROM locations
         WHERE warehouse_id = ?
         ORDER BY aisle, zone, level, position`,
      )
      .all(warehouseId) as LocationRow[];

    const byAisle = new Map<string, Map<number, LocationRow[]>>();
    for (const row of rows) {
      let zones = byAisle.get(row.aisle);
      if (!zones) {
        zones = new Map();
        byAisle.set(row.aisle, zones);
      }
      const list = zones.get(row.zone) ?? [];
      list.push(row);
      zones.set(row.zone, list);
    }

    const aisles = [...byAisle.keys()].sort(
      (a, b) => aisleToNumber(a) - aisleToNumber(b),
    );

    const blocks: FloorMapBlockDraft[] = [];
    const bindings: FloorMapBindingDraft[] = [];

    let aisleOffset = 0;
    let maxExtentAlongZoneAxis = 0;
    let zIndex = 0;

    for (const aisle of aisles) {
      const zonesMap = byAisle.get(aisle)!;
      const zones = [...zonesMap.keys()].sort((a, b) => a - b);

      let zoneOffset = 0;
      let aisleBandSize = 0;

      for (const zone of zones) {
        const locs = zonesMap.get(zone)!;
        const maxLevel = Math.max(...locs.map((l) => l.level));
        const maxPosition = Math.max(...locs.map((l) => l.position));
        const rackWidth = maxPosition * cellWidth;
        const rackHeight = maxLevel * cellHeight;

        const x = orientation === "horizontal" ? zoneOffset : aisleOffset;
        const y = orientation === "horizontal" ? aisleOffset : zoneOffset;

        const entityKey = rackEntityKey(aisle, zone);
        blocks.push({
          blockType: FloorMapBlockType.RACK,
          entityType: "rack",
          entityKey,
          blockCode: rackBlockCode(aisle, zone),
          label: null,
          x,
          y,
          width: rackWidth,
          height: rackHeight,
          rotation: 0,
          zIndex: zIndex++,
          isLocked: false,
          metadata: { aisle, zone },
        });

        for (const loc of locs) {
          bindings.push({
            blockEntityKey: entityKey,
            locationId: loc.id,
            localRow: loc.level,
            localColumn: loc.position,
          });
        }

        const rackSizeAlongZoneAxis =
          orientation === "horizontal" ? rackWidth : rackHeight;
        const rackSizeAlongAisleAxis =
          orientation === "horizontal" ? rackHeight : rackWidth;

        zoneOffset += rackSizeAlongZoneAxis + zoneGap;
        aisleBandSize = Math.max(aisleBandSize, rackSizeAlongAisleAxis);
      }

      maxExtentAlongZoneAxis = Math.max(
        maxExtentAlongZoneAxis,
        zoneOffset - zoneGap,
      );
      aisleOffset += aisleBandSize + aisleGap;
    }

    const extentAlongAisleAxis = Math.max(0, aisleOffset - aisleGap);
    const canvasWidth =
      (orientation === "horizontal"
        ? maxExtentAlongZoneAxis
        : extentAlongAisleAxis) + DEFAULTS.canvasMargin * 2;
    const canvasHeight =
      (orientation === "horizontal"
        ? extentAlongAisleAxis
        : maxExtentAlongZoneAxis) + DEFAULTS.canvasMargin * 2;

    // Shift every block by the margin so racks never touch the canvas edge.
    for (const block of blocks) {
      block.x += DEFAULTS.canvasMargin;
      block.y += DEFAULTS.canvasMargin;
    }

    return {
      warehouseId,
      name: options.name ?? "Auto-generated",
      canvasWidth: Math.max(canvasWidth, DEFAULTS.canvasMargin * 2 + cellWidth),
      canvasHeight: Math.max(
        canvasHeight,
        DEFAULTS.canvasMargin * 2 + cellHeight,
      ),
      backgroundType: "none",
      backgroundImagePath: null,
      orientation,
      blocks,
      bindings,
    };
  }
}
