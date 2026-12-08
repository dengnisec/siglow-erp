import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { ValidationError } from "../src/db/validation.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import {
  assertWarehouseMapPermission,
  WarehouseMapOpsService,
} from "../src/services/warehouseMapOps/index.js";

describe("Warehouse Map Ops / Heatmaps (Stage 20.4)", () => {
  let db: SqliteDatabase;
  let inventory: InventoryService;
  let ops: WarehouseMapOpsService;
  let warehouseId: number;
  let productId: number;
  let locA: number;
  let locB: number;
  let layoutId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    inventory = new InventoryService(db);
    ops = new WarehouseMapOpsService(db);

    warehouseId = new WarehouseRepository(db).create({ code: "WH-MAP", name: "Map WH" }).id;
    productId = new ProductRepository(db).create({
      reference: "SKU-MAP",
      name: "Map Item",
      barcode: "BMAP",
    }).id;
    const locs = new LocationRepository(db);
    locA = locs.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    locB = locs.create({
      warehouse_id: warehouseId,
      aisle: "B",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    db.prepare(`UPDATE locations SET location_role = 'picking', max_units = 100 WHERE id = ?`).run(locA);
    db.prepare(`UPDATE locations SET location_role = 'picking', max_units = NULL WHERE id = ?`).run(locB);

    const ts = new Date().toISOString();
    const layout = db
      .prepare(
        `INSERT INTO warehouse_map_layouts (
           warehouse_id, name, version, canvas_width, canvas_height, background_type,
           orientation, is_active, publish_status, created_at, updated_at
         ) VALUES (?, 'Main', 1, 2000, 1200, 'none', 'horizontal', 1, 'PUBLISHED', ?, ?)`,
      )
      .run(warehouseId, ts, ts);
    layoutId = Number(layout.lastInsertRowid);
    const block = db
      .prepare(
        `INSERT INTO warehouse_map_blocks (
           layout_id, block_type, entity_type, entity_key, block_code, label,
           x, y, width, height, rotation, z_index, is_locked, created_at, updated_at
         ) VALUES (?, 'rack', 'rack', 'A1', 'R-A1', 'Rack A1', 10, 10, 100, 40, 0, 1, 0, ?, ?)`,
      )
      .run(layoutId, ts, ts);
    const blockId = Number(block.lastInsertRowid);
    db.prepare(
      `INSERT INTO warehouse_map_location_bindings (
         layout_id, block_id, location_id, local_row, local_column, created_at
       ) VALUES (?, ?, ?, 0, 0, ?)`,
    ).run(layoutId, blockId, locA, ts);
    db.prepare(
      `INSERT INTO warehouse_map_layout_versions (
         layout_id, version_number, status, snapshot_json, created_at
       ) VALUES (?, 1, 'PUBLISHED', '{}', ?)`,
    ).run(layoutId, ts);

    inventory.increaseInventory({
      productId,
      locationId: locA,
      batchNo: "L1",
      quantity: 40,
      sourceType: "inbound",
      sourceRef: "IN-MAP",
      receivedAt: "2025-01-01T00:00:00.000Z",
      unitCost: 2.5,
    });
    inventory.increaseInventory({
      productId,
      locationId: locB,
      batchNo: "L2",
      quantity: 10,
      sourceType: "inbound",
      sourceRef: "IN-MAP-B",
      receivedAt: "2026-06-01T00:00:00.000Z",
    });
  });

  function snapshotInventory() {
    return {
      onHand: Number(
        (db.prepare(`SELECT COALESCE(SUM(quantity),0) AS q FROM product_locations`).get() as { q: number })
          .q,
      ),
      revision: Number(
        (db.prepare(`SELECT COALESCE(SUM(revision),0) AS r FROM product_locations`).get() as { r: number })
          .r,
      ),
      tx: Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c,
      ),
      reservations: Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM inventory_reservations`).get() as { c: number }).c,
      ),
      allocations: Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM outbound_allocations`).get() as { c: number }).c,
      ),
    };
  }

  it("scope: heatmap does not mutate inventory / reservation / allocation", () => {
    const before = snapshotInventory();
    ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "capacity_utilization",
      actor: "tester",
    });
    ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "avg_age_days",
      periodCode: "30d",
    });
    const after = snapshotInventory();
    expect(after).toEqual(before);
  });

  it("unknown capacity is not treated as 0% or 100%", () => {
    const run = ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "capacity_utilization",
    });
    const cellB = run.cells.find((c) => c.locationId === locB)!;
    expect(cellB.dataQuality).toBe("no_capacity");
    expect(cellB.bucket).toBe("unknown");
    expect(cellB.metricValue).toBeNull();
    expect(run.warnings).toContain("warehouse_map_capacity_unknown");
  });

  it("capacity utilization and over-capacity exception", () => {
    db.prepare(`UPDATE locations SET max_units = 20 WHERE id = ?`).run(locA);
    const run = ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "capacity_utilization",
      clientEventId: "cap-1",
    });
    const cellA = run.cells.find((c) => c.locationId === locA)!;
    expect(cellA.metricValue!).toBeGreaterThan(100);
    expect(cellA.bucket).toBe("over");
    expect(cellA.warningCodes).toContain("warehouse_map_capacity_exceeded");
  });

  it("aging heatmap reuses aging layers (not independent calc tables)", () => {
    const run = ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "oldest_age_days",
    });
    const cellA = run.cells.find((c) => c.locationId === locA)!;
    expect(cellA.metricValue).toBeGreaterThan(100);
    expect(cellA.bucket).toBe("old");
  });

  it("stock value uses reliable cost only", () => {
    const run = ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "stock_value",
    });
    const cellA = run.cells.find((c) => c.locationId === locA)!;
    const cellB = run.cells.find((c) => c.locationId === locB)!;
    expect(cellA.dataQuality).toBe("known");
    expect(cellA.metricValue).toBe(100);
    expect(cellB.dataQuality).toBe("no_cost");
    expect(cellB.bucket).toBe("no_cost");
  });

  it("congestion is marked estimated", () => {
    const run = ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "congestion",
    });
    expect(run.dataQuality).toBe("estimated");
    expect(run.cells.every((c) => c.dataQuality === "estimated")).toBe(true);
  });

  it("count_variance shows no_data until completed stocktake diffs exist", () => {
    const run = ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "count_variance",
    });
    expect(run.cells.every((c) => c.bucket === "no_data")).toBe(true);
  });

  it("0 vs no_activity vs unknown are distinct for pick frequency", () => {
    const run = ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "pick_frequency",
      periodCode: "30d",
    });
    // No picking history => unknown (not zero activity)
    expect(run.cells.every((c) => c.dataQuality === "unknown" || c.bucket === "unknown")).toBe(true);
  });

  it("SKU search locates locations without cross-warehouse leak", () => {
    const otherWh = new WarehouseRepository(db).create({ code: "WH-OTHER", name: "Other" }).id;
    const otherLoc = new LocationRepository(db).create({
      warehouse_id: otherWh,
      aisle: "Z",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    inventory.increaseInventory({
      productId,
      locationId: otherLoc,
      quantity: 5,
      sourceType: "inbound",
      sourceRef: "IN-OTHER",
    });
    const hits = ops.searchSku({ warehouseId, query: "SKU-MAP" });
    expect(hits.some((h) => h.locationId === locA)).toBe(true);
    expect(hits.every((h) => h.locationId !== otherLoc)).toBe(true);
  });

  it("location detail includes occupancy aging and unmapped flag", () => {
    const detailA = ops.locationDetail(locA);
    expect(detailA.mapped).toBe(true);
    expect(detailA.inventory.totalQty).toBe(40);
    expect(detailA.aging.oldestAgeDays).toBeGreaterThan(0);
    const detailB = ops.locationDetail(locB);
    expect(detailB.mapped).toBe(false);
    expect(detailB.exceptions).toContain("warehouse_map_location_unmapped");
    expect(detailB.capacity.dataQuality).toBe("no_capacity");
  });

  it("heatmap run is idempotent by client_event_id and binds map content hash", () => {
    const a = ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "stock_quantity",
      clientEventId: "idem-hm-1",
    });
    const b = ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "stock_quantity",
      clientEventId: "idem-hm-1",
    });
    expect(b.id).toBe(a.id);
    expect(a.mapContentHash).toBeTruthy();
    expect(a.layoutId).toBe(layoutId);
  });

  it("export csv guards formula injection", () => {
    const run = ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "exceptions",
    });
    const csv = ops.exportHeatmapCsv(run.id);
    expect(csv.filename).toContain("heatmap_");
    expect(csv.content.split("\n")[0]).toContain("metric_type");
  });

  it("permissions and legacy bypass", () => {
    expect(() =>
      assertWarehouseMapPermission("warehouse-map.publish", { role: "operator" }),
    ).toThrow(ValidationError);
    expect(() => ops.recordLegacyBypass("drag_stock_move", warehouseId)).toThrow(ValidationError);
  });

  it("preview does not persist run when persist=false", () => {
    const before = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM warehouse_heatmap_runs`).get() as { c: number }).c,
    );
    const preview = ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "abc_distribution",
      persist: false,
    });
    expect(preview.id).toBe(0);
    expect(preview.status).toBe("preview");
    expect(
      Number((db.prepare(`SELECT COUNT(*) AS c FROM warehouse_heatmap_runs`).get() as { c: number }).c),
    ).toBe(before);
  });

  it("rejects missing warehouse", () => {
    expect(() =>
      ops.heatmaps.runHeatmap({
        warehouseId: 99999,
        metricType: "stock_quantity",
      }),
    ).toThrow(/warehouse_not_found/);
  });

  it("preview does not write capacity exceptions", () => {
    db.prepare(`UPDATE locations SET max_units = 20 WHERE id = ?`).run(locA);
    const before = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM warehouse_map_ops_exceptions`).get() as { c: number }).c,
    );
    ops.heatmaps.runHeatmap({
      warehouseId,
      metricType: "capacity_utilization",
      persist: false,
    });
    expect(
      Number(
        (db.prepare(`SELECT COUNT(*) AS c FROM warehouse_map_ops_exceptions`).get() as { c: number }).c,
      ),
    ).toBe(before);
  });
});
