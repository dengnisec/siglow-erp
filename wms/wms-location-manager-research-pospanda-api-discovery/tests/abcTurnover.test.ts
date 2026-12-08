import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import {
  AbcAnalysisService,
  assertAbcPermission,
  meanStdCv,
} from "../src/services/abc/index.js";

describe("ABC & turnover (Stage 20.1)", () => {
  let db: SqliteDatabase;
  let inventory: InventoryService;
  let abc: AbcAnalysisService;
  let warehouseId: number;
  let productA: number;
  let productB: number;
  let productC: number;
  let locationId: number;

  function seedOutbound(productId: number, qty: number, when: string, key: string) {
    const pl = inventory.increaseInventory({
      productId,
      locationId,
      batchNo: `B-${productId}`,
      quantity: qty + 50,
      sourceType: "inbound",
      sourceRef: `IN-${key}`,
      receivedAt: when,
    });
    inventory.shipOutbound({
      inventoryRelationId: pl.productLocation.id,
      quantity: qty,
      shipmentId: Math.abs(hash(key)) % 100000 + 1,
      shipmentItemId: Math.abs(hash(key + "i")) % 100000 + 1,
      shipmentNo: `SHIP-${key}`,
      outboundOrderId: 1,
      idempotencyKey: `idem-${key}`,
    });
    // Backdate formal outbound tx for period analysis
    db.prepare(
      `UPDATE inventory_transactions SET created_at = ?
       WHERE correlation_id = ?`,
    ).run(when, `idem-${key}`);
  }

  function hash(s: string): number {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return h;
  }

  beforeEach(() => {
    db = openMemoryDatabase();
    inventory = new InventoryService(db);
    abc = new AbcAnalysisService(db);
    warehouseId = new WarehouseRepository(db).create({ code: "WH-ABC", name: "ABC WH" }).id;
    const products = new ProductRepository(db);
    productA = products.create({ reference: "SKU-A", name: "Fast", barcode: "BA" }).id;
    productB = products.create({ reference: "SKU-B", name: "Mid", barcode: "BB" }).id;
    productC = products.create({ reference: "SKU-C", name: "Slow", barcode: "BC" }).id;
    locationId = new LocationRepository(db).create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
  });

  it("scope: does not mutate on_hand/revision/transactions on analysis commit", () => {
    seedOutbound(productA, 10, "2026-01-10T10:00:00.000Z", "s1");
    const beforeQty = Number(
      (db.prepare(`SELECT SUM(quantity) AS q FROM product_locations`).get() as { q: number }).q,
    );
    const beforeRev = Number(
      (db.prepare(`SELECT SUM(revision) AS q FROM product_locations`).get() as { q: number }).q,
    );
    const beforeTx = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c,
    );
    const beforeRes = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM inventory_reservations`).get() as { c: number }).c,
    );

    const policy = abc.ensureDefaultPolicy(warehouseId);
    abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "commit",
      periodEnd: "2026-07-01T00:00:00.000Z",
      periodDays: 365,
    });

    expect(
      Number((db.prepare(`SELECT SUM(quantity) AS q FROM product_locations`).get() as { q: number }).q),
    ).toBe(beforeQty);
    expect(
      Number((db.prepare(`SELECT SUM(revision) AS q FROM product_locations`).get() as { q: number }).q),
    ).toBe(beforeRev);
    expect(
      Number((db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as { c: number }).c),
    ).toBe(beforeTx);
    expect(
      Number((db.prepare(`SELECT COUNT(*) AS c FROM inventory_reservations`).get() as { c: number }).c),
    ).toBe(beforeRes);
  });

  it("classifies by outbound quantity with cumulative 80/95", () => {
    seedOutbound(productA, 80, "2026-03-01T10:00:00.000Z", "qa");
    seedOutbound(productB, 15, "2026-03-02T10:00:00.000Z", "qb");
    seedOutbound(productC, 5, "2026-03-03T10:00:00.000Z", "qc");
    const policy = abc.savePolicy({
      warehouseId,
      classificationMethod: "OUTBOUND_QUANTITY",
      aThresholdPercent: 80,
      bThresholdPercent: 95,
    });
    const run = abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "commit",
      periodEnd: "2026-07-01T00:00:00.000Z",
      periodDays: 365,
    });
    expect(run.status).toMatch(/completed/);
    const page = abc.listProductMetrics({ warehouseId, runId: run.id, pageSize: 50 });
    const byRef = Object.fromEntries(page.items.map((i) => [i.productReference, i.abcClass]));
    expect(byRef["SKU-A"]).toBe("A");
    expect(["B", "C"]).toContain(byRef["SKU-B"]);
    expect(["B", "C"]).toContain(byRef["SKU-C"]);
  });

  it("classifies by outbound frequency (shipment count)", () => {
    seedOutbound(productA, 1, "2026-02-01T10:00:00.000Z", "f1");
    seedOutbound(productA, 1, "2026-02-02T10:00:00.000Z", "f2");
    seedOutbound(productA, 1, "2026-02-03T10:00:00.000Z", "f3");
    seedOutbound(productB, 50, "2026-02-04T10:00:00.000Z", "f4");
    const policy = abc.savePolicy({
      warehouseId,
      classificationMethod: "OUTBOUND_FREQUENCY",
    });
    const run = abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "preview",
      periodEnd: "2026-07-01T00:00:00.000Z",
      periodDays: 365,
    });
    const page = abc.listProductMetrics({ warehouseId, runId: run.id, pageSize: 50 });
    const a = page.items.find((i) => i.productReference === "SKU-A");
    expect(a?.outboundShipmentCount).toBeGreaterThanOrEqual(3);
    expect(a?.abcClass).toBe("A");
  });

  it("composite score validates weights", () => {
    expect(() =>
      abc.savePolicy({
        warehouseId,
        classificationMethod: "COMPOSITE_SCORE",
        metricWeightQuantity: 0.5,
        metricWeightFrequency: 0.5,
        metricWeightValue: 0.5,
      }),
    ).toThrow(/composite_weights/);
  });

  it("custom thresholds 70/90", () => {
    seedOutbound(productA, 70, "2026-03-01T10:00:00.000Z", "t1");
    seedOutbound(productB, 20, "2026-03-02T10:00:00.000Z", "t2");
    seedOutbound(productC, 10, "2026-03-03T10:00:00.000Z", "t3");
    const policy = abc.savePolicy({
      warehouseId,
      aThresholdPercent: 70,
      bThresholdPercent: 90,
    });
    const run = abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "preview",
      periodEnd: "2026-07-01T00:00:00.000Z",
    });
    expect(run.aThresholdPercent).toBe(70);
    expect(run.bThresholdPercent).toBe(90);
  });

  it("XYZ: stable X, high Z, zero mean unclassified", () => {
    const stable = meanStdCv([10, 10, 10, 10]);
    expect(stable.cv).toBe(0);
    const high = meanStdCv([1, 100, 1, 100]);
    expect(high.cv!).toBeGreaterThan(1);
    const zero = meanStdCv([0, 0, 0]);
    expect(zero.cv).toBeNull();
  });

  it("turnover NO_TURNOVER does not show 0 days", () => {
    inventory.increaseInventory({
      productId: productC,
      locationId,
      quantity: 20,
      sourceType: "inbound",
      sourceRef: "IN-IDLE",
      receivedAt: "2026-01-01T00:00:00.000Z",
    });
    const policy = abc.ensureDefaultPolicy(warehouseId);
    const run = abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "preview",
      periodEnd: "2026-07-01T00:00:00.000Z",
    });
    const page = abc.listProductMetrics({ warehouseId, runId: run.id, pageSize: 50 });
    const idle = page.items.find((i) => i.productReference === "SKU-C");
    expect(idle?.turnoverStatus).toBe("NO_TURNOVER");
    expect(idle?.daysInventoryOutstanding).toBeNull();
  });

  it("days of supply NO_DEMAND when no outbound", () => {
    inventory.increaseInventory({
      productId: productB,
      locationId,
      quantity: 5,
      sourceType: "inbound",
      sourceRef: "IN-ND",
      receivedAt: "2026-01-01T00:00:00.000Z",
    });
    const policy = abc.ensureDefaultPolicy(warehouseId);
    const run = abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "preview",
      periodEnd: "2026-07-01T00:00:00.000Z",
    });
    const page = abc.listProductMetrics({ warehouseId, runId: run.id, pageSize: 50 });
    const row = page.items.find((i) => i.productReference === "SKU-B");
    expect(row?.daysOfSupplyStatus).toBe("NO_DEMAND");
    expect(row?.daysOfSupplyAvailable).toBeNull();
  });

  it("preview does not publish current classification; commit is versioned and idempotent", () => {
    seedOutbound(productA, 30, "2026-04-01T10:00:00.000Z", "p1");
    const policy = abc.ensureDefaultPolicy(warehouseId);
    const preview = abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "preview",
      periodEnd: "2026-07-01T00:00:00.000Z",
    });
    const currentBefore = db
      .prepare(
        `SELECT COUNT(*) AS c FROM abc_classification_results WHERE warehouse_id = ? AND is_current = 1`,
      )
      .get(warehouseId) as { c: number };
    expect(currentBefore.c).toBe(0);

    const commit1 = abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "commit",
      periodEnd: "2026-07-01T00:00:00.000Z",
      periodDays: policy.analysisPeriodDays,
    });
    expect(commit1.classificationVersion).toBeTruthy();
    const commit2 = abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "commit",
      periodEnd: "2026-07-01T00:00:00.000Z",
      periodDays: policy.analysisPeriodDays,
    });
    expect(commit2.id).toBe(commit1.id);
    void preview;
  });

  it("excludes non-shipment adjustments from outbound quantity", () => {
    inventory.increaseInventory({
      productId: productA,
      locationId,
      quantity: 10,
      sourceType: "inbound",
      sourceRef: "IN-ADJ",
      receivedAt: "2026-01-01T00:00:00.000Z",
    });
    inventory.adjustInventoryToQuantity({
      productId: productA,
      locationId,
      expectedCurrentQuantity: 10,
      targetQuantity: 7,
      sourceType: "stocktake",
      sourceRef: "ST-1",
    });
    const policy = abc.ensureDefaultPolicy(warehouseId);
    const run = abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "preview",
      periodEnd: "2026-07-01T00:00:00.000Z",
    });
    const page = abc.listProductMetrics({ warehouseId, runId: run.id, pageSize: 50 });
    const row = page.items.find((i) => i.productReference === "SKU-A");
    expect(row?.netOutboundQuantity ?? 0).toBe(0);
  });

  it("multi-warehouse isolation", () => {
    const wh2 = new WarehouseRepository(db).create({ code: "WH2", name: "Other" }).id;
    const loc2 = new LocationRepository(db).create({
      warehouse_id: wh2,
      aisle: "Z",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    seedOutbound(productA, 40, "2026-03-01T10:00:00.000Z", "w1");
    const pl2 = inventory.increaseInventory({
      productId: productA,
      locationId: loc2,
      quantity: 5,
      sourceType: "inbound",
      sourceRef: "IN-W2",
      receivedAt: "2026-03-01T10:00:00.000Z",
    });
    inventory.shipOutbound({
      inventoryRelationId: pl2.productLocation.id,
      quantity: 1,
      shipmentId: 9001,
      shipmentItemId: 9002,
      shipmentNo: "SHIP-W2",
      outboundOrderId: 2,
      idempotencyKey: "idem-w2",
    });
    db.prepare(`UPDATE inventory_transactions SET created_at = ? WHERE correlation_id = ?`).run(
      "2026-03-01T10:00:00.000Z",
      "idem-w2",
    );

    const p1 = abc.ensureDefaultPolicy(warehouseId);
    const p2 = abc.ensureDefaultPolicy(wh2);
    const r1 = abc.run({
      warehouseId,
      policyId: p1.id,
      mode: "commit",
      periodEnd: "2026-07-01T00:00:00.000Z",
    });
    const r2 = abc.run({
      warehouseId: wh2,
      policyId: p2.id,
      mode: "commit",
      periodEnd: "2026-07-01T00:00:00.000Z",
    });
    const m1 = abc.listProductMetrics({ warehouseId, runId: r1.id, pageSize: 20 });
    const m2 = abc.listProductMetrics({ warehouseId: wh2, runId: r2.id, pageSize: 20 });
    expect(m1.items[0]?.netOutboundQuantity).toBeGreaterThan(m2.items[0]?.netOutboundQuantity ?? 0);
  });

  it("CSV export escapes formula injection", () => {
    inventory.increaseInventory({
      productId: productA,
      locationId,
      quantity: 1,
      sourceType: "inbound",
      sourceRef: "IN-CSV",
      receivedAt: "2026-01-01T00:00:00.000Z",
    });
    db.prepare(`UPDATE products SET name = ? WHERE id = ?`).run("=1+1", productA);
    const policy = abc.ensureDefaultPolicy(warehouseId);
    abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "preview",
      periodEnd: "2026-07-01T00:00:00.000Z",
    });
    const csv = abc.exportCsv({ warehouseId, pageSize: 100 });
    expect(csv).toContain("'=1+1");
  });

  it("permissions: operator cannot commit", () => {
    expect(() => assertAbcPermission("abc.view", { role: "operator" })).not.toThrow();
    expect(() => assertAbcPermission("abc.commit", { role: "operator" })).toThrow();
    expect(() => assertAbcPermission("abc.policy-manage", { role: "operator" })).toThrow();
  });

  it("value method marks incomplete without cost (not zero)", () => {
    seedOutbound(productA, 10, "2026-03-01T10:00:00.000Z", "vc");
    const policy = abc.savePolicy({
      warehouseId,
      classificationMethod: "OUTBOUND_VALUE",
    });
    const run = abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "preview",
      periodEnd: "2026-07-01T00:00:00.000Z",
    });
    const page = abc.listProductMetrics({ warehouseId, runId: run.id, pageSize: 50 });
    const row = page.items.find((i) => i.productReference === "SKU-A");
    expect(row?.unitCost).toBeNull();
    expect(row?.currentStockValue).toBeNull();
  });

  it("dashboard returns ABC counts after commit", () => {
    seedOutbound(productA, 50, "2026-03-01T10:00:00.000Z", "d1");
    seedOutbound(productB, 5, "2026-03-02T10:00:00.000Z", "d2");
    const policy = abc.ensureDefaultPolicy(warehouseId);
    abc.run({
      warehouseId,
      policyId: policy.id,
      mode: "commit",
      periodEnd: "2026-07-01T00:00:00.000Z",
    });
    const dash = abc.dashboard(warehouseId);
    expect((dash.countA ?? 0) + (dash.countB ?? 0) + (dash.countC ?? 0) + dash.countUnclassified).toBeGreaterThan(
      0,
    );
  });
});
