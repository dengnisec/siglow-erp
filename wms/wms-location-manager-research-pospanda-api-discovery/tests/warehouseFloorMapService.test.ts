import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  NotFoundError,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  ValidationError,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import {
  assertCanEditLayout,
  FloorMapStatus,
  WarehouseFloorMapService,
} from "../src/services/warehouseFloorMap/index.js";

function countInventoryTransactions(db: SqliteDatabase): number {
  const row = db
    .prepare("SELECT COUNT(*) AS cnt FROM inventory_transactions")
    .get() as { cnt: number };
  return row.cnt;
}

function insertCountingOrder(
  db: SqliteDatabase,
  input: { warehouseId: number; productId: number; locationId: number },
): void {
  const ts = new Date().toISOString();
  const orderResult = db
    .prepare(
      `INSERT INTO stocktake_orders (
         order_no, status, scope_type, warehouse_id, scope_payload,
         created_at, updated_at
       ) VALUES (?, 'counting', 'warehouse', ?, '{}', ?, ?)`,
    )
    .run(`ST-${Math.random().toString(36).slice(2, 10)}`, input.warehouseId, ts, ts);
  db.prepare(
    `INSERT INTO stocktake_items (
       stocktake_order_id, product_id, location_id, snapshot_quantity,
       snapshot_revision, created_at, updated_at
     ) VALUES (?, ?, ?, 0, 0, ?, ?)`,
  ).run(Number(orderResult.lastInsertRowid), input.productId, input.locationId, ts, ts);
}

