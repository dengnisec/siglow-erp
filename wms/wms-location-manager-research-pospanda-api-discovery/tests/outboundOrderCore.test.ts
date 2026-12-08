import { beforeEach, describe, expect, it } from "vitest";
import { openMemoryDatabase, type SqliteDatabase } from "../src/db/index.js";
import { ProductRepository } from "../src/db/repositories/ProductRepository.js";
import { WarehouseRepository } from "../src/db/repositories/WarehouseRepository.js";
import { NotFoundError, ValidationError } from "../src/db/validation.js";
import { OutboundOrderCoreService } from "../src/services/outbound/OutboundOrderCoreService.js";
import type { CreateManualOutboundOrderInput } from "../src/services/outbound/outboundOrderCoreTypes.js";

describe("OutboundOrderCoreService (Stage 19.1)", () => {
  let db: SqliteDatabase;
  let core: OutboundOrderCoreService;
  let products: ProductRepository;
  let warehouses: WarehouseRepository;
  let warehouseId: number;
  let productId: number;
  let productId2: number;

  function inventoryTransactionCount(): number {
    return (
      db.prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`).get() as {
        c: number;
      }
    ).c;
  }

  function makeManualInput(
    overrides: Partial<CreateManualOutboundOrderInput> = {},
  ): CreateManualOutboundOrderInput {
    return {
      warehouseId,
      lines: [{ productId, orderedQuantity: 5 }],
      createdBy: "tester",
      ...overrides,
    };
  }

  beforeEach(() => {
    db = openMemoryDatabase();
    core = new OutboundOrderCoreService(db);
    products = new ProductRepository(db);
    warehouses = new WarehouseRepository(db);
    warehouseId = warehouses.create({ code: "WH1", name: "Main" }).id;
    productId = products.create({ reference: "P1", name: "Product 1" }).id;
    productId2 = products.create({ reference: "P2", name: "Product 2" }).id;
  });

  describe("createManual", () => {
    it("creates a draft order with OUT-YYYYMMDD-###### numbering, zero execution quantities", () => {
      const detail = core.createManual(makeManualInput());
      expect(detail.order.order_no).toMatch(/^OUT-\d{8}-\d{6}$/);
      expect(detail.order.status).toBe("draft");
      expect(detail.order.order_type).toBe("manual");
      expect(detail.order.total_lines).toBe(1);
      expect(detail.order.total_ordered_quantity).toBe(5);
      expect(detail.items).toHaveLength(1);
      expect(detail.items[0]!.ordered_quantity).toBe(5);
      expect(detail.items[0]!.allocated_quantity).toBe(0);
      expect(detail.items[0]!.picked_quantity).toBe(0);
      expect(detail.items[0]!.shipped_quantity).toBe(0);
      expect(detail.items[0]!.location_id).toBeNull();
      expect(detail.events).toHaveLength(1);
      expect(detail.events[0]!.event_type).toBe("order_created");
      expect(inventoryTransactionCount()).toBe(0);
    });

    it("allocates unique, increasing order numbers across multiple orders", () => {
      const a = core.createManual(makeManualInput());
      const b = core.createManual(makeManualInput());
      expect(a.order.order_no).not.toBe(b.order.order_no);
    });

    it("supports multiple lines and recalculates totals", () => {
      const detail = core.createManual(
        makeManualInput({
          lines: [
            { productId, orderedQuantity: 3 },
            { productId: productId2, orderedQuantity: 7 },
          ],
        }),
      );
      expect(detail.order.total_lines).toBe(2);
      expect(detail.order.total_ordered_quantity).toBe(10);
    });

    it("rejects an order with no lines", () => {
      expect(() => core.createManual(makeManualInput({ lines: [] }))).toThrow(
        /ORDER_MUST_HAVE_AT_LEAST_ONE_LINE/,
      );
    });

    it("rejects an unknown product", () => {
      expect(() =>
        core.createManual(makeManualInput({ lines: [{ productId: 999999, orderedQuantity: 1 }] })),
      ).toThrow(/UNKNOWN_PRODUCT/);
    });

    it("rejects an unknown warehouse", () => {
      expect(() => core.createManual(makeManualInput({ warehouseId: 999999 }))).toThrow(
        /WAREHOUSE_NOT_FOUND/,
      );
    });

    it("rejects a non-positive or non-integer ordered quantity", () => {
      expect(() =>
        core.createManual(makeManualInput({ lines: [{ productId, orderedQuantity: 0 }] })),
      ).toThrow(ValidationError);
      expect(() =>
        core.createManual(makeManualInput({ lines: [{ productId, orderedQuantity: 1.5 }] })),
      ).toThrow(ValidationError);
    });
  });

  describe("update", () => {
    it("updates header fields while draft/ready/on_hold", () => {
      const created = core.createManual(makeManualInput());
      const updated = core.update({
        id: created.order.id,
        customerName: "Acme Corp",
        notes: "handle with care",
        updatedBy: "alice",
      });
      expect(updated.order.customer_name).toBe("Acme Corp");
      expect(updated.order.notes).toBe("handle with care");
      expect(updated.events.some((e) => e.event_type === "order_updated")).toBe(true);
    });

    it("rejects updates once the order is cancelled", () => {
      const created = core.createManual(makeManualInput());
      core.cancel(created.order.id, "bob");
      expect(() => core.update({ id: created.order.id, notes: "too late" })).toThrow(
        /ORDER_STATUS_NOT_EDITABLE/,
      );
    });

    it("throws NotFoundError for a missing order", () => {
      expect(() => core.update({ id: 999999, notes: "x" })).toThrow(NotFoundError);
    });
  });

  describe("status machine: setReady / hold / release / cancel", () => {
    it("draft -> ready via setReady", () => {
      const created = core.createManual(makeManualInput());
      const ready = core.setReady(created.order.id, "alice");
      expect(ready.order.status).toBe("ready");
      expect(ready.events.some((e) => e.event_type === "order_ready")).toBe(true);
    });

    it("setReady rejects an already-ready order", () => {
      const created = core.createManual(makeManualInput());
      core.setReady(created.order.id);
      expect(() => core.setReady(created.order.id)).toThrow(/ORDER_STATUS_INVALID/);
    });

    it("hold from ready, then release restores the prior status", () => {
      const created = core.createManual(makeManualInput());
      core.setReady(created.order.id);
      const held = core.hold(created.order.id, "alice", "customer requested pause");
      expect(held.order.status).toBe("on_hold");
      expect(held.order.on_hold_by).toBe("alice");
      expect(held.order.on_hold_reason).toBe("customer requested pause");

      const released = core.release(held.order.id, "alice");
      expect(released.order.status).toBe("ready");
      expect(released.order.on_hold_at).toBeNull();
      expect(released.order.on_hold_by).toBeNull();
    });

    it("hold from draft, then release restores draft", () => {
      const created = core.createManual(makeManualInput());
      core.hold(created.order.id, "alice");
      const released = core.release(created.order.id, "alice");
      expect(released.order.status).toBe("draft");
    });

    it("release rejects an order that is not on_hold", () => {
      const created = core.createManual(makeManualInput());
      expect(() => core.release(created.order.id)).toThrow(/ORDER_STATUS_INVALID/);
    });

    it("cancel from draft sets status=cancelled and cancels all lines, without touching inventory", () => {
      const created = core.createManual(makeManualInput());
      const cancelled = core.cancel(created.order.id, "alice", "customer cancelled");
      expect(cancelled.order.status).toBe("cancelled");
      expect(cancelled.order.cancelled_by).toBe("alice");
      expect(cancelled.order.cancelled_reason).toBe("customer cancelled");
      expect(cancelled.items.every((i) => i.line_status === "cancelled")).toBe(true);
      expect(inventoryTransactionCount()).toBe(0);
      // No physical delete: the order row still exists with full history.
      expect(core.getOrder(created.order.id)).not.toBeNull();
      expect(core.listEvents(created.order.id).length).toBeGreaterThan(0);
    });

    it("cancel rejects an order once it has execution progress", () => {
      const created = core.createManual(makeManualInput());
      db.prepare(`UPDATE outbound_order_items SET allocated_quantity = 1 WHERE order_id = ?`).run(
        created.order.id,
      );
      expect(() => core.cancel(created.order.id, "alice")).toThrow(/ORDER_HAS_EXECUTION_PROGRESS/);
    });

    it("cancel rejects a terminal (already cancelled) order", () => {
      const created = core.createManual(makeManualInput());
      core.cancel(created.order.id, "alice");
      expect(() => core.cancel(created.order.id, "alice")).toThrow(/ORDER_STATUS_INVALID/);
    });

    it("never calls InventoryService for any Stage 19.1 write path", () => {
      const created = core.createManual(makeManualInput());
      core.setReady(created.order.id);
      core.hold(created.order.id, "alice");
      core.release(created.order.id, "alice");
      core.update({ id: created.order.id, notes: "n" });
      core.cancel(created.order.id, "alice");
      expect(inventoryTransactionCount()).toBe(0);
    });
  });

  describe("listOrders / getDetail", () => {
    it("keyset-paginates results ordered by created_at desc, id desc", () => {
      for (let i = 0; i < 3; i += 1) {
        core.createManual(makeManualInput());
      }
      const page1 = core.listOrders({ pageSize: 2 });
      expect(page1.rows).toHaveLength(2);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextCursor).not.toBeNull();

      const page2 = core.listOrders({ pageSize: 2, cursor: page1.nextCursor ?? null });
      expect(page2.rows).toHaveLength(1);
      expect(page2.hasMore).toBe(false);

      const allIds = [...page1.rows, ...page2.rows].map((r) => r.id);
      expect(new Set(allIds).size).toBe(3);
    });

    it("filters by status, warehouseId, and conflictOnly", () => {
      const a = core.createManual(makeManualInput());
      const b = core.createManual(makeManualInput());
      core.setReady(b.order.id);
      db.prepare(`UPDATE outbound_orders SET status = 'conflict' WHERE id = ?`).run(a.order.id);

      const readyOnly = core.listOrders({ filter: { status: "ready" } });
      expect(readyOnly.rows.map((r) => r.id)).toEqual([b.order.id]);

      const conflictOnly = core.listOrders({ filter: { conflictOnly: true } });
      expect(conflictOnly.rows.map((r) => r.id)).toEqual([a.order.id]);

      const byWarehouse = core.listOrders({ filter: { warehouseId } });
      expect(byWarehouse.rows.length).toBeGreaterThanOrEqual(2);
    });

    it("getDetail returns null for a missing order", () => {
      expect(core.getDetail(999999)).toBeNull();
    });

    it("getDetail includes items, events, and relations", () => {
      const created = core.createManual(makeManualInput());
      const detail = core.getDetail(created.order.id)!;
      expect(detail.order.id).toBe(created.order.id);
      expect(detail.items).toHaveLength(1);
      expect(detail.events.length).toBeGreaterThan(0);
      expect(detail.relations).toEqual([]);
    });
  });
});
