import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { NotFoundError, ValidationError } from "../src/db/validation.js";
import {
  MAX_AUDIT_ISSUES,
  WarehouseAuditService,
} from "../src/services/audit/index.js";
import { AUDIT_RULE_IDS } from "../src/services/audit/auditConstants.js";

describe("WarehouseAuditService", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let products: ProductRepository;
  let productLocations: ProductLocationRepository;
  let service: WarehouseAuditService;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    products = new ProductRepository(db);
    productLocations = new ProductLocationRepository(db);
    service = new WarehouseAuditService(db);
  });

  it("returns empty issues on empty database", () => {
    const result = service.run({});
    expect(result.issues).toEqual([]);
    expect(result.summary.totalIssues).toBe(0);
    expect(result.checkedRuleIds).toEqual([...AUDIT_RULE_IDS]);
  });

  it("rejects unknown rule ids and missing warehouse", () => {
    expect(() => service.run({ ruleIds: ["NOPE" as never] })).toThrow(
      ValidationError,
    );
    expect(() => service.run({ warehouseId: 999 })).toThrow(NotFoundError);
  });

  it("detects zero qty, empty warehouse, inactive stock; skips global product rules in single warehouse", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    warehouses.create({ code: "EMPTY", name: "Empty" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const blocked = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
      status: "blocked",
    });
    products.create({ reference: "NOLOC", name: "Unassigned", barcode: "B1" });
    const zero = products.create({
      reference: "ZERO",
      name: "Zero",
      barcode: "B2",
    });
    const stock = products.create({
      reference: "BLK",
      name: "Blocked stock",
      barcode: "B3",
    });
    productLocations.create({
      product_id: zero.id,
      location_id: loc.id,
      quantity: 0,
    });
    productLocations.create({
      product_id: stock.id,
      location_id: blocked.id,
      quantity: 5,
    });

    const result = service.run({ warehouseId: wh.id });
    expect(result.scope).toBe("single_warehouse");
    expect(result.skippedRuleIds).toContain("PRODUCT_WITHOUT_LOCATION");
    expect(result.skippedRuleIds).toHaveLength(5);
    const rules = new Set(result.issues.map((i) => i.ruleId));
    expect(rules.has("PRODUCT_WITHOUT_LOCATION")).toBe(false);
    expect(rules.has("ZERO_QUANTITY_PRODUCT_LOCATION")).toBe(true);
    expect(rules.has("INACTIVE_LOCATION_WITH_STOCK")).toBe(true);

    const all = service.run({});
    expect(all.scope).toBe("all_warehouses");
    expect(all.skippedRuleIds).toEqual([]);
    expect(
      all.issues.some((i) => i.ruleId === "WAREHOUSE_WITHOUT_LOCATIONS"),
    ).toBe(true);
    expect(
      all.issues.some((i) => i.ruleId === "PRODUCT_WITHOUT_LOCATION"),
    ).toBe(true);
  });

  it("marks explicitly requested global rules as skipped for single warehouse", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    products.create({ reference: "NOLOC", name: "Unassigned", barcode: null });
    const result = service.run({
      warehouseId: wh.id,
      ruleIds: [
        "PRODUCT_WITHOUT_LOCATION",
        "ZERO_QUANTITY_PRODUCT_LOCATION",
      ],
    });
    expect(result.skippedRuleIds).toEqual(["PRODUCT_WITHOUT_LOCATION"]);
    expect(result.checkedRuleIds).toEqual(["ZERO_QUANTITY_PRODUCT_LOCATION"]);
    expect(
      result.issues.some((i) => i.ruleId === "PRODUCT_WITHOUT_LOCATION"),
    ).toBe(false);
  });

  it("rejects single-warehouse run when only global product rules are selected", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    expect(() =>
      service.run({
        warehouseId: wh.id,
        ruleIds: ["PRODUCT_WITHOUT_LOCATION", "DUPLICATE_PRODUCT_BARCODE"],
      }),
    ).toThrow(ValidationError);
  });

  it("detects location_code mismatch using buildLocationCode", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 2,
      position: 3,
    });
    db.prepare("UPDATE locations SET location_code = ? WHERE id = ?").run(
      "WRONG",
      loc.id,
    );
    const result = service.run({
      ruleIds: ["LOCATION_CODE_MISMATCH"],
    });
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.details?.expected).toBe("A-01-02-03");
    expect(result.issues[0]?.navigationTarget.type).toBe("location");
  });

  it("detects non-normalized batch / reference / barcode via raw rows", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "B",
      zone: 1,
      level: 1,
      position: 1,
    });
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO products (reference, barcode, name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run("  REF  ", "  BAR  ", "Pad", now, now);
    const productId = Number(
      (
        db.prepare("SELECT id FROM products WHERE name = 'Pad'").get() as {
          id: number;
        }
      ).id,
    );
    db.prepare(
      `INSERT INTO product_locations
         (product_id, location_id, quantity, batch_no, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(productId, loc.id, 1, "  LOT  ", now, now);

    const result = service.run({
      ruleIds: [
        "NON_NORMALIZED_BATCH_NO",
        "NON_NORMALIZED_REFERENCE",
        "NON_NORMALIZED_BARCODE",
      ],
    });
    const rules = new Set(result.issues.map((i) => i.ruleId));
    expect(rules.has("NON_NORMALIZED_BATCH_NO")).toBe(true);
    expect(rules.has("NON_NORMALIZED_REFERENCE")).toBe(true);
    expect(rules.has("NON_NORMALIZED_BARCODE")).toBe(true);
  });

  it("does not treat NULL barcodes as duplicates", () => {
    products.create({ reference: "A", name: "A", barcode: null });
    products.create({ reference: "B", name: "B", barcode: null });
    const result = service.run({ ruleIds: ["DUPLICATE_PRODUCT_BARCODE"] });
    expect(result.issues).toEqual([]);
  });

  it("does not mutate data and does not call deleteZeroQuantityRows", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p = products.create({ reference: "Z", name: "Z", barcode: null });
    productLocations.create({
      product_id: p.id,
      location_id: loc.id,
      quantity: 0,
    });
    const spy = vi.spyOn(productLocations, "deleteZeroQuantityRows");
    const before = (
      db.prepare("SELECT COUNT(*) AS c FROM product_locations").get() as {
        c: number;
      }
    ).c;
    service.run({});
    const after = (
      db.prepare("SELECT COUNT(*) AS c FROM product_locations").get() as {
        c: number;
      }
    ).c;
    expect(after).toBe(before);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("truncates at MAX_AUDIT_ISSUES", () => {
    for (let i = 0; i < MAX_AUDIT_ISSUES + 5; i += 1) {
      products.create({
        reference: `U-${String(i).padStart(5, "0")}`,
        name: `U${i}`,
        barcode: null,
      });
    }
    const result = service.run({ ruleIds: ["PRODUCT_WITHOUT_LOCATION"] });
    expect(result.issues).toHaveLength(MAX_AUDIT_ISSUES);
    expect(result.summary.truncated).toBe(true);
    expect(result.summary.maxIssues).toBe(MAX_AUDIT_ISSUES);
  });

  it("issue ids are unique and summary severities match", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    products.create({ reference: "X", name: "X", barcode: null });
    const result = service.run({});
    const ids = result.issues.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(result.summary.totalIssues).toBe(result.issues.length);
    expect(
      result.summary.critical +
        result.summary.error +
        result.summary.warning +
        result.summary.info,
    ).toBe(result.summary.totalIssues);
  });

  it("avoids N+1 style per-product location queries for zero-qty rule", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    for (let i = 1; i <= 5; i += 1) {
      const loc = locations.create({
        warehouse_id: wh.id,
        aisle: "A",
        zone: 1,
        level: 1,
        position: i,
      });
      const p = products.create({
        reference: `P${i}`,
        name: `P${i}`,
        barcode: null,
      });
      productLocations.create({
        product_id: p.id,
        location_id: loc.id,
        quantity: 0,
      });
    }
    let prepares = 0;
    const original = db.prepare.bind(db);
    vi.spyOn(db, "prepare").mockImplementation(((sql: string) => {
      prepares += 1;
      return original(sql);
    }) as typeof db.prepare);
    service.run({ ruleIds: ["ZERO_QUANTITY_PRODUCT_LOCATION"] });
    // One main SELECT (+ maybe none else) — not 5+ product lookups.
    expect(prepares).toBeLessThan(5);
  });
});

describe("WarehouseAuditService legacy unconstrained fixture", () => {
  it("detects negative qty, orphans, and duplicates without formal constraints", () => {
    const db = openMemoryDatabase({ migrate: false });
    db.exec(`
      CREATE TABLE warehouses (
        id INTEGER PRIMARY KEY,
        code TEXT NOT NULL,
        name TEXT NOT NULL,
        remark TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE locations (
        id INTEGER PRIMARY KEY,
        warehouse_id INTEGER NOT NULL,
        aisle TEXT NOT NULL,
        zone INTEGER NOT NULL,
        level INTEGER NOT NULL,
        position INTEGER NOT NULL,
        location_code TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE products (
        id INTEGER PRIMARY KEY,
        reference TEXT NOT NULL,
        barcode TEXT,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE product_locations (
        id INTEGER PRIMARY KEY,
        product_id INTEGER NOT NULL,
        location_id INTEGER NOT NULL,
        quantity INTEGER NOT NULL,
        batch_no TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const ts = new Date().toISOString();
    db.prepare(
      `INSERT INTO warehouses (id, code, name, created_at, updated_at)
       VALUES (1, 'W', 'W', ?, ?)`,
    ).run(ts, ts);
    db.prepare(
      `INSERT INTO locations
         (id, warehouse_id, aisle, zone, level, position, location_code, status, created_at, updated_at)
       VALUES (1, 1, 'A', 1, 1, 1, 'A-01-01-01', 'active', ?, ?),
              (2, 1, 'A', 1, 1, 1, 'A-01-01-01', 'weird', ?, ?)`,
    ).run(ts, ts, ts, ts);
    db.prepare(
      `INSERT INTO products (id, reference, barcode, name, created_at, updated_at)
       VALUES (1, 'DUP', 'SAME', 'One', ?, ?),
              (2, 'DUP', 'SAME', 'Two', ?, ?)`,
    ).run(ts, ts, ts, ts);
    db.prepare(
      `INSERT INTO product_locations
         (id, product_id, location_id, quantity, batch_no, created_at, updated_at)
       VALUES (1, 1, 1, -3, NULL, ?, ?),
              (2, 999, 1, 1, NULL, ?, ?),
              (3, 1, 888, 1, NULL, ?, ?),
              (4, 1, 1, 1, 'X', ?, ?),
              (5, 1, 1, 2, 'X', ?, ?)`,
    ).run(ts, ts, ts, ts, ts, ts, ts, ts, ts, ts);

    const service = new WarehouseAuditService(db);
    const result = service.run({});
    const rules = new Set(result.issues.map((i) => i.ruleId));
    expect(rules.has("NEGATIVE_QUANTITY")).toBe(true);
    expect(rules.has("ORPHAN_PRODUCT_LOCATION_PRODUCT")).toBe(true);
    expect(rules.has("ORPHAN_PRODUCT_LOCATION_LOCATION")).toBe(true);
    expect(rules.has("DUPLICATE_PRODUCT_REFERENCE")).toBe(true);
    expect(rules.has("DUPLICATE_PRODUCT_BARCODE")).toBe(true);
    expect(rules.has("DUPLICATE_LOCATION_COORDINATES")).toBe(true);
    expect(rules.has("DUPLICATE_LOCATION_CODE")).toBe(true);
    expect(rules.has("INVALID_LOCATION_STATUS")).toBe(true);
    expect(rules.has("DUPLICATE_PRODUCT_LOCATION_BATCH")).toBe(true);
    db.close();
  });
});
