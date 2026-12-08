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

describe("InventoryService correction / reverse", () => {
  let db: SqliteDatabase;
  let inventory: InventoryService;
  let productId: number;
  let locationId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    inventory = new InventoryService(db);
    const warehouse = new WarehouseRepository(db).create({
      code: "WH-C",
      name: "Correction warehouse",
    });
    locationId = new LocationRepository(db).create({
      warehouse_id: warehouse.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    }).id;
    productId = new ProductRepository(db).create({
      reference: "COR-1",
      name: "Correction product",
    }).id;
  });

  function inbound(quantity: number, sourceRef = "INB-1") {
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

  it("previewCorrection reports current stock and proposed reverse delta", () => {
    const { transactionId } = inbound(10);
    const preview = inventory.previewCorrection({ originalTransactionId: transactionId });
    expect(preview.currentQuantity).toBe(10);
    expect(preview.alreadyReversed).toBe(false);
    expect(preview.proposedDeltaForReverse).toBe(-10);
  });

  it("createCorrection reverse applies -original delta against current stock", () => {
    const { transactionId } = inbound(10);
    const result = inventory.createCorrection({
      originalTransactionId: transactionId,
      mode: "reverse",
      reasonCode: "OPERATOR_ERROR",
      operatorId: "op-1",
    });
    expect(result.quantityDelta).toBe(-10);
    expect(result.quantityAfter).toBe(0);
    expect(result.relationType).toBe("reverses");

    const relation = db
      .prepare(
        `SELECT * FROM inventory_transaction_relations WHERE from_transaction_id = ?`,
      )
      .get(transactionId) as { relation_type: string; to_transaction_id: number };
    expect(relation.relation_type).toBe("reverses");
    expect(relation.to_transaction_id).toBe(result.transactionId);

    const ledgerRow = db
      .prepare(`SELECT transaction_type, source_type FROM inventory_transactions WHERE id = ?`)
      .get(result.transactionId) as { transaction_type: string; source_type: string };
    expect(ledgerRow.transaction_type).toBe("correction");
    expect(ledgerRow.source_type).toBe("correction");
  });

  it("never mutates the original transaction row", () => {
    const { transactionId } = inbound(10);
    const before = db
      .prepare("SELECT * FROM inventory_transactions WHERE id = ?")
      .get(transactionId);
    inventory.createCorrection({
      originalTransactionId: transactionId,
      mode: "reverse",
      reasonCode: "OPERATOR_ERROR",
    });
    const after = db
      .prepare("SELECT * FROM inventory_transactions WHERE id = ?")
      .get(transactionId);
    expect(after).toEqual(before);
  });

  it("rejects a duplicate reverse of the same original transaction", () => {
    const { transactionId } = inbound(10);
    inventory.createCorrection({
      originalTransactionId: transactionId,
      mode: "reverse",
      reasonCode: "OPERATOR_ERROR",
    });
    expect(() =>
      inventory.createCorrection({
        originalTransactionId: transactionId,
        mode: "reverse",
        reasonCode: "OPERATOR_ERROR",
      }),
    ).toThrow(ValidationError);
  });

  it("allows multiple corrections against the same original transaction", () => {
    const { transactionId } = inbound(10);
    inventory.createCorrection({
      originalTransactionId: transactionId,
      mode: "correction",
      requestedDelta: 5,
      reasonCode: "RECOUNT",
    });
    const second = inventory.createCorrection({
      originalTransactionId: transactionId,
      mode: "correction",
      requestedDelta: -3,
      reasonCode: "RECOUNT",
    });
    expect(second.quantityAfter).toBe(12);
  });

  it("correction requires a non-zero requestedDelta", () => {
    const { transactionId } = inbound(10);
    expect(() =>
      inventory.createCorrection({
        originalTransactionId: transactionId,
        mode: "correction",
        requestedDelta: 0,
        reasonCode: "RECOUNT",
      }),
    ).toThrow(ValidationError);
  });

  it("reverse fails with STOCK_CHANGED when current stock cannot absorb the reverse", () => {
    const { transactionId } = inbound(10);
    // Drain stock via outbound so a reverse of the +10 inbound would go negative.
    inventory.decreaseInventory({
      productId,
      locationId,
      quantity: 10,
      audit: {
        transactionType: "outbound",
        sourceType: "outbound_order",
        sourceRef: "OUT-1",
        sourceId: 2,
      },
    });
    expect(() =>
      inventory.createCorrection({
        originalTransactionId: transactionId,
        mode: "reverse",
        reasonCode: "OPERATOR_ERROR",
      }),
    ).toThrow(ValidationError);
  });

  it("createCorrection requires reasonCode", () => {
    const { transactionId } = inbound(10);
    expect(() =>
      inventory.createCorrection({
        originalTransactionId: transactionId,
        mode: "reverse",
        reasonCode: "",
      }),
    ).toThrow(ValidationError);
  });
});
