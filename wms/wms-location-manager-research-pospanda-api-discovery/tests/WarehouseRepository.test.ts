import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ValidationError,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";

describe("WarehouseRepository", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
  });

  it("creates and finds warehouses by id and code", () => {
    const wh = warehouses.create({
      code: " WH-NORTH ",
      name: " North DC ",
      remark: "main",
    });
    expect(wh.code).toBe("WH-NORTH");
    expect(wh.name).toBe("North DC");
    expect(warehouses.findById(wh.id)?.id).toBe(wh.id);
    expect(warehouses.findByCode("WH-NORTH")?.id).toBe(wh.id);
  });

  it("rejects empty code/name", () => {
    expect(() =>
      warehouses.create({ code: " ", name: "X" }),
    ).toThrow(ValidationError);
    expect(() =>
      warehouses.create({ code: "X", name: " " }),
    ).toThrow(ValidationError);
  });

  it("enforces unique warehouse code", () => {
    warehouses.create({ code: "A1", name: "One" });
    expect(() =>
      warehouses.create({ code: "A1", name: "Two" }),
    ).toThrow();
  });

  it("updates warehouse fields", () => {
    const wh = warehouses.create({ code: "W1", name: "Old" });
    const updated = warehouses.update(wh.id, { name: "New", remark: null });
    expect(updated.name).toBe("New");
    expect(updated.remark).toBeNull();
  });

  it("explicitly deletes related locations before removing warehouse", () => {
    const wh = warehouses.create({ code: "W-DEL", name: "To Delete" });
    locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    locations.create({
      warehouse_id: wh.id,
      aisle: "B",
      zone: 2,
      level: 3,
      position: 4,
    });
    expect(warehouses.countLocations(wh.id)).toBe(2);

    const result = warehouses.deleteById(wh.id);
    expect(result).toEqual({ deleted: true, locationsRemoved: 2 });
    expect(warehouses.findById(wh.id)).toBeNull();
    expect(locations.listByWarehouse(wh.id)).toEqual([]);
  });

  it("deletes warehouse even when ledger rows reference its locations", () => {
    const wh = warehouses.create({ code: "W-TX", name: "With ledger" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const productId = Number(
      db
        .prepare(
          `INSERT INTO products (reference, name, barcode, created_at, updated_at)
           VALUES ('P-TX', 'Ledger product', NULL, ?, ?)`,
        )
        .run(new Date().toISOString(), new Date().toISOString()).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO inventory_transactions (
         product_id, location_id, batch_no, quantity_delta, quantity_after,
         source_type, source_ref, remark, created_at
       ) VALUES (?, ?, NULL, 1, 1, 'adjustment', 'test', NULL, ?)`,
    ).run(productId, loc.id, new Date().toISOString());

    const result = warehouses.deleteById(wh.id);
    expect(result.deleted).toBe(true);
    expect(warehouses.findById(wh.id)).toBeNull();
    expect(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS c FROM inventory_transactions WHERE location_id = ?",
          )
          .get(loc.id) as { c: number }
      ).c,
    ).toBe(0);
  });

  it("CASCADE also removes locations if warehouse row is deleted directly", () => {
    const wh = warehouses.create({ code: "W-CASCADE", name: "Cascade" });
    locations.create({
      warehouse_id: wh.id,
      aisle: "C",
      zone: 1,
      level: 1,
      position: 1,
    });

    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    db.prepare("DELETE FROM warehouses WHERE id = ?").run(wh.id);
    expect(locations.listByWarehouse(wh.id)).toEqual([]);
  });

  it("does not leave orphan locations when foreign_keys is on", () => {
    const wh = warehouses.create({ code: "W-ORPHAN", name: "Orphan check" });
    locations.create({
      warehouse_id: wh.id,
      aisle: "D",
      zone: 2,
      level: 3,
      position: 5,
    });
    warehouses.deleteById(wh.id);

    const orphans = db
      .prepare(
        `SELECT l.id FROM locations l
         LEFT JOIN warehouses w ON w.id = l.warehouse_id
         WHERE w.id IS NULL`,
      )
      .all();
    expect(orphans).toEqual([]);
  });
});
