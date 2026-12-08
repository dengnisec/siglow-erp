import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { ValidationError } from "../src/db/validation.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import {
  InventoryAuditService,
  inventoryAuditCsvLine,
} from "../src/services/inventoryAudit/index.js";

describe("InventoryAuditService", () => {
  let db: SqliteDatabase;
  let audit: InventoryAuditService;
  let inventory: InventoryService;
  let productId: number;
  let locationId: number;
  let targetLocationId: number;
  let warehouseId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    audit = new InventoryAuditService(db);
    inventory = new InventoryService(db);
    const warehouse = new WarehouseRepository(db).create({
      code: "WH-A",
      name: "Audit warehouse",
    });
    warehouseId = warehouse.id;
    const locations = new LocationRepository(db);
    locationId = locations.create({
      warehouse_id: warehouse.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    targetLocationId = locations.create({
      warehouse_id: warehouse.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
      status: "active",
    }).id;
    productId = new ProductRepository(db).create({
      reference: "AUD-1",
      name: "Audit product",
    }).id;
  });

  function increase(quantity: number, sourceRef: string) {
    return inventory.increaseInventory({
      productId,
      locationId,
      quantity,
      audit: {
        transactionType: "inbound",
        sourceType: "inbound_order",
        sourceRef,
        sourceId: 1,
      },
    });
  }

  function insertLegacy(input: {
    productId?: number;
    locationId?: number;
    before: number | null;
    delta: number;
    after: number;
    createdAt: string;
    no: string;
  }) {
    db.prepare(
      `INSERT INTO inventory_transactions (
        product_id, location_id, batch_no, quantity_delta, quantity_after,
        source_type, source_ref, created_at, transaction_no, transaction_type,
        warehouse_id, quantity_before, revision_before, revision_after
      ) VALUES (?, ?, NULL, ?, ?, 'manual_adjustment', 'TEST', ?, ?, 'manual_adjustment',
        ?, ?, 0, 1)`,
    ).run(
      input.productId ?? productId,
      input.locationId ?? locationId,
      input.delta,
      input.after,
      input.createdAt,
      input.no,
      warehouseId,
      input.before,
    );
  }

  it("returns filter options and applies filters", () => {
    increase(3, "IN-001");
    const options = audit.filterOptions();
    expect(options.warehouses).toEqual([
      expect.objectContaining({ id: warehouseId, code: "WH-A" }),
    ]);
    expect(options.transactionTypes).toContain("inbound");

    expect(
      audit.listTransactionsPage({ productId, sourceRef: "IN-001" }).rows,
    ).toHaveLength(1);
    expect(
      audit.listTransactionsPage({ productId: productId + 999 }).rows,
    ).toHaveLength(0);
  });

  it("paginates and rejects non-whitelisted sorts", () => {
    increase(1, "IN-001");
    increase(1, "IN-002");
    increase(1, "IN-003");
    const page = audit.listTransactionsPage({}, 2, 2, {
      field: "created_at",
      direction: "desc",
    });
    expect(page.totalRows).toBe(3);
    expect(page.rows).toHaveLength(1);
    expect(page.pageCount).toBe(2);

    expect(() =>
      audit.listTransactionsPage({}, 1, 100, {
        field: "id" as never,
        direction: "desc",
      }),
    ).toThrow(ValidationError);
  });

  it("groups both transfer legs into one correlation event", () => {
    new ProductLocationRepository(db).create({
      product_id: productId,
      location_id: locationId,
      quantity: 10,
      batch_no: null,
    });
    const transfer = inventory.transferInventory({
      productId,
      sourceLocationId: locationId,
      targetLocationId,
      quantity: 4,
      sourceRef: "TR-001",
      sourceId: 77,
    });
    const events = audit.listEventsPage({});
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({
      grouping: "correlation",
      correlation_id: transfer.correlationId,
      transaction_count: 2,
      total_quantity_delta: 0,
    });
    expect(audit.getEventDetail(events.rows[0]!.key)?.transactions).toHaveLength(2);
  });

  it("detects timeline continuity, gaps, and unknown origins", () => {
    insertLegacy({
      before: 0,
      delta: 5,
      after: 5,
      createdAt: "2026-01-01T00:00:00.000Z",
      no: "T-1",
    });
    insertLegacy({
      before: 4,
      delta: 1,
      after: 5,
      createdAt: "2026-01-02T00:00:00.000Z",
      no: "T-2",
    });
    const broken = audit.timeline(productId, locationId, null);
    expect(broken.rows.map((row) => row.continuity)).toEqual(["ok", "gap"]);
    expect(broken.integrity).toBe("broken");

    const otherProduct = new ProductRepository(db).create({
      reference: "AUD-2",
      name: "Unknown origin",
    }).id;
    insertLegacy({
      productId: otherProduct,
      before: 8,
      delta: 2,
      after: 10,
      createdAt: "2026-01-03T00:00:00.000Z",
      no: "T-3",
    });
    const unknown = audit.timeline(otherProduct, locationId, "  ");
    expect(unknown.unknownOrigin).toBe(true);
    expect(unknown.rows[0]?.continuity).toBe("unknown_origin");
    expect(unknown.integrity).toBe("unknown_origin");
  });

  it("escapes spreadsheet formulas in CSV cells", () => {
    expect(inventoryAuditCsvLine(["=cmd()", "+1", "-2", "@x", "safe"]))
      .toBe("'=cmd(),'+1,'-2,'@x,safe\r\n");
  });

  it("enforces quantity and revision invariants on new writes", () => {
    const result = increase(5, "IN-INV");
    const detail = audit.getTransactionDetail(result.transactionId);
    expect(detail).toMatchObject({
      quantity_before: 0,
      quantity_delta: 5,
      quantity_after: 5,
      revision_before: 0,
      revision_after: 1,
      transaction_no: expect.stringMatching(/^INVTX-\d{8}-\d{6}$/),
    });
    expect(detail!.quantity_after).toBe(
      (detail!.quantity_before ?? 0) + detail!.quantity_delta,
    );
  });

  it("keeps quick-count-style zero-delta adjustments off the ledger", () => {
    new ProductLocationRepository(db).create({
      product_id: productId,
      location_id: locationId,
      quantity: 7,
      batch_no: null,
    });
    const result = inventory.adjustInventoryToQuantity({
      productId,
      locationId,
      expectedCurrentQuantity: 7,
      targetQuantity: 7,
      audit: {
        transactionType: "stocktake_adjustment",
        sourceType: "stocktake_order",
        sourceRef: "ST-ZERO",
      },
    });
    expect(result.transactionId).toBeNull();
    expect(audit.listTransactionsPage({ sourceRef: "ST-ZERO" }).totalRows).toBe(
      0,
    );
  });

  it("resolves source navigation whitelist safely", () => {
    increase(2, "IB-NAV");
    const row = audit.listTransactionsPage({ sourceRef: "IB-NAV" }).rows[0]!;
    const detail = audit.getTransactionDetail(row.id)!;
    expect(detail.navigation.kind).toBe("inbound");
    expect(detail.navigation.id).toBe(1);
  });
});
