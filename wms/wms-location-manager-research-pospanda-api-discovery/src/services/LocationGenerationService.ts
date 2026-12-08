import type { SqliteDatabase } from "../db/connection.js";
import { LocationRepository } from "../db/repositories/LocationRepository.js";
import { WarehouseRepository } from "../db/repositories/WarehouseRepository.js";
import type { LocationStatus } from "../db/types.js";
import {
  validateLocationStatus,
  validatePositiveInt,
  ValidationError,
} from "../db/validation.js";
import {
  countAislesInRange,
  expandAisleRange,
} from "./aisleSequence.js";
import { MAX_LOCATION_GENERATION_COUNT } from "./constants.js";
import type {
  GenerateLocationsInput,
  GenerateLocationsPlan,
  GenerateLocationsResult,
} from "./locationGenerationTypes.js";

function assertInclusiveRange(
  name: string,
  start: number,
  end: number,
): { start: number; end: number; count: number } {
  const s = validatePositiveInt(`${name}Start`, start);
  const e = validatePositiveInt(`${name}End`, end);
  if (s > e) {
    throw new ValidationError(
      `${name}Start (${s}) must be <= ${name}End (${e})`,
    );
  }
  return { start: s, end: e, count: e - s + 1 };
}

/**
 * Batch location generation business service.
 * Does not touch UI/IPC. Uses repositories for persistence only.
 */
export class LocationGenerationService {
  private readonly warehouses: WarehouseRepository;
  private readonly locations: LocationRepository;

  constructor(private readonly db: SqliteDatabase) {
    this.warehouses = new WarehouseRepository(db);
    this.locations = new LocationRepository(db);
  }

  /**
   * Validates input and returns the expansion plan + planned count.
   * Does not write to the database.
   */
  plan(input: GenerateLocationsInput): GenerateLocationsPlan {
    const warehouseId = validatePositiveInt("warehouseId", input.warehouseId);
    const warehouse = this.warehouses.findById(warehouseId);
    if (!warehouse) {
      throw new ValidationError(`Warehouse not found: ${warehouseId}`);
    }

    const aisleCount = countAislesInRange(input.aisleStart, input.aisleEnd);
    const zones = assertInclusiveRange("zone", input.zoneStart, input.zoneEnd);
    const levels = assertInclusiveRange(
      "level",
      input.levelStart,
      input.levelEnd,
    );
    const positions = assertInclusiveRange(
      "position",
      input.positionStart,
      input.positionEnd,
    );

    const plannedCount =
      aisleCount * zones.count * levels.count * positions.count;

    if (plannedCount > MAX_LOCATION_GENERATION_COUNT) {
      throw new ValidationError(
        `Planned location count ${plannedCount} exceeds safety limit ${MAX_LOCATION_GENERATION_COUNT}`,
      );
    }

    const status = validateLocationStatus(
      input.status ?? "active",
    ) as LocationStatus;

    // Expand only after limit check so huge aisle spans fail cheaply.
    const aisles = expandAisleRange(input.aisleStart, input.aisleEnd);

    return {
      warehouseId,
      aisleCount,
      zoneCount: zones.count,
      levelCount: levels.count,
      positionCount: positions.count,
      plannedCount,
      aisles,
      status,
    };
  }

  /** Planned coordinate count without writing. */
  estimateCount(input: GenerateLocationsInput): number {
    return this.plan(input).plannedCount;
  }

  /**
   * Generates all locations in one SQLite transaction.
   * Existing coordinates are skipped; other DB errors roll back the batch.
   */
  generate(input: GenerateLocationsInput): GenerateLocationsResult {
    const planned = this.plan(input);

    const zones = assertInclusiveRange("zone", input.zoneStart, input.zoneEnd);
    const levels = assertInclusiveRange(
      "level",
      input.levelStart,
      input.levelEnd,
    );
    const positions = assertInclusiveRange(
      "position",
      input.positionStart,
      input.positionEnd,
    );

    const run = this.db.transaction(() => {
      let createdCount = 0;
      let skippedCount = 0;

      for (const aisle of planned.aisles) {
        for (let zone = zones.start; zone <= zones.end; zone += 1) {
          for (let level = levels.start; level <= levels.end; level += 1) {
            for (
              let position = positions.start;
              position <= positions.end;
              position += 1
            ) {
              const created = this.locations.tryInsert({
                warehouse_id: planned.warehouseId,
                aisle,
                zone,
                level,
                position,
                status: planned.status,
              });
              if (created) {
                createdCount += 1;
              } else {
                skippedCount += 1;
              }
            }
          }
        }
      }

      return { createdCount, skippedCount };
    });

    const { createdCount, skippedCount } = run();

    return {
      warehouseId: planned.warehouseId,
      plannedCount: planned.plannedCount,
      createdCount,
      skippedCount,
      status: planned.status,
      aisleStart: planned.aisles[0]!,
      aisleEnd: planned.aisles[planned.aisles.length - 1]!,
      zoneStart: zones.start,
      zoneEnd: zones.end,
      levelStart: levels.start,
      levelEnd: levels.end,
      positionStart: positions.start,
      positionEnd: positions.end,
    };
  }
}
