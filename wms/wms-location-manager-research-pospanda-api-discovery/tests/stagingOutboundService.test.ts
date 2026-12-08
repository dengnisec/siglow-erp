import { beforeEach, describe, expect, it } from "vitest";
import { openMemoryDatabase, type SqliteDatabase } from "../src/db/index.js";
import { ProductRepository } from "../src/db/repositories/ProductRepository.js";
import { WarehouseRepository } from "../src/db/repositories/WarehouseRepository.js";
import { ValidationError } from "../src/db/validation.js";
import { IntegrationService } from "../src/services/integration/IntegrationService.js";
import { StagingOutboundService } from "../src/services/integration/StagingOutboundService.js";
import type { NormalizedSalesOrder } from "../src/services/integration/adapters/erpOrderAdapterTypes.js";

function makeOrder(overrides: Partial<NormalizedSalesOrder> = {}): NormalizedSalesOrder {
  const order: NormalizedSalesOrder = {
    externalOrderId: "SO-1",
    externalOrderNo: "SO-1",
    externalRevision: "1",
    externalStatus: "open",
    mappedAction: "upsert",
    orderDate: "2026-01-01",
    requiredShipDate: null,
    warehouseCode: null,
    customerCode: "CUST-1",
    customerName: "Acme",
    shippingName: null,
    shippingAddress1: null,
    shippingAddress2: null,
    shippingCity: null,
    shippingPostcode: null,
    shippingProvince: null,
    shippingCountry: null,
    shippingPhone: null,
    shippingEmail: null,
    notes: null,
    lines: [
      {
        externalLineId: "L1",
        lineNo: 1,
        productReference: "REF-1",
        barcode: null,
        description: "Widget",
        orderedQuantity: 2,
        unitOfMeasure: "PCS",
      },
    ],
    rawPayload: null,
    ...overrides,
  };
  order.rawPayload = order.rawPayload ?? { ...order, rawPayload: undefined };
  return order;
}

