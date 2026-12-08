import type { SqliteDatabase } from "../../db/index.js";
import { ValidationError } from "../../db/validation.js";
import { WarehouseHeatmapService } from "./WarehouseHeatmapService.js";
import type { LocationOpsDetail, SkuLocateHit } from "./mapOpsTypes.js";
import { HEATMAP_METRIC_TYPES } from "./mapOpsTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function ageDays(iso: string | null): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((Date.now() - t) / 86400000));
}

/**
 * Stage 20.4 operational map facade.
 * Read-only over inventory / map bindings. Geometry edit stays on WarehouseMapVersionService.
 */
export class WarehouseMapOpsService {
  readonly heatmaps: WarehouseHeatmapService;

  constructor(private readonly db: SqliteDatabase) {
    this.heatmaps = new WarehouseHeatmapService(db);
  }

  listWarehouses(): Array<Record<string, unknown>> {
    return this.db
      .prepare(`SELECT id, code, name FROM warehouses ORDER BY code`)
      .all() as Array<Record<string, unknown>>;
  }

  currentMap(warehouseId: number): Record<string, unknown> {
    const layout = this.db
      .prepare(
        `SELECT id, name, version, publish_status, canvas_width, canvas_height, updated_at
         FROM warehouse_map_layouts
         WHERE warehouse_id = ? AND publish_status = 'PUBLISHED'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(warehouseId) as Record<string, unknown> | undefined;
    const draft = this.db
      .prepare(
        `SELECT id, name, version, publish_status, updated_at
         FROM warehouse_map_layouts
         WHERE warehouse_id = ? AND publish_status = 'DRAFT'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(warehouseId) as Record<string, unknown> | undefined;
    const locationCount = Number(
      (
        this.db
          .prepare(`SELECT COUNT(*) AS c FROM locations WHERE warehouse_id = ?`)
          .get(warehouseId) as { c: number }
      ).c,
    );
    const mappedCount = layout
      ? Number(
          (
            this.db
              .prepare(
                `SELECT COUNT(*) AS c FROM warehouse_map_location_bindings WHERE layout_id = ?`,
              )
              .get(layout.id) as { c: number }
          ).c,
        )
      : 0;
    return {
      warehouseId,
      published: layout ?? null,
      draft: draft ?? null,
      locationCount,
      mappedCount,
      unmappedCount: Math.max(0, locationCount - mappedCount),
      metricTypes: HEATMAP_METRIC_TYPES,
    };
  }

  listVersions(warehouseId: number): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT v.id, v.layout_id, v.version_number, v.status, v.created_at, v.created_by, v.note,
                l.warehouse_id
         FROM warehouse_map_layout_versions v
         JOIN warehouse_map_layouts l ON l.id = v.layout_id
         WHERE l.warehouse_id = ?
         ORDER BY v.version_number DESC`,
      )
      .all(warehouseId) as Array<Record<string, unknown>>;
  }

  locationDetail(locationId: number): LocationOpsDetail {
    const loc = this.db
      .prepare(
        `SELECT id, warehouse_id, location_code, location_role, status, aisle, zone, level, position,
                max_units, capacity_mode
         FROM locations WHERE id = ?`,
      )
      .get(locationId) as Record<string, unknown> | undefined;
    if (!loc) throw new ValidationError("location_not_found");
    const warehouseId = Number(loc.warehouse_id);

    const published = this.db
      .prepare(
        `SELECT id FROM warehouse_map_layouts
         WHERE warehouse_id = ? AND publish_status = 'PUBLISHED' ORDER BY id DESC LIMIT 1`,
      )
      .get(warehouseId) as { id: number } | undefined;
    const binding = published
      ? (this.db
          .prepare(
            `SELECT block_id FROM warehouse_map_location_bindings
             WHERE layout_id = ? AND location_id = ?`,
          )
          .get(published.id, locationId) as { block_id: number } | undefined)
      : undefined;

    const inv = this.db
      .prepare(
        `SELECT COALESCE(SUM(quantity),0) AS qty,
                COUNT(DISTINCT product_id) AS sku,
                COUNT(DISTINCT IFNULL(batch_no,'')) AS batches
         FROM product_locations WHERE location_id = ? AND quantity > 0`,
      )
      .get(locationId) as { qty: number; sku: number; batches: number };
    const reserved = Number(
      (
        this.db
          .prepare(
            `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)),0) AS q
             FROM inventory_reservations WHERE location_id = ? AND status = 'active'`,
          )
          .get(locationId) as { q: number }
      ).q,
    );
    const used = Number(inv.qty);
    const maxUnits = loc.max_units == null ? null : Number(loc.max_units);
    const capacityQuality =
      maxUnits == null || maxUnits <= 0 ? ("no_capacity" as const) : ("known" as const);

    const layers = this.db
      .prepare(
        `SELECT received_at, remaining_quantity FROM inventory_aging_layers
         WHERE location_id = ? AND remaining_quantity > 0`,
      )
      .all(locationId) as Array<{ received_at: string | null; remaining_quantity: number }>;
    let weighted = 0;
    let weight = 0;
    let oldest = 0;
    for (const layer of layers) {
      const d = ageDays(layer.received_at);
      if (d == null) continue;
      weighted += d * Number(layer.remaining_quantity);
      weight += Number(layer.remaining_quantity);
      oldest = Math.max(oldest, d);
    }

    const abcRows = this.db
      .prepare(
        `SELECT COALESCE(cr.abc_class, 'UNCLASSIFIED') AS abc_class, COUNT(DISTINCT pl.product_id) AS n
         FROM product_locations pl
         LEFT JOIN abc_classification_results cr
           ON cr.product_id = pl.product_id AND cr.is_current = 1 AND cr.warehouse_id = ?
         WHERE pl.location_id = ? AND pl.quantity > 0
         GROUP BY COALESCE(cr.abc_class, 'UNCLASSIFIED')`,
      )
      .all(warehouseId, locationId) as Array<{ abc_class: string; n: number }>;
    const abc = { a: 0, b: 0, c: 0, unclassified: 0 };
    for (const r of abcRows) {
      const cls = String(r.abc_class);
      if (cls === "A") abc.a = Number(r.n);
      else if (cls === "B") abc.b = Number(r.n);
      else if (cls === "C") abc.c = Number(r.n);
      else abc.unclassified = Number(r.n);
    }

    const lastPutaway = this.db
      .prepare(
        `SELECT MAX(ti.created_at) AS ts FROM putaway_task_items ti
         WHERE ti.target_location_id = ?`,
      )
      .get(locationId) as { ts: string | null };
    const lastPick = this.db
      .prepare(
        `SELECT MAX(s.updated_at) AS ts FROM picking_task_stops s WHERE s.location_id = ?`,
      )
      .get(locationId) as { ts: string | null };
    const lastTransfer = this.db
      .prepare(
        `SELECT MAX(created_at) AS ts FROM inventory_transactions
         WHERE location_id = ?`,
      )
      .get(locationId) as { ts: string | null };
    const lastCountDiff = this.db
      .prepare(
        `SELECT MAX(si.updated_at) AS ts FROM stocktake_items si
         WHERE si.location_id = ? AND si.difference_quantity IS NOT NULL AND si.difference_quantity != 0`,
      )
      .get(locationId) as { ts: string | null };

    const exceptions: string[] = [];
    if (!binding) exceptions.push("warehouse_map_location_unmapped");
    if (capacityQuality === "no_capacity") exceptions.push("warehouse_map_capacity_unknown");
    if (maxUnits != null && maxUnits > 0 && used > maxUnits) {
      exceptions.push("warehouse_map_capacity_exceeded");
    }
    if (loc.location_role === "quarantine" || loc.location_role === "blocked" || loc.location_role === "damaged") {
      exceptions.push(`role_${String(loc.location_role)}`);
    }

    return {
      locationId,
      locationCode: String(loc.location_code),
      locationRole: loc.location_role == null ? null : String(loc.location_role),
      status: String(loc.status),
      warehouseId,
      aisle: String(loc.aisle),
      zone: Number(loc.zone),
      level: Number(loc.level),
      position: Number(loc.position),
      mapped: binding != null,
      mapBlockId: binding ? Number(binding.block_id) : null,
      capacity: {
        mode: loc.capacity_mode == null ? null : String(loc.capacity_mode),
        maxUnits,
        usedUnits: used,
        remainingUnits: maxUnits == null ? null : Math.max(0, maxUnits - used),
        utilizationPercent:
          maxUnits == null || maxUnits <= 0 ? null : Math.round((used / maxUnits) * 10000) / 100,
        dataQuality: capacityQuality,
      },
      inventory: {
        skuCount: Number(inv.sku),
        totalQty: used,
        availableQty: Math.max(0, used - reserved),
        reservedQty: reserved,
        batchCount: Number(inv.batches),
      },
      aging: {
        weightedAvgAgeDays: weight > 0 ? Math.round((weighted / weight) * 100) / 100 : null,
        oldestAgeDays: weight > 0 ? oldest : null,
        dataQuality: weight > 0 ? "known" : "zero",
      },
      abc,
      activity: {
        lastPutawayAt: lastPutaway?.ts ?? null,
        lastPickAt: lastPick?.ts ?? null,
        lastTransferAt: lastTransfer?.ts ?? null,
        lastCountDiffAt: lastCountDiff?.ts ?? null,
      },
      exceptions,
    };
  }

  searchSku(input: {
    warehouseId: number;
    query: string;
  }): SkuLocateHit[] {
    const q = input.query.trim();
    if (!q) return [];
    const like = `%${q.replace(/%/g, "")}%`;
    const rows = this.db
      .prepare(
        `SELECT p.id AS product_id, p.reference, p.name, p.barcode,
                pl.location_id, l.location_code, pl.batch_no, pl.quantity, pl.id AS relation_id
         FROM product_locations pl
         JOIN products p ON p.id = pl.product_id
         JOIN locations l ON l.id = pl.location_id
         WHERE l.warehouse_id = ? AND pl.quantity > 0
           AND (
             p.reference LIKE ? OR IFNULL(p.barcode,'') LIKE ? OR p.name LIKE ?
             OR l.location_code LIKE ? OR IFNULL(pl.batch_no,'') LIKE ?
           )
         ORDER BY p.reference, l.location_code
         LIMIT 200`,
      )
      .all(input.warehouseId, like, like, like, like, like) as Array<Record<string, unknown>>;

    const published = this.db
      .prepare(
        `SELECT id FROM warehouse_map_layouts
         WHERE warehouse_id = ? AND publish_status = 'PUBLISHED' ORDER BY id DESC LIMIT 1`,
      )
      .get(input.warehouseId) as { id: number } | undefined;

    return rows.map((r) => {
      const locationId = Number(r.location_id);
      const reserved = Number(
        (
          this.db
            .prepare(
              `SELECT COALESCE(SUM(COALESCE(active_quantity, quantity)),0) AS q
               FROM inventory_reservations
               WHERE inventory_relation_id = ? AND status = 'active'`,
            )
            .get(Number(r.relation_id)) as { q: number }
        ).q,
      );
      const layers = this.db
        .prepare(
          `SELECT id FROM inventory_aging_layers
           WHERE inventory_relation_id = ? AND remaining_quantity > 0`,
        )
        .all(Number(r.relation_id)) as Array<{ id: number }>;
      const binding = published
        ? (this.db
            .prepare(
              `SELECT block_id FROM warehouse_map_location_bindings
               WHERE layout_id = ? AND location_id = ?`,
            )
            .get(published.id, locationId) as { block_id: number } | undefined)
        : undefined;
      const qty = Number(r.quantity);
      return {
        productId: Number(r.product_id),
        reference: String(r.reference),
        name: String(r.name),
        barcode: r.barcode == null ? null : String(r.barcode),
        locationId,
        locationCode: String(r.location_code),
        batchNo: r.batch_no == null ? null : String(r.batch_no),
        quantity: qty,
        reservedQty: reserved,
        availableQty: Math.max(0, qty - reserved),
        agingLayerIds: layers.map((l) => l.id),
        mapBlockId: binding ? Number(binding.block_id) : null,
      } satisfies SkuLocateHit;
    });
  }

  listExceptions(warehouseId: number, limit = 100): Array<Record<string, unknown>> {
    return this.db
      .prepare(
        `SELECT * FROM warehouse_map_ops_exceptions
         WHERE warehouse_id = ?
         ORDER BY id DESC LIMIT ?`,
      )
      .all(warehouseId, limit) as Array<Record<string, unknown>>;
  }

  exportHeatmapCsv(runId: number): { filename: string; content: string } {
    const run = this.heatmaps.getRun(runId);
    const header = [
      "warehouse_id",
      "map_version_id",
      "metric_type",
      "period_code",
      "generated_at",
      "data_quality",
      "location_id",
      "metric_value",
      "bucket",
      "cell_data_quality",
    ];
    const lines = [header.join(",")];
    for (const c of run.cells) {
      const val = c.metricValue == null ? "" : String(c.metricValue);
      // Formula injection guard
      const safeBucket = String(c.bucket).replace(/^[=+\-@]/, "'$&'");
      lines.push(
        [
          run.warehouseId,
          run.layoutVersionId ?? "",
          run.metricType,
          run.periodCode ?? "",
          run.generatedAt,
          run.dataQuality,
          c.locationId,
          val.startsWith("=") || val.startsWith("+") || val.startsWith("-") || val.startsWith("@")
            ? `'${val}`
            : val,
          safeBucket,
          c.dataQuality,
        ].join(","),
      );
    }
    return {
      filename: `heatmap_${run.warehouseId}_${run.metricType}_${run.id}.csv`,
      content: lines.join("\n"),
    };
  }

  exportHeatmapXlsxLike(runId: number): { filename: string; content: string } {
    // Spreadsheet-compatible TSV (no new XLSX dependency required)
    const csv = this.exportHeatmapCsv(runId);
    return {
      filename: csv.filename.replace(/\.csv$/, ".tsv"),
      content: csv.content.replace(/,/g, "\t"),
    };
  }

  routePreview(input: {
    warehouseId: number;
    orderId?: number | null;
  }): Record<string, unknown> {
    if (input.orderId == null) {
      return { quality: "unavailable", stops: [], note: "orderId required" };
    }
    const route = this.db
      .prepare(
        `SELECT id, status, strategy_code FROM outbound_routes
         WHERE outbound_order_id = ? AND status = 'ready'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(input.orderId) as Record<string, unknown> | undefined;
    if (!route) {
      return { quality: "unavailable", stops: [], note: "no ready route" };
    }
    const stops = this.db
      .prepare(
        `SELECT sequence_no, location_id, location_code_snapshot, stop_type
         FROM outbound_route_stops WHERE route_id = ? ORDER BY sequence_no`,
      )
      .all(Number(route.id)) as Array<Record<string, unknown>>;
    return {
      quality: "estimated",
      routeId: Number(route.id),
      strategy: route.strategy_code,
      stops,
      note: "visualization only; does not modify picking plan",
    };
  }

  assertNotInventoryMutation(): void {
    // Boundary marker for tests / legacy guard
  }

  recordLegacyBypass(source: string, warehouseId?: number | null): void {
    this.db
      .prepare(
        `INSERT INTO warehouse_map_ops_exceptions (
           warehouse_id, location_id, run_id, exception_code, severity, message, details_json, created_at
         ) VALUES (?, NULL, NULL, 'warehouse_map_legacy_bypass_attempt', 'critical', ?, ?, ?)`,
      )
      .run(
        warehouseId ?? 0,
        "legacy map bypass attempted",
        JSON.stringify({ source }),
        nowIso(),
      );
    throw new ValidationError("warehouse_map_legacy_bypass_attempt");
  }
}