describe("WarehouseFloorMapService", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let products: ProductRepository;
  let productLocations: ProductLocationRepository;
  let service: WarehouseFloorMapService;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    products = new ProductRepository(db);
    productLocations = new ProductLocationRepository(db);
    service = new WarehouseFloorMapService(db);
  });

  it("returns no active layout and safe empty stats for a warehouse with zero locations", () => {
    const wh = warehouses.create({ code: "S1", name: "Empty" });
    expect(service.getActiveLayout(wh.id)).toBeNull();
    const stats = service.getStatistics(wh.id);
    expect(stats).toEqual({
      totalLocations: 0,
      empty: 0,
      occupied: 0,
      disabled: 0,
      counting: 0,
      warning: 0,
      occupancyRate: 0,
    });
    const overview = service.getOverviewData(wh.id);
    expect(overview.layout).toBeNull();
    expect(overview.racks).toEqual([]);
  });

  it("resolves empty, occupied, disabled and multi-product statuses", () => {
    const wh = warehouses.create({ code: "S2", name: "Occ" });
    const empty = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const occupied = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 2 });
    const multi = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 3 });
    const blocked = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 4,
      status: "blocked",
    });
    const inactive = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 5,
      status: "inactive",
    });

    const p1 = products.create({ reference: "P1", name: "Widget" });
    const p2 = products.create({ reference: "P2", name: "Gadget" });
    productLocations.create({ product_id: p1.id, location_id: occupied.id, quantity: 5 });
    productLocations.create({ product_id: p1.id, location_id: multi.id, quantity: 2 });
    productLocations.create({ product_id: p2.id, location_id: multi.id, quantity: 3 });

    const preview = service.generatePreview(wh.id);
    const saved = service.saveLayout(wh.id, preview);
    const overview = service.getOverviewData(wh.id);
    expect(overview.layout?.id).toBe(saved.id);

    const rack = overview.racks.find((r) => r.aisle === "A" && r.zone === 1);
    expect(rack).toBeDefined();
    const byId = new Map(rack!.cells.map((c) => [c.locationId, c]));

    expect(byId.get(empty.id)?.floorStatus).toBe(FloorMapStatus.EMPTY);
    expect(byId.get(occupied.id)?.floorStatus).toBe(FloorMapStatus.OCCUPIED);
    expect(byId.get(multi.id)?.floorStatus).toBe(FloorMapStatus.OCCUPIED);
    expect(byId.get(multi.id)?.productCount).toBe(2);
    expect(byId.get(multi.id)?.totalQuantity).toBe(5);
    expect(byId.get(blocked.id)?.floorStatus).toBe(FloorMapStatus.DISABLED);
    expect(byId.get(inactive.id)?.floorStatus).toBe(FloorMapStatus.DISABLED);

    expect(rack!.stats.totalLocations).toBe(5);
    expect(rack!.stats.empty).toBe(1);
    expect(rack!.stats.occupied).toBe(2);
    expect(rack!.stats.disabled).toBe(2);
  });

  it("resolves counting status from an in-progress stocktake order", () => {
    const wh = warehouses.create({ code: "S3", name: "Counting" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const product = products.create({ reference: "P3", name: "Item" });
    insertCountingOrder(db, { warehouseId: wh.id, productId: product.id, locationId: loc.id });

    const stats = service.getStatistics(wh.id);
    expect(stats.counting).toBe(1);
    expect(stats.totalLocations).toBe(1);
  });

  it("computes occupancy rate and totals", () => {
    const wh = warehouses.create({ code: "S4", name: "Stats" });
    const locs = [1, 2, 3, 4].map((position) =>
      locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position }),
    );
    const product = products.create({ reference: "P4", name: "Item" });
    productLocations.create({ product_id: product.id, location_id: locs[0]!.id, quantity: 1 });
    productLocations.create({ product_id: product.id, location_id: locs[1]!.id, quantity: 2 });

    const stats = service.getStatistics(wh.id);
    expect(stats.totalLocations).toBe(4);
    expect(stats.occupied).toBe(2);
    expect(stats.empty).toBe(2);
    expect(stats.occupancyRate).toBeCloseTo(0.5);
  });

  it("saves a layout with unique bindings and reloads it identically", () => {
    const wh = warehouses.create({ code: "S5", name: "Save" });
    for (let position = 1; position <= 3; position += 1) {
      locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position });
    }

    const preview = service.generatePreview(wh.id);
    const saved = service.saveLayout(wh.id, preview);
    expect(saved.isActive).toBe(true);
    expect(saved.bindings).toHaveLength(3);

    const locationIds = saved.bindings.map((b) => b.locationId);
    expect(new Set(locationIds).size).toBe(locationIds.length);

    const reloaded = service.getActiveLayout(wh.id);
    expect(reloaded?.id).toBe(saved.id);
    expect(reloaded?.blocks).toHaveLength(1);
    expect(reloaded?.bindings).toHaveLength(3);
  });

  it("saving a new layout deactivates the previous active one", () => {
    const wh = warehouses.create({ code: "S6", name: "Reactivate" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });

    const first = service.saveLayout(wh.id, service.generatePreview(wh.id));
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 2, level: 1, position: 1 });
    const second = service.saveLayout(wh.id, service.generatePreview(wh.id));

    expect(second.id).not.toBe(first.id);
    expect(second.version).toBeGreaterThan(first.version);
    const active = service.getActiveLayout(wh.id);
    expect(active?.id).toBe(second.id);

    const row = db
      .prepare("SELECT is_active FROM warehouse_map_layouts WHERE id = ?")
      .get(first.id) as { is_active: number };
    expect(row.is_active).toBe(0);
  });

  it("deletes a layout without deleting locations", () => {
    const wh = warehouses.create({ code: "S7", name: "Delete" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const saved = service.saveLayout(wh.id, service.generatePreview(wh.id));

    const result = service.deleteLayout(saved.id);
    expect(result.deleted).toBe(true);
    expect(service.getActiveLayout(wh.id)).toBeNull();
    expect(locations.findById(loc.id)).not.toBeNull();

    const blockCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM warehouse_map_blocks WHERE layout_id = ?")
      .get(saved.id) as { cnt: number };
    expect(blockCount.cnt).toBe(0);
  });

  it("deleting a non-existent layout is a safe no-op", () => {
    expect(service.deleteLayout(99999)).toEqual({ deleted: false });
  });

  it("searches by location code, product reference, name and leading-zero-safe barcode", () => {
    const wh = warehouses.create({ code: "S8", name: "Search" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const product = products.create({
      reference: "REF-1",
      name: "Special Widget",
      barcode: "00012345",
    });
    productLocations.create({ product_id: product.id, location_id: loc.id, quantity: 7 });

    const byCode = service.search(wh.id, "A-01-01-01");
    expect(byCode.some((r) => r.locationId === loc.id && r.matchKind === "location_code")).toBe(true);

    const byReference = service.search(wh.id, "REF-1");
    expect(byReference.some((r) => r.productId === product.id)).toBe(true);

    const byBarcode = service.search(null, "00012345");
    expect(byBarcode.some((r) => r.barcode === "00012345" && r.locationId === loc.id)).toBe(true);
    // Leading zeros must not be dropped by numeric coercion.
    expect(service.search(null, "12345")).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ barcode: "00012345" })]),
    );

    const byName = service.search(wh.id, "Special");
    expect(byName.some((r) => r.productId === product.id)).toBe(true);

    expect(service.search(wh.id, "   ")).toEqual([]);
  });

  it("isolates warehouses: layouts and stats do not leak across warehouses", () => {
    const whA = warehouses.create({ code: "S9A", name: "A" });
    const whB = warehouses.create({ code: "S9B", name: "B" });
    locations.create({ warehouse_id: whA.id, aisle: "A", zone: 1, level: 1, position: 1 });
    locations.create({ warehouse_id: whB.id, aisle: "A", zone: 1, level: 1, position: 1 });
    locations.create({ warehouse_id: whB.id, aisle: "A", zone: 1, level: 1, position: 2 });

    const savedA = service.saveLayout(whA.id, service.generatePreview(whA.id));
    const savedB = service.saveLayout(whB.id, service.generatePreview(whB.id));

    expect(service.getStatistics(whA.id).totalLocations).toBe(1);
    expect(service.getStatistics(whB.id).totalLocations).toBe(2);
    expect(service.getActiveLayout(whA.id)?.id).toBe(savedA.id);
    expect(service.getActiveLayout(whB.id)?.id).toBe(savedB.id);
    expect(service.getActiveLayout(whA.id)?.id).not.toBe(service.getActiveLayout(whB.id)?.id);
  });

  it("saves edited block geometry and rejects overlaps introduced by an edit", () => {
    const wh = warehouses.create({ code: "S10", name: "Edit" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    locations.create({ warehouse_id: wh.id, aisle: "B", zone: 1, level: 1, position: 1 });

    const saved = service.saveLayout(wh.id, service.generatePreview(wh.id));
    const [rackA, rackB] = saved.blocks;
    expect(rackA).toBeDefined();
    expect(rackB).toBeDefined();

    const updated = service.saveEditedBlocks(saved.id, [
      { id: rackA!.id, x: rackA!.x + 5, y: rackA!.y + 5, label: "Rack A" },
    ]);
    const editedRackA = updated.find((b) => b.id === rackA!.id);
    expect(editedRackA?.x).toBe(rackA!.x + 5);
    expect(editedRackA?.label).toBe("Rack A");

    // Move rack A directly on top of rack B — must be rejected, and must not
    // have written a partial update.
    expect(() =>
      service.saveEditedBlocks(saved.id, [
        { id: rackA!.id, x: rackB!.x, y: rackB!.y },
      ]),
    ).toThrow(ValidationError);

    const reloaded = service.getActiveLayout(wh.id);
    const reloadedRackA = reloaded?.blocks.find((b) => b.id === rackA!.id);
    expect(reloadedRackA?.x).toBe(rackA!.x + 5);
  });

  it("cancel edit performs no write: unrelated read-only calls never mutate blocks", () => {
    const wh = warehouses.create({ code: "S11", name: "Cancel" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    service.saveLayout(wh.id, service.generatePreview(wh.id));
    const before = service.getActiveLayout(wh.id);

    // Simulate a UI "cancel" — no saveEditedBlocks call is made.
    void service.getOverviewData(wh.id);
    void service.getStatistics(wh.id);

    const after = service.getActiveLayout(wh.id);
    expect(after).toEqual(before);
  });

  it("rejects edits when allowEdit is explicitly false", () => {
    const wh = warehouses.create({ code: "S12", name: "Permission" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const saved = service.saveLayout(wh.id, service.generatePreview(wh.id));
    const block = saved.blocks[0]!;

    expect(() => assertCanEditLayout({ allowEdit: false })).toThrow(ValidationError);
    expect(() =>
      service.saveEditedBlocks(saved.id, [{ id: block.id, label: "nope" }], {
        allowEdit: false,
      }),
    ).toThrow(ValidationError);

    const reloaded = service.getActiveLayout(wh.id);
    expect(reloaded?.blocks[0]?.label).toBeNull();
  });

  it("allows edits by default (no admin role model yet)", () => {
    expect(() => assertCanEditLayout()).not.toThrow();
    expect(() => assertCanEditLayout({ allowEdit: true })).not.toThrow();
  });

  it("gets and sets view state per warehouse with validation", () => {
    const wh = warehouses.create({ code: "S13", name: "View" });
    expect(service.getViewState(wh.id)).toEqual({ scale: 1, offsetX: 0, offsetY: 0 });

    const updated = service.setViewState(wh.id, { scale: 2.5, offsetX: 10, offsetY: -20 });
    expect(updated).toEqual({ scale: 2.5, offsetX: 10, offsetY: -20 });
    expect(service.getViewState(wh.id)).toEqual({ scale: 2.5, offsetX: 10, offsetY: -20 });

    expect(() => service.setViewState(wh.id, { scale: 0.1, offsetX: 0, offsetY: 0 })).toThrow(
      ValidationError,
    );
    expect(() => service.setViewState(wh.id, { scale: 6, offsetX: 0, offsetY: 0 })).toThrow(
      ValidationError,
    );
  });

  it("delegates rack and location detail to WarehouseMapService without inventing coordinates", () => {
    const wh = warehouses.create({ code: "S14", name: "Detail" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const product = products.create({ reference: "P14", name: "Item" });
    productLocations.create({ product_id: product.id, location_id: loc.id, quantity: 4 });

    const rackDetail = service.getRackDetail(wh.id, "A", 1);
    expect(rackDetail.levels.flatMap((l) => l.positions)).toHaveLength(1);

    const detail = service.getLocationDetails(loc.id);
    expect(detail.totalQuantity).toBe(4);

    expect(() => service.getLocationDetails(999999)).toThrow(NotFoundError);
  });

  it("getOverviewData only ever reads the PUBLISHED layout, never a DRAFT", () => {
    const wh = warehouses.create({ code: "S16", name: "PublishedOnly" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const published = service.saveLayout(wh.id, service.generatePreview(wh.id));

    const ts = new Date().toISOString();
    db.prepare(
      `INSERT INTO warehouse_map_layouts (
         warehouse_id, name, version, canvas_width, canvas_height,
         background_type, background_image_path, orientation, is_active,
         publish_status, created_at, updated_at
       ) VALUES (?, 'Draft copy', 1, 100, 100, 'none', NULL, 'horizontal', 0, 'DRAFT', ?, ?)`,
    ).run(wh.id, ts, ts);

    const overview = service.getOverviewData(wh.id);
    expect(overview.layout?.id).toBe(published.id);
  });

  it("getDraftOverview only ever reads the DRAFT layout, never PUBLISHED", () => {
    const wh = warehouses.create({ code: "S17", name: "DraftOnly" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    service.saveLayout(wh.id, service.generatePreview(wh.id));

    expect(service.getDraftOverview(wh.id).layout).toBeNull();

    const ts = new Date().toISOString();
    const draftResult = db
      .prepare(
        `INSERT INTO warehouse_map_layouts (
           warehouse_id, name, version, canvas_width, canvas_height,
           background_type, background_image_path, orientation, is_active,
           publish_status, created_at, updated_at
         ) VALUES (?, 'Draft', 1, 100, 100, 'none', NULL, 'horizontal', 0, 'DRAFT', ?, ?)`,
      )
      .run(wh.id, ts, ts);

    const draftOverview = service.getDraftOverview(wh.id);
    expect(draftOverview.layout?.id).toBe(Number(draftResult.lastInsertRowid));
    expect(draftOverview.layout?.publishStatus).toBe("DRAFT");
  });

  it("invalidateLocations recomputes only the requested cells without a full overview reload", () => {
    const wh = warehouses.create({ code: "S18", name: "Invalidate" });
    const loc1 = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const loc2 = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 2 });
    const product = products.create({ reference: "PINV", name: "Item" });
    productLocations.create({ product_id: product.id, location_id: loc1.id, quantity: 3 });

    const cells = service.invalidateLocations([loc1.id, loc2.id]);
    expect(cells).toHaveLength(2);
    const byId = new Map(cells.map((c) => [c.locationId, c]));
    expect(byId.get(loc1.id)?.floorStatus).toBe(FloorMapStatus.OCCUPIED);
    expect(byId.get(loc2.id)?.floorStatus).toBe(FloorMapStatus.EMPTY);

    expect(service.invalidateLocations([])).toEqual([]);
  });

  it("never writes inventory_transactions from any floor-map operation", () => {
    const wh = warehouses.create({ code: "S15", name: "NoInventoryWrite" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const product = products.create({ reference: "P15", name: "Item" });
    productLocations.create({ product_id: product.id, location_id: loc.id, quantity: 9 });

    const before = countInventoryTransactions(db);

    const saved = service.saveLayout(wh.id, service.generatePreview(wh.id));
    service.getOverviewData(wh.id);
    service.getStatistics(wh.id);
    service.search(wh.id, "P15");
    service.saveEditedBlocks(saved.id, [{ id: saved.blocks[0]!.id, label: "x" }]);
    service.setViewState(wh.id, { scale: 1.5, offsetX: 1, offsetY: 1 });
    service.deleteLayout(saved.id);

    expect(countInventoryTransactions(db)).toBe(before);
  });
});