describe("StagingOutboundService", () => {
  let db: SqliteDatabase;
  let integration: IntegrationService;
  let staging: StagingOutboundService;
  let products: ProductRepository;
  let warehouses: WarehouseRepository;
  let sourceId: number;
  let jobId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    integration = new IntegrationService(db);
    staging = new StagingOutboundService(db);
    products = new ProductRepository(db);
    warehouses = new WarehouseRepository(db);
    const source = integration.createSource({
      sourceCode: "FOLDER-ERP-1",
      sourceName: "Folder ERP",
      sourceType: "erp",
      connectionMode: "folder",
      adapterCode: "folder_csv_sales_order",
    });
    sourceId = source.id;
    const job = integration.createJob({
      sourceId,
      direction: "inbound",
      entityType: "sales_order",
      triggerType: "manual",
    });
    integration.startJob(job.id);
    jobId = job.id;
  });

  function upsert(
    order: NormalizedSalesOrder,
    defaultWarehouseId: number | null = null,
    importFilename?: string | null,
  ) {
    return staging.upsertFromNormalizedOrder({
      sourceId,
      jobId,
      order,
      sourceDefaultWarehouseId: defaultWarehouseId,
      ...(importFilename != null ? { importFilename } : {}),
    });
  }

  it("keeps ERP notes on staging and does not overwrite them with the ingest filename", () => {
    const result = upsert(makeOrder({ notes: "from file column" }), null, "YGO2608190173.xls");
    expect(result.order!.notes).toBe("from file column");
  });

  it("allocates STGOUT-YYYYMMDD-###### order numbers and creates with needs_review when no product/warehouse match", () => {
    const result = upsert(makeOrder());
    expect(result.outcome).toBe("created");
    expect(result.order!.order_no).toMatch(/^STGOUT-\d{8}-\d{6}$/);
    expect(result.order!.status).toBe("needs_review");
  });

  it("matches product by reference and warehouse by source default -> status ready", () => {
    const product = products.create({ reference: "REF-1", name: "Widget" });
    const warehouse = warehouses.create({ code: "WH1", name: "Main" });
    const result = upsert(makeOrder(), warehouse.id);
    expect(result.order!.status).toBe("ready");
    expect(result.order!.warehouse_id).toBe(warehouse.id);
    expect(result.order!.warehouse_match_source).toBe("source_default");
    const lines = staging.getLines(result.order!.id);
    expect(lines[0]!.product_id).toBe(product.id);
    expect(lines[0]!.match_status).toBe("matched");
  });

  it("explicit warehouse_code wins over source default", () => {
    warehouses.create({ code: "WHDEFAULT", name: "Default" });
    const explicit = warehouses.create({ code: "WHX", name: "Explicit" });
    const defaultWh = warehouses.create({ code: "WHDEF2", name: "Default2" });
    const result = upsert(makeOrder({ warehouseCode: "WHX" }), defaultWh.id);
    expect(result.order!.warehouse_id).toBe(explicit.id);
    expect(result.order!.warehouse_match_source).toBe("explicit");
  });

  it("flags reference/barcode conflict when they resolve to different products", () => {
    const p1 = products.create({ reference: "REF-1", name: "A", barcode: "BAR-A" });
    const p2 = products.create({ reference: "REF-2", name: "B", barcode: "BAR-B" });
    expect(p1.id).not.toBe(p2.id);
    const order = makeOrder({
      lines: [
        {
          externalLineId: "L1",
          lineNo: 1,
          productReference: "REF-1",
          barcode: "BAR-B",
          description: null,
          orderedQuantity: 1,
          unitOfMeasure: null,
        },
      ],
    });
    const result = upsert(order);
    expect(result.order!.status).toBe("conflict");
    const lines = staging.getLines(result.order!.id);
    expect(lines[0]!.match_status).toBe("reference_barcode_conflict");
    expect(lines[0]!.product_id).toBeNull();
  });

  it("archived products are never auto-matched (needs_review, not auto-created)", () => {
    const product = products.create({ reference: "REF-1", name: "Widget" });
    products.archiveProduct({ id: product.id });
    const result = upsert(makeOrder());
    const lines = staging.getLines(result.order!.id);
    expect(lines[0]!.match_status).toBe("product_archived");
    expect(lines[0]!.product_id).toBeNull();
    expect(result.order!.status).toBe("needs_review");
  });

  it("unmatched warehouse code never falls back to picking an arbitrary warehouse", () => {
    warehouses.create({ code: "WHOTHER", name: "Other" });
    const result = upsert(makeOrder({ warehouseCode: "DOES-NOT-EXIST" }));
    expect(result.order!.warehouse_id).toBeNull();
    expect(result.order!.status).toBe("needs_review");
  });

  it("idempotency: identical payload on re-import is unchanged; revision advance updates; stale revision is ignored", () => {
    const first = upsert(makeOrder());
    expect(first.outcome).toBe("created");

    const unchanged = upsert(makeOrder());
    expect(unchanged.outcome).toBe("unchanged");

    const updated = upsert(
      makeOrder({ externalRevision: "2", customerName: "Acme Updated", rawPayload: null }),
    );
    expect(updated.outcome).toBe("updated");
    expect(updated.order!.customer_name).toBe("Acme Updated");

    const stale = upsert(
      makeOrder({ externalRevision: "1", customerName: "Should Not Apply", rawPayload: null }),
    );
    expect(stale.outcome).toBe("ignored");
    expect(stale.reason).toBe("stale_revision");
    expect(staging.getOrderById(updated.order!.id)!.customer_name).toBe("Acme Updated");
  });

  it("mappedAction=ignore does not create or touch a staging order", () => {
    const result = upsert(makeOrder({ mappedAction: "ignore" }));
    expect(result.outcome).toBe("ignored");
    expect(result.order).toBeNull();
  });

  it("mappedAction=cancel creates a cancelled order (with all lines cancelled) if none existed", () => {
    const result = upsert(makeOrder({ mappedAction: "cancel", externalStatus: "cancelled" }));
    expect(result.outcome).toBe("cancelled");
    expect(result.order!.status).toBe("cancelled");
    const lines = staging.getLines(result.order!.id);
    expect(lines.every((l) => l.line_status === "cancelled")).toBe(true);
  });

  it("mappedAction=cancel on an existing ready order cancels it and its lines", () => {
    products.create({ reference: "REF-1", name: "Widget" });
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    const created = upsert(makeOrder(), wh.id);
    expect(created.order!.status).toBe("ready");

    const cancelled = upsert(
      makeOrder({ mappedAction: "cancel", externalRevision: "2", externalStatus: "cancelled", rawPayload: null }),
      wh.id,
    );
    expect(cancelled.outcome).toBe("cancelled");
    expect(cancelled.order!.status).toBe("cancelled");
    const lines = staging.getLines(cancelled.order!.id);
    expect(lines.every((l) => l.line_status === "cancelled")).toBe(true);
  });

  it("cannot update a terminal (cancelled/rejected/promoted) order — reports conflict instead", () => {
    const created = upsert(makeOrder());
    staging.manualReview({ orderId: created.order!.id, reviewedBy: "tester" });
    upsert(makeOrder({ mappedAction: "cancel", externalRevision: "2", rawPayload: null }));

    const attemptUpdate = upsert(
      makeOrder({ externalRevision: "3", customerName: "New Name", rawPayload: null }),
    );
    expect(attemptUpdate.outcome).toBe("conflict");
    expect(attemptUpdate.reason).toBe("terminal_status_cancelled");
  });

  it("manualReview sets warehouse and per-line product match, and revalidates order status to ready", () => {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    const product = products.create({ reference: "OTHER-REF", name: "Manual Widget" });
    const created = upsert(makeOrder());
    expect(created.order!.status).toBe("needs_review");
    const lineId = staging.getLines(created.order!.id)[0]!.id;

    const detail = staging.manualReview({
      orderId: created.order!.id,
      warehouseId: wh.id,
      lineMatches: [{ lineId, productId: product.id }],
      reviewedBy: "alice",
      reason: "manual fix",
    });
    expect(detail.status).toBe("ready");
    expect(detail.warehouse_id).toBe(wh.id);
    expect(detail.warehouse_match_source).toBe("manual_review");
    expect(detail.reviewed_by).toBe("alice");
    expect(detail.lines[0]!.product_id).toBe(product.id);
    expect(detail.lines[0]!.match_status).toBe("manual_matched");
  });

  it("manualReview rejects touching a promoted or terminal order", () => {
    const created = upsert(makeOrder());
    upsert(makeOrder({ mappedAction: "cancel", externalRevision: "2", rawPayload: null }));
    expect(() => staging.manualReview({ orderId: created.order!.id, reviewedBy: "alice" })).toThrow(ValidationError);
  });

  it("cancelLine sets line_status=cancelled without deleting the row, and revalidates the order", () => {
    products.create({ reference: "REF-1", name: "Widget" });
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    const created = upsert(makeOrder(), wh.id);
    expect(created.order!.status).toBe("ready");
    const lineId = staging.getLines(created.order!.id)[0]!.id;

    const detail = staging.cancelLine({
      orderId: created.order!.id,
      lineId,
      cancelledBy: "bob",
      reason: "customer removed item",
    });
    expect(detail.lines).toHaveLength(1);
    expect(detail.lines[0]!.line_status).toBe("cancelled");
  });

  it("listOrders paginates with a created_at/id keyset cursor", () => {
    for (let i = 0; i < 3; i += 1) {
      upsert(makeOrder({ externalOrderId: `SO-${i}`, externalOrderNo: `SO-${i}`, rawPayload: null }));
    }
    const page1 = staging.listOrders({ filter: { sourceId }, pageSize: 2 });
    expect(page1.rows).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = staging.listOrders({ filter: { sourceId }, pageSize: 2, cursor: page1.nextCursor ?? null });
    expect(page2.rows).toHaveLength(1);
    expect(page2.hasMore).toBe(false);

    const allIds = [...page1.rows, ...page2.rows].map((r) => r.id);
    expect(new Set(allIds).size).toBe(3);
  });
});
