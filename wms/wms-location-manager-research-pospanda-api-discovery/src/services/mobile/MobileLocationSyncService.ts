import { createHash } from "node:crypto";
import type { SqliteDatabase } from "../../db/connection.js";
import { MobileApiError } from "./mobileTypes.js";
import { MobileSettingsService } from "./MobileSettingsService.js";

export const LOCATION_SYNC_SCHEMA_VERSION = 1;

export interface LocationSyncManifest {
  ok: true;
  schemaVersion: number;
  locationVersion: string;
  generatedAt: string;
  warehouseId: number;
  warehouseCode: string;
  locationCount: number;
}

export interface LocationSyncDto {
  locationCode: string;
  warehouseId: number;
  warehouseCode: string;
  aisle: string;
  zone: number;
  level: number;
  position: number;
  status: string;
  updatedAt: string;
}

export interface LocationSyncPage {
  ok: true;
  schemaVersion: number;
  locationVersion: string;
  generatedAt: string;
  warehouseId: number;
  warehouseCode: string;
  cursor: string | null;
  nextCursor: string | null;
  hasMore: boolean;
  locations: LocationSyncDto[];
}

function nowIso(): string {
  return new Date().toISOString();
}

export class MobileLocationSyncService {
  private readonly settingsService: MobileSettingsService;

  constructor(private readonly db: SqliteDatabase) {
    this.settingsService = new MobileSettingsService(db);
  }

  resolveWarehouseId(requested?: number | null): {
    id: number;
    code: string;
  } {
    const settings = this.settingsService.load();
    const warehouseId =
      requested && Number.isFinite(requested) && requested > 0
        ? requested
        : settings.defaultWarehouseId;
    if (!warehouseId) {
      const only = this.db
        .prepare(`SELECT id, code FROM warehouses ORDER BY id ASC LIMIT 2`)
        .all() as Array<{ id: number; code: string }>;
      if (only.length === 1) {
        return only[0]!;
      }
      throw new MobileApiError(
        "VALIDATION_ERROR",
        "缺少 warehouseId，且未配置默认仓库",
        400,
        [{ field: "warehouseId", message: "必填或先在扫码枪联动设置默认仓库" }],
      );
    }
    const row = this.db
      .prepare(`SELECT id, code FROM warehouses WHERE id = ?`)
      .get(warehouseId) as { id: number; code: string } | undefined;
    if (!row) {
      throw new MobileApiError("NOT_FOUND", "仓库不存在", 404);
    }
    return row;
  }

  getManifest(opts?: { warehouseId?: number | null }): LocationSyncManifest {
    const wh = this.resolveWarehouseId(opts?.warehouseId ?? null);
    const stats = this.stats(wh.id);
    return {
      ok: true,
      schemaVersion: LOCATION_SYNC_SCHEMA_VERSION,
      locationVersion: this.computeVersion(wh.id, stats),
      generatedAt: nowIso(),
      warehouseId: wh.id,
      warehouseCode: wh.code,
      locationCount: stats.count,
    };
  }

  listLocations(opts?: {
    warehouseId?: number | null;
    cursor?: string | null;
    limit?: number;
  }): LocationSyncPage {
    const wh = this.resolveWarehouseId(opts?.warehouseId ?? null);
    const limit = Math.min(Math.max(opts?.limit ?? 500, 1), 2000);
    const afterId = opts?.cursor ? Number(opts.cursor) : 0;
    const startId =
      Number.isFinite(afterId) && afterId > 0 ? Math.floor(afterId) : 0;

    const rows = this.db
      .prepare(
        `SELECT l.id, l.location_code, l.aisle, l.zone, l.level, l.position,
                l.status, l.updated_at, l.warehouse_id
         FROM locations l
         WHERE l.warehouse_id = ? AND l.id > ?
         ORDER BY l.id ASC
         LIMIT ?`,
      )
      .all(wh.id, startId, limit + 1) as Array<{
      id: number;
      location_code: string;
      aisle: string;
      zone: number;
      level: number;
      position: number;
      status: string;
      updated_at: string;
      warehouse_id: number;
    }>;

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    const stats = this.stats(wh.id);

    return {
      ok: true,
      schemaVersion: LOCATION_SYNC_SCHEMA_VERSION,
      locationVersion: this.computeVersion(wh.id, stats),
      generatedAt: nowIso(),
      warehouseId: wh.id,
      warehouseCode: wh.code,
      cursor: startId > 0 ? String(startId) : null,
      nextCursor: last ? String(last.id) : null,
      hasMore,
      locations: page.map((r) => ({
        locationCode: r.location_code,
        warehouseId: r.warehouse_id,
        warehouseCode: wh.code,
        aisle: r.aisle,
        zone: Number(r.zone),
        level: Number(r.level),
        position: Number(r.position),
        status: r.status,
        updatedAt: r.updated_at,
      })),
    };
  }

  private stats(warehouseId: number): { count: number; maxUpdated: string } {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m
         FROM locations WHERE warehouse_id = ?`,
      )
      .get(warehouseId) as { c: number; m: string };
    return { count: Number(row.c), maxUpdated: row.m || "" };
  }

  private computeVersion(
    warehouseId: number,
    stats: { count: number; maxUpdated: string },
  ): string {
    const payload = `${warehouseId}|${stats.count}|${stats.maxUpdated}`;
    return createHash("sha256").update(payload).digest("hex").slice(0, 16);
  }
}
