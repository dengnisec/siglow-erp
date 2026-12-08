import { beforeEach, describe, expect, it } from "vitest";
import { openMemoryDatabase, type SqliteDatabase } from "../src/db/index.js";
import { ProductRepository } from "../src/db/repositories/ProductRepository.js";
import { WarehouseRepository } from "../src/db/repositories/WarehouseRepository.js";
import { NotFoundError, ValidationError } from "../src/db/validation.js";
import { IntegrationService } from "../src/services/integration/IntegrationService.js";
import { StagingOutboundService } from "../src/services/integration/StagingOutboundService.js";
import { StagingPromotionService } from "../src/services/integration/StagingPromotionService.js";
import { OutboundOrderCoreService } from "../src/services/outbound/OutboundOrderCoreService.js";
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
    shippingName: "Acme Warehouse",
    shippingAddress1: "1 Main St",
    shippingAddress2: null,
    shippingCity: "Springfield",
    shippingPostcode: "00100",
    shippingProvince: null,
    shippingCountry: "IT",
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

describe("StagingPromotionService (Stage 19.1)", () => {
  let db: SqliteDatabase;
  let integration: IntegrationService;
  let staging: StagingOutboundService;
  let promotion: StagingPromotionService;
  let outboundCore: OutboundOrderCoreService;
  let products: ProductRepository;
  let warehouses: WarehouseRepository;
  let sourceId: number;
  let jobId: number;
  let warehouseId: number;
  let productId: number;

  function inventoryTransactionCount(): number {
    return (
      db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as {
        c: number;
      }
    ).c;
  }

  beforeEach(() => {
    db = openMemoryDatabase();
    integration = new IntegrationService(db);
    staging = new StagingOutboundService(db);
    promotion = new StagingPromotionService(db);
    outboundCore = new OutboundOrderCoreService(db);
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
    warehouseId = warehouses.create({ code: "WH1", name: "Main" }).id;
    productId = products.create({ reference: "REF-1", name: "Widget" }).id;
  });

  function upsert(order: NormalizedSalesOrder, defaultWarehouseId: number | null = warehouseId) {
    return staging.upsertFromNormalizedOrder({ sourceId, jobId, order, sourceDefaultWarehouseId: defaultWarehouseId });
  }

  function createReadyStagingOrder(overrides: Partial<NormalizedSalesOrder> = {}): number {
    const result = upsert(makeOrder(overrides));
    expect(result.order!.status).toBe("ready");
    return result.order!.id;
  }

  describe("preview", () => {
    it("is valid for a ready staging order with matched lines", () => {
      const id = createReadyStagingOrder();
      const preview = promotion.preview(id);
      expect(preview.valid).toBe(true);
      expect(preview.issues).toEqual([]);
    });

    it("is invalid when the staging order is not ready (needs_review)", () => {
      const result = upsert(makeOrder(), null); // no warehouse match => needs_review
      const preview = promotion.preview(result.order!.id);
      expect(preview.valid).toBe(false);
      expect(preview.issues.some((i) => i.includes("STAGING_ORDER_NOT_READY"))).toBe(true);
    });

    it("is invalid when a matched product has since been archived", () => {
      const id = createReadyStagingOrder();
      products.archiveProduct({ id: productId });
      const preview = promotion.preview(id);
      expect(preview.valid).toBe(false);
      expect(preview.issues.some((i) => i.includes("LINE_PRODUCT_ARCHIVED"))).toBe(true);
    });

    it("throws NotFoundError for an unknown staging order id", () => {
      expect(() => promotion.preview(999999)).toThrow(NotFoundError);
    });
  });

  describe("promote", () => {
    it("creates a formal outbound order with snapshots, relation, event, and repoints the external link", () => {
      const stagingId = createReadyStagingOrder();
      const stagingBefore = staging.getOrderDetail(stagingId)!;

      const detail = promotion.promote({ stagingOrderId: stagingId, actor: "alice" });

      expect(detail.order.order_type).toBe("promoted");
      expect(detail.order.status).toBe("ready");
      expect(detail.order.staging_order_id).toBe(stagingId);
      expect(detail.order.customer_name).toBe("Acme");
      expect(detail.order.shipping_city).toBe("Springfield");
      expect(detail.order.external_order_id).toBe("SO-1");
      expect(detail.order.total_lines).toBe(1);
      expect(detail.order.total_ordered_quantity).toBe(2);
      expect(detail.items[0]!.product_id).toBe(productId);
      expect(detail.items[0]!.ordered_quantity).toBe(2);
      expect(detail.items[0]!.allocated_quantity).toBe(0);
      expect(detail.items[0]!.picked_quantity).toBe(0);
      expect(detail.items[0]!.location_id).toBeNull();

      expect(detail.relations).toHaveLength(1);
      expect(detail.relations[0]!.relation_type).toBe("promoted_from_staging");
      expect(detail.relations[0]!.from_entity_type).toBe("staging_outbound_order");
      expect(detail.relations[0]!.from_entity_id).toBe(stagingId);

      expect(detail.events.some((e) => e.event_type === "promoted_from_staging")).toBe(true);

      const stagingAfter = staging.getOrderDetail(stagingId)!;
      expect(stagingAfter.status).toBe("promoted");
      expect(stagingAfter.promoted_by).toBe("alice");
      expect(stagingAfter.promoted_outbound_order_id).toBe(detail.order.id);
      expect(stagingAfter.promoted_at).toBeTruthy();
      expect(stagingAfter.updated_at).not.toBe(stagingBefore.updated_at);

      const link = db
        .prepare(
          `SELECT wms_entity_type, wms_entity_id FROM external_entity_links
           WHERE source_id = ? AND external_entity_type = 'sales_order' AND external_entity_id = ?
             AND ifnull(external_line_id, '') = ''`,
        )
        .get(sourceId, "SO-1") as { wms_entity_type: string; wms_entity_id: number };
      expect(link.wms_entity_type).toBe("outbound_order");
      expect(link.wms_entity_id).toBe(detail.order.id);

      expect(inventoryTransactionCount()).toBe(0);
    });

    it("resolves original ingest filename onto the promoted outbound order", () => {
      const ts = new Date().toISOString();
      db.prepare(
        `INSERT INTO integration_ingest_files (
           source_id, original_filename, file_hash, file_size, schema_version, row_count,
           status, discovered_at, integration_job_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'processed', ?, ?, ?, ?)`,
      ).run(sourceId, "YGO2608190173.xls", "hash-ygo-1", 100, "v1", 1, ts, jobId, ts, ts);

      const stagingId = createReadyStagingOrder({ notes: "erp note" });
      const detail = promotion.promote({ stagingOrderId: stagingId, actor: "alice" });
      expect(detail.order.import_filename).toBe("YGO2608190173");
      expect(detail.order.notes).toBe("erp note");
    });

    it("falls back to a filename stored in staging notes and strips the extension", () => {
      const stagingId = createReadyStagingOrder({ notes: "YGO2608190173.xls" });
      const detail = promotion.promote({ stagingOrderId: stagingId, actor: "alice" });
      expect(detail.order.import_filename).toBe("YGO2608190173");
      expect(detail.order.notes).toBe("YGO2608190173.xls");
    });

    it("only promotes active lines, skipping cancelled ones", () => {
      const created = upsert(
        makeOrder({
          lines: [
            { externalLineId: "L1", lineNo: 1, productReference: "REF-1", barcode: null, description: null, orderedQuantity: 2, unitOfMeasure: null },
            { externalLineId: "L2", lineNo: 2, productReference: "REF-1", barcode: null, description: null, orderedQuantity: 3, unitOfMeasure: null },
          ],
        }),
      );
      const lineId2 = staging.getLines(created.order!.id).find((l) => l.external_line_id === "L2")!.id;
      staging.cancelLine({ orderId: created.order!.id, lineId: lineId2, cancelledBy: "bob" });

      const detail = promotion.promote({ stagingOrderId: created.order!.id, actor: "alice" });
      expect(detail.items).toHaveLength(1);
      expect(detail.items[0]!.external_line_id).toBe("L1");
    });

    it("is idempotent: promoting twice never creates a duplicate formal order", () => {
      const stagingId = createReadyStagingOrder();
      const first = promotion.promote({ stagingOrderId: stagingId, actor: "alice" });
      const second = promotion.promote({ stagingOrderId: stagingId, actor: "alice" });
      expect(second.order.id).toBe(first.order.id);

      const count = (
        db.prepare(`SELECT COUNT(*) AS c FROM outbound_orders WHERE staging_order_id = ?`).get(stagingId) as {
          c: number;
        }
      ).c;
      expect(count).toBe(1);
    });

    it("is safe under sequential concurrent promote calls (unique staging_order_id)", () => {
      const stagingId = createReadyStagingOrder();
      const results = [
        promotion.promote({ stagingOrderId: stagingId, actor: "alice" }),
        promotion.promote({ stagingOrderId: stagingId, actor: "bob" }),
        promotion.promote({ stagingOrderId: stagingId, actor: "carol" }),
      ];
      const ids = new Set(results.map((r) => r.order.id));
      expect(ids.size).toBe(1);
    });

    it("rejects promoting a staging order that is not ready", () => {
      const result = upsert(makeOrder(), null);
      expect(() => promotion.promote({ stagingOrderId: result.order!.id, actor: "alice" })).toThrow(
        /STAGING_ORDER_NOT_READY_FOR_PROMOTION/,
      );
    });

    it("rejects promotion when a matched product has since been archived", () => {
      const stagingId = createReadyStagingOrder();
      products.archiveProduct({ id: productId });
      expect(() => promotion.promote({ stagingOrderId: stagingId, actor: "alice" })).toThrow(
        /LINE_PRODUCT_ARCHIVED/,
      );
    });

    it("requires a non-empty actor", () => {
      const stagingId = createReadyStagingOrder();
      expect(() => promotion.promote({ stagingOrderId: stagingId, actor: "" })).toThrow(ValidationError);
    });

    it("throws NotFoundError for an unknown staging order id", () => {
      expect(() => promotion.promote({ stagingOrderId: 999999, actor: "alice" })).toThrow(NotFoundError);
    });

    it("enforces optimistic concurrency via expectedUpdatedAt", () => {
      const stagingId = createReadyStagingOrder();
      const staleUpdatedAt = staging.getOrderById(stagingId)!.updated_at;
      // Mutate updated_at underneath the caller to simulate a concurrent change.
      db.prepare(`UPDATE staging_outbound_orders SET updated_at = '2099-01-01T00:00:00.000Z' WHERE id = ?`).run(
        stagingId,
      );
      expect(() =>
        promotion.promote({ stagingOrderId: stagingId, actor: "alice", expectedUpdatedAt: staleUpdatedAt }),
      ).toThrow(/STAGING_ORDER_CHANGED/);
    });
  });

  describe("applyErpOrderUpdate", () => {
    it("applies changes while the formal order is still editable with zero execution progress", () => {
      const stagingId = createReadyStagingOrder();
      const promoted = promotion.promote({ stagingOrderId: stagingId, actor: "alice" });

      const result = promotion.applyErpOrderUpdate({
        outboundOrderId: promoted.order.id,
        actor: "erp",
        changes: { customerName: "Acme Updated", notes: "erp note" },
      });
      expect(result.outcome).toBe("applied");
      expect(result.order.customer_name).toBe("Acme Updated");
      expect(result.order.notes).toBe("erp note");
      expect(result.order.status).toBe("ready");
    });

    it("flags conflict instead of mutating once the order has execution progress", () => {
      const stagingId = createReadyStagingOrder();
      const promoted = promotion.promote({ stagingOrderId: stagingId, actor: "alice" });
      db.prepare(`UPDATE outbound_order_items SET allocated_quantity = 1 WHERE order_id = ?`).run(
        promoted.order.id,
      );

      const result = promotion.applyErpOrderUpdate({
        outboundOrderId: promoted.order.id,
        actor: "erp",
        changes: { customerName: "Should Not Apply" },
      });
      expect(result.outcome).toBe("conflict");
      expect(result.order.status).toBe("conflict");
      expect(result.order.customer_name).not.toBe("Should Not Apply");
      const events = outboundCore.listEvents(promoted.order.id);
      expect(events.some((e) => e.event_type === "erp_conflict")).toBe(true);
    });

    it("flags conflict when the order status is not in the editable set (e.g. forced to picking)", () => {
      const stagingId = createReadyStagingOrder();
      const promoted = promotion.promote({ stagingOrderId: stagingId, actor: "alice" });
      db.prepare(`UPDATE outbound_orders SET status = 'picking' WHERE id = ?`).run(promoted.order.id);

      const result = promotion.applyErpOrderUpdate({
        outboundOrderId: promoted.order.id,
        actor: "erp",
        changes: { customerName: "Should Not Apply" },
      });
      expect(result.outcome).toBe("conflict");
      expect(result.order.status).toBe("conflict");
    });

    it("rejects updates against a terminal (completed/cancelled) order", () => {
      const stagingId = createReadyStagingOrder();
      const promoted = promotion.promote({ stagingOrderId: stagingId, actor: "alice" });
      outboundCore.cancel(promoted.order.id, "alice");
      expect(() =>
        promotion.applyErpOrderUpdate({
          outboundOrderId: promoted.order.id,
          actor: "erp",
          changes: { customerName: "x" },
        }),
      ).toThrow(/ORDER_TERMINAL/);
    });

    it("throws NotFoundError for an unknown outbound order id", () => {
      expect(() =>
        promotion.applyErpOrderUpdate({ outboundOrderId: 999999, actor: "erp", changes: {} }),
      ).toThrow(NotFoundError);
    });
  });

  describe("applyErpOrderCancel", () => {
    it("cancels the formal order while editable with zero execution progress", () => {
      const stagingId = createReadyStagingOrder();
      const promoted = promotion.promote({ stagingOrderId: stagingId, actor: "alice" });
      const result = promotion.applyErpOrderCancel({
        outboundOrderId: promoted.order.id,
        actor: "erp",
        reason: "customer cancelled in ERP",
      });
      expect(result.outcome).toBe("applied");
      expect(result.order.status).toBe("cancelled");
      expect(inventoryTransactionCount()).toBe(0);
    });

    it("flags conflict instead of cancelling once the order has execution progress", () => {
      const stagingId = createReadyStagingOrder();
      const promoted = promotion.promote({ stagingOrderId: stagingId, actor: "alice" });
      db.prepare(`UPDATE outbound_order_items SET picked_quantity = 1 WHERE order_id = ?`).run(
        promoted.order.id,
      );
      const result = promotion.applyErpOrderCancel({ outboundOrderId: promoted.order.id, actor: "erp" });
      expect(result.outcome).toBe("conflict");
      expect(result.order.status).toBe("conflict");
    });

    it("rejects cancelling a terminal (already cancelled) order", () => {
      const stagingId = createReadyStagingOrder();
      const promoted = promotion.promote({ stagingOrderId: stagingId, actor: "alice" });
      outboundCore.cancel(promoted.order.id, "alice");
      expect(() => promotion.applyErpOrderCancel({ outboundOrderId: promoted.order.id, actor: "erp" })).toThrow(
        /ORDER_TERMINAL/,
      );
    });

    it("throws NotFoundError for an unknown outbound order id", () => {
      expect(() => promotion.applyErpOrderCancel({ outboundOrderId: 999999, actor: "erp" })).toThrow(
        NotFoundError,
      );
    });
  });
});
