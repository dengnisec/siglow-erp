import { randomUUID } from "node:crypto";
import type { SqliteDatabase } from "../../db/connection.js";
import { ProductLocationRepository } from "../../db/repositories/ProductLocationRepository.js";
import {
  InsufficientStockError,
  normalizeBatchNo,
  validateNonNegativeInt,
  validatePositiveInt,
  validateQuantityDelta,
  ValidationError,
} from "../../db/validation.js";
import type {
  AdjustInventoryToQuantityInput,
  CorrectionPreviewResult,
  CorrectionResult,
  CreateCorrectionInput,
  DecreaseInventoryInput,
  IncreaseInventoryInput,
  InventoryAuditContext,
  InventoryTransaction,
  ShipOutboundInput,
  ShipOutboundResult,
  TransferInventoryInput,
} from "./inventoryTypes.js";
import { legacySourceToTransactionType } from "./inventoryTypes.js";
import { InventoryAgingLayerService } from "../aging/InventoryAgingLayerService.js";
import type { AgingConsumeStrategy } from "../aging/agingTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

function dayStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function mapTx(row: Record<string, unknown>): InventoryTransaction {
  return {
    id: row.id as number,
    transaction_no: (row.transaction_no as string | null) ?? null,
    transaction_type: (row.transaction_type as string | null) ?? null,
    product_id: row.product_id as number,
    warehouse_id: (row.warehouse_id as number | null) ?? null,
    location_id: row.location_id as number,
    batch_no: (row.batch_no as string | null) ?? null,
    quantity_before: (row.quantity_before as number | null) ?? null,
    quantity_delta: row.quantity_delta as number,
    quantity_after: row.quantity_after as number,
    revision_before: (row.revision_before as number | null) ?? null,
    revision_after: (row.revision_after as number | null) ?? null,
    source_type: row.source_type as string,
    source_id: (row.source_id as number | null) ?? null,
    source_ref: row.source_ref as string,
    source_line_id: (row.source_line_id as number | null) ?? null,
    correlation_id: (row.correlation_id as string | null) ?? null,
    operator_id: (row.operator_id as string | null) ?? null,
    operator_name_snapshot:
      (row.operator_name_snapshot as string | null) ?? null,
    device_ref: (row.device_ref as string | null) ?? null,
    reason: (row.reason as string | null) ?? null,
    remark: (row.remark as string | null) ?? null,
    created_at: row.created_at as string,
  };
}

const MAX_QTY = 2_147_483_647;

function mapLegacySourceType(
  sourceType: string,
): InventoryAuditContext["sourceType"] {
  switch (sourceType) {
    case "inbound":
      return "inbound_order";
    case "outbound":
      return "outbound_order";
    case "transfer":
      return "transfer_order";
    case "stocktake":
      return "stocktake_order";
    case "import":
      return "initial_inventory_import";
    case "adjustment":
      return "manual_adjustment";
    default:
      return sourceType as InventoryAuditContext["sourceType"];
  }
}

function resolveAudit(
  input: {
    audit?: InventoryAuditContext;
    sourceType?: string;
    sourceRef?: string;
    remark?: string | null;
  },
  quantityDeltaHint: number,
  fallbackTransactionType: InventoryAuditContext["transactionType"],
  fallbackSourceType: InventoryAuditContext["sourceType"],
): InventoryAuditContext {
  if (input.audit) {
    const sourceRef = input.audit.sourceRef.trim();
    if (!sourceRef) throw new ValidationError("source_ref is required");
    if (!input.audit.transactionType) {
      throw new ValidationError("transaction_type is required");
    }
    if (!input.audit.sourceType) {
      throw new ValidationError("source_type is required");
    }
    return { ...input.audit, sourceRef };
  }
  const sourceRef = (input.sourceRef ?? "").trim();
  if (!sourceRef) throw new ValidationError("source_ref is required");
  if (!input.sourceType) throw new ValidationError("source_type is required");
  return {
    transactionType: legacySourceToTransactionType(
      input.sourceType,
      quantityDeltaHint,
    ) || fallbackTransactionType,
    sourceType: mapLegacySourceType(input.sourceType) || fallbackSourceType,
    sourceRef,
    remark: input.remark ?? null,
  };
}

/**
 * Central inventory mutation API. All stock changes should go through here.
 * Stock update + revision bump + ledger row commit in the same SQLite transaction
 * as the caller (savepoint-safe).
 */
export class InventoryService {
  private readonly productLocations: ProductLocationRepository;
  private readonly aging: InventoryAgingLayerService;

  constructor(private readonly db: SqliteDatabase) {
    this.productLocations = new ProductLocationRepository(db);
    this.aging = new InventoryAgingLayerService(db);
  }

  /** Main-generated correlation id for multi-row business ops. */
  static newCorrelationId(): string {
    return randomUUID();
  }

  increaseInventory(input: IncreaseInventoryInput) {
    const quantity = validatePositiveInt("quantity", input.quantity);
    const batchNo = normalizeBatchNo(input.batchNo);
    const audit = resolveAudit(input, quantity, "inbound", "inbound_order");

    this.assertProduct(input.productId);
    this.assertLocationActive(input.locationId);

    let row = this.productLocations.findByProductLocationBatch(
      input.productId,
      input.locationId,
      batchNo,
    );
    const quantityBefore = row?.quantity ?? 0;
    const revisionBefore = row?.revision ?? 0;

    if (!row) {
      row = this.productLocations.create({
        product_id: input.productId,
        location_id: input.locationId,
        quantity,
        batch_no: batchNo,
      });
    } else {
      if (row.quantity > MAX_QTY - quantity) {
        throw new ValidationError("QUANTITY_OVERFLOW");
      }
      row = this.productLocations.increaseQuantity(row.id, quantity);
    }

    const txId = this.insertTransaction({
      productId: input.productId,
      locationId: input.locationId,
      batchNo,
      quantityBefore,
      quantityDelta: quantity,
      quantityAfter: row.quantity,
      revisionBefore,
      revisionAfter: row.revision,
      audit,
    });

    if (!input.skipAgingLayer) {
      this.aging.createLayer({
        inventoryRelationId: row.id,
        warehouseId: this.aging.resolveWarehouseId(input.locationId),
        locationId: input.locationId,
        productId: input.productId,
        batchNo,
        sourceType: this.aging.mapTransactionTypeToSource(audit.transactionType),
        sourceId: audit.sourceRef,
        sourceTransactionId: txId,
        receivedAt: input.receivedAt ?? nowIso(),
        quantity,
        unitCost: input.unitCost ?? null,
        expiryDate: input.expiryDate ?? null,
      });
    }

    return {
      productLocation: row,
      transactionId: txId,
    };
  }

  decreaseInventory(input: DecreaseInventoryInput) {
    const quantity = validatePositiveInt("quantity", input.quantity);
    const batchNo = normalizeBatchNo(input.batchNo);
    const audit = resolveAudit(input, -quantity, "outbound", "outbound_order");

    this.assertProduct(input.productId);
    this.assertLocationActive(input.locationId);

    const row = this.productLocations.findByProductLocationBatch(
      input.productId,
      input.locationId,
      batchNo,
    );
    if (!row) {
      throw new ValidationError("STOCK_CHANGED");
    }
    if (row.quantity < quantity) {
      throw new ValidationError("STOCK_CHANGED");
    }

    const quantityBefore = row.quantity;
    const revisionBefore = row.revision;

    let after;
    try {
      after = this.productLocations.decreaseQuantity(row.id, quantity);
    } catch (error) {
      if (error instanceof InsufficientStockError) {
        throw new ValidationError("STOCK_CHANGED");
      }
      throw error;
    }

    const txId = this.insertTransaction({
      productId: input.productId,
      locationId: input.locationId,
      batchNo,
      quantityBefore,
      quantityDelta: -quantity,
      quantityAfter: after.quantity,
      revisionBefore,
      revisionAfter: after.revision,
      audit,
    });

    this.aging.consumeLayers({
      inventoryRelationId: row.id,
      quantity,
      strategy: "FIFO",
      inventoryTransactionId: txId,
      sourceType: audit.sourceType,
      sourceId: audit.sourceRef,
      correlationId: audit.correlationId ?? null,
    });

    return {
      productLocation: after,
      transactionId: txId,
    };
  }

  /**
   * Stage 19.7 formal shipment stock deduction.
   * Must be called inside the shipment confirmation transaction.
   * Never use raw UPDATE on product_locations from ShipmentConfirmationService.
   */
  shipOutbound(input: ShipOutboundInput): ShipOutboundResult {
    const quantity = validatePositiveInt("quantity", input.quantity);
    const relationId = validatePositiveInt("inventoryRelationId", input.inventoryRelationId);
    const shipmentId = validatePositiveInt("shipmentId", input.shipmentId);
    const shipmentItemId = validatePositiveInt("shipmentItemId", input.shipmentItemId);
    const idempotencyKey = (input.idempotencyKey ?? "").trim();
    if (!idempotencyKey) throw new ValidationError("IDEMPOTENCY_KEY_REQUIRED");

    // Duplicate protection: same correlation already posted for this shipment item.
    const existing = this.db
      .prepare(
        `SELECT id, quantity_before, quantity_after, revision_before, revision_after, product_id, location_id
         FROM inventory_transactions
         WHERE correlation_id = ? AND source_type = 'shipment' AND source_line_id = ?
         ORDER BY id LIMIT 1`,
      )
      .get(idempotencyKey, shipmentItemId) as
      | {
          id: number;
          quantity_before: number;
          quantity_after: number;
          revision_before: number;
          revision_after: number;
          product_id: number;
          location_id: number;
        }
      | undefined;
    if (existing) {
      const pl = this.db
        .prepare(`SELECT id, quantity, revision FROM product_locations WHERE id = ?`)
        .get(relationId) as { id: number; quantity: number; revision: number } | undefined;
      return {
        productLocation: pl ?? {
          id: relationId,
          quantity: existing.quantity_after,
          revision: existing.revision_after,
        },
        transactionId: existing.id,
        quantityBefore: existing.quantity_before,
        quantityAfter: existing.quantity_after,
        revisionBefore: existing.revision_before,
        revisionAfter: existing.revision_after,
        duplicate: true,
      };
    }

    const row = this.db
      .prepare(`SELECT * FROM product_locations WHERE id = ?`)
      .get(relationId) as Record<string, unknown> | undefined;
    if (!row) throw new ValidationError("shipment_inventory_insufficient");

    const productId = Number(row.product_id);
    const locationId = Number(row.location_id);
    const batchNo = normalizeBatchNo(row.batch_no as string | null);
    const onHand = Number(row.quantity);
    const revision = Number(row.revision ?? 0);

    if (input.expectedRevision != null && Number(input.expectedRevision) !== revision) {
      throw new ValidationError("shipment_inventory_revision_changed");
    }
    if (onHand < quantity) {
      throw new ValidationError("shipment_inventory_insufficient");
    }

    this.assertProduct(productId);
    this.assertLocationActive(locationId);

    const quantityBefore = onHand;
    const revisionBefore = revision;
    let after;
    try {
      after = this.productLocations.decreaseQuantity(relationId, quantity);
    } catch (error) {
      if (error instanceof InsufficientStockError) {
        throw new ValidationError("shipment_inventory_insufficient");
      }
      throw error;
    }

    const audit: InventoryAuditContext = {
      transactionType: "outbound_shipment",
      sourceType: "shipment",
      sourceRef: input.shipmentNo,
      sourceId: shipmentId,
      sourceLineId: shipmentItemId,
      correlationId: idempotencyKey,
      operatorId: input.operatorId ?? null,
      operatorNameSnapshot: input.operatorNameSnapshot ?? null,
      deviceRef: input.deviceRef ?? null,
      reason: input.reason ?? "shipment_confirmation",
      remark: input.remark ?? null,
    };

    const txId = this.insertTransaction({
      productId,
      locationId,
      batchNo,
      quantityBefore,
      quantityDelta: -quantity,
      quantityAfter: after.quantity,
      revisionBefore,
      revisionAfter: after.revision,
      audit,
    });

    const strategy = this.resolveConsumeStrategy(input.allocationId ?? null);
    const preferredLayerIds = this.resolvePreferredLayers(input.reservationId ?? null);
    this.aging.consumeLayers({
      inventoryRelationId: relationId,
      quantity,
      strategy,
      inventoryTransactionId: txId,
      sourceType: "shipment",
      sourceId: input.shipmentNo,
      correlationId: idempotencyKey,
      preferredLayerIds,
    });

    return {
      productLocation: after,
      transactionId: txId,
      quantityBefore,
      quantityAfter: after.quantity,
      revisionBefore,
      revisionAfter: after.revision,
      duplicate: false,
    };
  }

  adjustInventoryToQuantity(input: AdjustInventoryToQuantityInput) {
    const expected = validateNonNegativeInt(
      "expectedCurrentQuantity",
      input.expectedCurrentQuantity,
    );
    const target = validateNonNegativeInt(
      "targetQuantity",
      input.targetQuantity,
    );
    const batchNo = normalizeBatchNo(input.batchNo);
    const audit = resolveAudit(
      input,
      target - expected,
      "stocktake_adjustment",
      "stocktake_order",
    );

    this.assertProduct(input.productId);
    this.assertLocationActive(input.locationId);

    let row = this.productLocations.findByProductLocationBatch(
      input.productId,
      input.locationId,
      batchNo,
    );
    const current = row?.quantity ?? 0;
    if (current !== expected) {
      throw new ValidationError("STOCK_CHANGED");
    }

    const delta = target - current;
    if (delta === 0) {
      return {
        productLocation: row,
        transactionId: null as number | null,
        quantityDelta: 0,
      };
    }

    const quantityBefore = current;
    const revisionBefore = row?.revision ?? 0;

    if (!row) {
      row = this.productLocations.create({
        product_id: input.productId,
        location_id: input.locationId,
        quantity: target,
        batch_no: batchNo,
      });
    } else {
      row = this.productLocations.setQuantity(row.id, target);
    }

    const txId = this.insertTransaction({
      productId: input.productId,
      locationId: input.locationId,
      batchNo,
      quantityBefore,
      quantityDelta: delta,
      quantityAfter: row.quantity,
      revisionBefore,
      revisionAfter: row.revision,
      audit,
    });

    if (delta > 0) {
      this.aging.createLayer({
        inventoryRelationId: row.id,
        warehouseId: this.aging.resolveWarehouseId(input.locationId),
        locationId: input.locationId,
        productId: input.productId,
        batchNo,
        sourceType: this.aging.mapTransactionTypeToSource(audit.transactionType),
        sourceId: audit.sourceRef,
        sourceTransactionId: txId,
        receivedAt: nowIso(),
        quantity: delta,
      });
    } else {
      this.aging.consumeLayers({
        inventoryRelationId: row.id,
        quantity: -delta,
        strategy: "FIFO",
        inventoryTransactionId: txId,
        sourceType: audit.sourceType,
        sourceId: audit.sourceRef,
        correlationId: audit.correlationId ?? null,
      });
    }

    return {
      productLocation: row,
      transactionId: txId,
      quantityDelta: delta,
    };
  }

  /**
   * Move stock between locations. Writes transfer_out then transfer_in
   * with the same correlation_id in the caller's transaction.
   */
  transferInventory(input: TransferInventoryInput) {
    const quantity = validatePositiveInt("quantity", input.quantity);
    const batchNo = normalizeBatchNo(input.batchNo);
    const sourceRef = input.sourceRef.trim();
    if (!sourceRef) {
      throw new ValidationError("source_ref is required");
    }
    if (input.sourceLocationId === input.targetLocationId) {
      throw new ValidationError("SAME_LOCATION");
    }

    const correlationId =
      input.correlationId?.trim() || InventoryService.newCorrelationId();

    this.assertProduct(input.productId);
    this.assertLocationActive(
      input.sourceLocationId,
      "SOURCE_LOCATION_NOT_ACTIVE",
    );
    this.assertLocationActive(
      input.targetLocationId,
      "TARGET_LOCATION_NOT_ACTIVE",
    );

    const source = this.productLocations.findByProductLocationBatch(
      input.productId,
      input.sourceLocationId,
      batchNo,
    );
    if (!source) {
      throw new ValidationError("STOCK_CHANGED");
    }
    if (source.quantity < quantity) {
      throw new ValidationError("STOCK_CHANGED");
    }

    const baseAudit = {
      sourceType: "transfer_order" as const,
      sourceRef,
      sourceId: input.sourceId ?? null,
      sourceLineId: input.sourceLineId ?? null,
      correlationId,
      operatorId: input.operatorId ?? null,
      operatorNameSnapshot: input.operatorNameSnapshot ?? null,
      deviceRef: input.deviceRef ?? null,
      remark: input.remark ?? null,
    };

    let sourceAfter;
    try {
      sourceAfter = this.productLocations.decreaseQuantity(source.id, quantity);
    } catch (error) {
      if (error instanceof InsufficientStockError) {
        throw new ValidationError("STOCK_CHANGED");
      }
      throw error;
    }

    const outTxId = this.insertTransaction({
      productId: input.productId,
      locationId: input.sourceLocationId,
      batchNo,
      quantityBefore: source.quantity,
      quantityDelta: -quantity,
      quantityAfter: sourceAfter.quantity,
      revisionBefore: source.revision,
      revisionAfter: sourceAfter.revision,
      audit: { ...baseAudit, transactionType: "transfer_out" },
    });

    const agingStrategy =
      input.agingStrategy === "FEFO" ? ("FEFO" as const) : ("FIFO" as const);

    // Capture age strata before/while consuming for target layers.
    const sourceLayersBefore = this.aging.listActiveLayers(
      source.id,
      agingStrategy,
    );
    const consumeResult = this.aging.consumeLayers({
      inventoryRelationId: source.id,
      quantity,
      strategy: agingStrategy,
      inventoryTransactionId: outTxId,
      sourceType: "transfer_order",
      sourceId: sourceRef,
      correlationId,
    });

    let target = this.productLocations.findByProductLocationBatch(
      input.productId,
      input.targetLocationId,
      batchNo,
    );
    const targetBeforeQty = target?.quantity ?? 0;
    const targetBeforeRev = target?.revision ?? 0;
    if (!target) {
      target = this.productLocations.create({
        product_id: input.productId,
        location_id: input.targetLocationId,
        quantity,
        batch_no: batchNo,
      });
    } else {
      if (target.quantity > MAX_QTY - quantity) {
        throw new ValidationError("QUANTITY_OVERFLOW");
      }
      target = this.productLocations.increaseQuantity(target.id, quantity);
    }

    const inTxId = this.insertTransaction({
      productId: input.productId,
      locationId: input.targetLocationId,
      batchNo,
      quantityBefore: targetBeforeQty,
      quantityDelta: quantity,
      quantityAfter: target.quantity,
      revisionBefore: targetBeforeRev,
      revisionAfter: target.revision,
      audit: { ...baseAudit, transactionType: "transfer_in" },
    });

    // Recreate consumed strata on target (preserve received_at / expiry / cost).
    const layerById = new Map(sourceLayersBefore.map((l) => [l.id, l]));
    for (const c of consumeResult.consumed) {
      const src = layerById.get(c.layerId);
      this.aging.createLayer({
        inventoryRelationId: target.id,
        warehouseId: this.aging.resolveWarehouseId(input.targetLocationId),
        locationId: input.targetLocationId,
        productId: input.productId,
        batchNo,
        sourceType: "INVENTORY_TRANSFER",
        sourceId: sourceRef,
        sourceTransactionId: inTxId,
        receivedAt: src?.receivedAt ?? nowIso(),
        quantity: c.quantity,
        unitCost: src?.unitCost ?? null,
        expiryDate: src?.expiryDate ?? null,
        allowUnknownReceiptDate: !src?.receivedAt,
      });
    }
    if (consumeResult.missingQuantity > 0) {
      this.aging.createLayer({
        inventoryRelationId: target.id,
        warehouseId: this.aging.resolveWarehouseId(input.targetLocationId),
        locationId: input.targetLocationId,
        productId: input.productId,
        batchNo,
        sourceType: "AGING_SOURCE_UNKNOWN",
        sourceId: sourceRef,
        sourceTransactionId: inTxId,
        receivedAt: null,
        quantity: consumeResult.missingQuantity,
        allowUnknownReceiptDate: true,
      });
    }

    return {
      source: sourceAfter,
      target,
      outTransactionId: outTxId,
      inTransactionId: inTxId,
      correlationId,
    };
  }

  listTransactionsBySource(
    sourceType: string,
    sourceRef: string,
  ): InventoryTransaction[] {
    const aliases = sourceTypeAliases(sourceType);
    const placeholders = aliases.map(() => "?").join(", ");
    const rows = this.db
      .prepare(
        `SELECT * FROM inventory_transactions
         WHERE source_ref = ?
           AND (
             source_type IN (${placeholders})
             OR transaction_type IN (${placeholders})
           )
         ORDER BY id`,
      )
      .all(sourceRef, ...aliases, ...aliases) as Record<string, unknown>[];
    return rows.map(mapTx);
  }

  /** Read-only preview of what a reverse would do; never mutates. */
  previewCorrection(input: { originalTransactionId: number }): CorrectionPreviewResult {
    const originalId = validatePositiveInt(
      "originalTransactionId",
      input.originalTransactionId,
    );
    const original = this.getTransactionById(originalId);
    if (!original) {
      throw new ValidationError("ORIGINAL_TRANSACTION_NOT_FOUND");
    }
    const row = this.productLocations.findByProductLocationBatch(
      original.product_id,
      original.location_id,
      original.batch_no,
    );
    const existingReverse = this.findRelation(originalId, "reverses");
    return {
      original,
      currentQuantity: row?.quantity ?? 0,
      currentRevision: row?.revision ?? 0,
      alreadyReversed: existingReverse != null,
      reverseTransactionId: existingReverse?.to_transaction_id ?? null,
      proposedDeltaForReverse: -original.quantity_delta,
    };
  }

  /**
   * Reverse or correct a posted transaction without mutating it.
   * Reverse: delta = -original.quantity_delta (only one reverse allowed per original — enforced
   * here and by the DB partial unique index on inventory_transaction_relations).
   * Correction: an arbitrary non-zero delta (e.g. fixing a miskeyed quantity).
   * Both apply against CURRENT stock (not the original's own before/after snapshot) and write
   * the stock change + ledger row + relation row in a single DB transaction.
   */
  createCorrection(input: CreateCorrectionInput): CorrectionResult {
    const originalId = validatePositiveInt(
      "originalTransactionId",
      input.originalTransactionId,
    );
    const reasonCode = (input.reasonCode ?? "").trim();
    if (!reasonCode) {
      throw new ValidationError("reasonCode is required");
    }
    if (input.mode !== "reverse" && input.mode !== "correction") {
      throw new ValidationError("mode must be 'reverse' or 'correction'");
    }

    const original = this.getTransactionById(originalId);
    if (!original) {
      throw new ValidationError("ORIGINAL_TRANSACTION_NOT_FOUND");
    }

    const delta =
      input.mode === "reverse"
        ? -original.quantity_delta
        : validateQuantityDelta(input.requestedDelta as number);
    const relationType = input.mode === "reverse" ? "reverses" : "corrects";

    const run = this.db.transaction(() => {
      if (relationType === "reverses" && this.findRelation(originalId, "reverses")) {
        throw new ValidationError("TRANSACTION_ALREADY_REVERSED");
      }

      const row = this.productLocations.findByProductLocationBatch(
        original.product_id,
        original.location_id,
        original.batch_no,
      );
      const quantityBefore = row?.quantity ?? 0;
      const revisionBefore = row?.revision ?? 0;

      let after;
      if (delta > 0) {
        if (!row) {
          after = this.productLocations.create({
            product_id: original.product_id,
            location_id: original.location_id,
            quantity: delta,
            batch_no: original.batch_no,
          });
        } else {
          if (row.quantity > MAX_QTY - delta) {
            throw new ValidationError("QUANTITY_OVERFLOW");
          }
          after = this.productLocations.increaseQuantity(row.id, delta);
        }
      } else {
        if (!row) {
          throw new ValidationError("STOCK_CHANGED");
        }
        try {
          after = this.productLocations.decreaseQuantity(row.id, -delta);
        } catch (error) {
          if (error instanceof InsufficientStockError) {
            throw new ValidationError("STOCK_CHANGED");
          }
          throw error;
        }
      }

      const sourceRefPrefix = relationType === "reverses" ? "REV" : "COR";
      const txId = this.insertTransaction({
        productId: original.product_id,
        locationId: original.location_id,
        batchNo: original.batch_no,
        quantityBefore,
        quantityDelta: delta,
        quantityAfter: after.quantity,
        revisionBefore,
        revisionAfter: after.revision,
        audit: {
          transactionType: "correction",
          sourceType: "correction",
          sourceRef: `${sourceRefPrefix}-${original.transaction_no ?? original.id}`,
          sourceId: original.id,
          operatorId: input.operatorId ?? null,
          operatorNameSnapshot: input.operatorNameSnapshot ?? null,
          deviceRef: input.deviceRef ?? null,
          reason: reasonCode,
          remark: input.remark ?? null,
        },
      });

      this.insertTransactionRelation({
        fromTransactionId: originalId,
        toTransactionId: txId,
        relationType,
        createdBy: input.operatorId ?? null,
      });

      if (delta > 0) {
        this.aging.createLayer({
          inventoryRelationId: after.id,
          warehouseId: this.aging.resolveWarehouseId(original.location_id),
          locationId: original.location_id,
          productId: original.product_id,
          batchNo: original.batch_no,
          sourceType: "REVERSAL",
          sourceId: `${sourceRefPrefix}-${original.transaction_no ?? original.id}`,
          sourceTransactionId: txId,
          receivedAt: nowIso(),
          quantity: delta,
        });
      } else {
        this.aging.consumeLayers({
          inventoryRelationId: after.id,
          quantity: -delta,
          strategy: "FIFO",
          inventoryTransactionId: txId,
          sourceType: "correction",
          sourceId: `${sourceRefPrefix}-${original.transaction_no ?? original.id}`,
        });
      }

      return {
        transactionId: txId,
        quantityDelta: delta,
        quantityAfter: after.quantity,
        revisionAfter: after.revision,
        relationType,
      } satisfies CorrectionResult;
    });

    return run();
  }

  clearLocationAssociations(input: {
    locationIds: number[];
    sourceRef: string;
    remark?: string | null;
    correlationId?: string | null;
    operatorId?: string | null;
    operatorNameSnapshot?: string | null;
    deviceRef?: string | null;
  }): { associationsRemoved: number; quantityCleared: number } {
    const sourceRef = input.sourceRef.trim();
    if (!sourceRef) {
      throw new ValidationError("source_ref is required");
    }
    const locationIds = [
      ...new Set(
        input.locationIds.map((id) => validatePositiveInt("locationId", id)),
      ),
    ];
    const remark = input.remark ?? "clear association";
    const correlationId =
      input.correlationId?.trim() || InventoryService.newCorrelationId();

    let associationsRemoved = 0;
    let quantityCleared = 0;

    const run = this.db.transaction(() => {
      for (const locationId of locationIds) {
        this.assertLocationExists(locationId);
        const rows = this.productLocations.listByLocation(locationId);
        for (const row of rows) {
          if (row.quantity > 0) {
            quantityCleared += row.quantity;
            const before = row.quantity;
            const revBefore = row.revision;
            this.productLocations.setQuantity(row.id, 0);
            const after = this.productLocations.findById(row.id);
            const txId = this.insertTransaction({
              productId: row.product_id,
              locationId,
              batchNo: normalizeBatchNo(row.batch_no),
              quantityBefore: before,
              quantityDelta: -before,
              quantityAfter: 0,
              revisionBefore: revBefore,
              revisionAfter: after?.revision ?? revBefore + 1,
              audit: {
                transactionType: "manual_adjustment",
                sourceType: "layout_clear",
                sourceRef,
                correlationId,
                operatorId: input.operatorId ?? null,
                operatorNameSnapshot: input.operatorNameSnapshot ?? null,
                deviceRef: input.deviceRef ?? "Desktop",
                reason: "layout_clear_association",
                remark,
              },
            });
            this.aging.consumeLayers({
              inventoryRelationId: row.id,
              quantity: before,
              strategy: "FIFO",
              inventoryTransactionId: txId,
              sourceType: "layout_clear",
              sourceId: sourceRef,
              correlationId,
            });
          }
          this.aging.deleteLayersForRelation(row.id);
          this.productLocations.deleteById(row.id);
          associationsRemoved += 1;
        }
      }
    });
    run();

    return { associationsRemoved, quantityCleared };
  }

  private getTransactionById(id: number): InventoryTransaction | null {
    const row = this.db
      .prepare("SELECT * FROM inventory_transactions WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? mapTx(row) : null;
  }

  private findRelation(
    fromTransactionId: number,
    relationType: string,
  ): { to_transaction_id: number } | undefined {
    return this.db
      .prepare(
        `SELECT to_transaction_id FROM inventory_transaction_relations
         WHERE from_transaction_id = ? AND relation_type = ?`,
      )
      .get(fromTransactionId, relationType) as
      | { to_transaction_id: number }
      | undefined;
  }

  private insertTransactionRelation(input: {
    fromTransactionId: number;
    toTransactionId: number;
    relationType: string;
    createdBy: string | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO inventory_transaction_relations
           (from_transaction_id, to_transaction_id, relation_type, created_by, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        input.fromTransactionId,
        input.toTransactionId,
        input.relationType,
        input.createdBy,
        nowIso(),
      );
  }

  private assertLocationExists(locationId: number): void {
    const loc = this.db
      .prepare("SELECT id FROM locations WHERE id = ?")
      .get(locationId) as { id: number } | undefined;
    if (!loc) {
      throw new ValidationError("UNKNOWN_LOCATION");
    }
  }

  /** Prefer allocation run strategy when FEFO was used; default FIFO. */
  private resolveConsumeStrategy(allocationId: number | null): AgingConsumeStrategy {
    if (allocationId == null) return "FIFO";
    const row = this.db
      .prepare(
        `SELECT r.strategy_code
         FROM outbound_allocations a
         JOIN outbound_allocation_runs r ON r.id = a.run_id
         WHERE a.id = ?`,
      )
      .get(allocationId) as { strategy_code: string } | undefined;
    if (row?.strategy_code === "FEFO") return "FEFO";
    return "FIFO";
  }

  /** Stage 20.3: consume reserved aging layer first when bound. */
  private resolvePreferredLayers(reservationId: number | null): number[] | null {
    if (reservationId == null) return null;
    const row = this.db
      .prepare(`SELECT aging_layer_id FROM inventory_reservations WHERE id = ?`)
      .get(reservationId) as { aging_layer_id: number | null } | undefined;
    if (row?.aging_layer_id == null) return null;
    return [Number(row.aging_layer_id)];
  }

  private assertProduct(productId: number): void {
    const product = this.db
      .prepare("SELECT id FROM products WHERE id = ?")
      .get(productId) as { id: number } | undefined;
    if (!product) {
      throw new ValidationError("UNKNOWN_PRODUCT");
    }
  }

  private assertLocationActive(
    locationId: number,
    code = "LOCATION_NOT_ACTIVE",
  ): void {
    const loc = this.db
      .prepare(
        `SELECT id, status, structure_kind FROM locations WHERE id = ?`,
      )
      .get(locationId) as
      | { id: number; status: string; structure_kind: string | null }
      | undefined;
    if (!loc) {
      throw new ValidationError("UNKNOWN_LOCATION");
    }
    if (
      loc.structure_kind === "pillar" ||
      loc.structure_kind === "passage"
    ) {
      throw new ValidationError("LOCATION_STRUCTURE_NOT_STORABLE");
    }
    if (loc.status !== "active") {
      throw new ValidationError(code);
    }
  }

  private warehouseIdForLocation(locationId: number): number | null {
    const row = this.db
      .prepare(`SELECT warehouse_id AS w FROM locations WHERE id = ?`)
      .get(locationId) as { w: number } | undefined;
    return row?.w ?? null;
  }

  private allocateTransactionNo(): string {
    const day = dayStamp();
    this.db
      .prepare(
        `INSERT INTO inventory_transaction_sequences (day, last_seq)
         VALUES (?, 1)
         ON CONFLICT(day) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(day);
    const seq = (
      this.db
        .prepare(
          `SELECT last_seq AS s FROM inventory_transaction_sequences WHERE day = ?`,
        )
        .get(day) as { s: number }
    ).s;
    return `INVTX-${day}-${String(seq).padStart(6, "0")}`;
  }

  private insertTransaction(input: {
    productId: number;
    locationId: number;
    batchNo: string | null;
    quantityBefore: number;
    quantityDelta: number;
    quantityAfter: number;
    revisionBefore: number;
    revisionAfter: number;
    audit: InventoryAuditContext;
  }): number {
    if (input.quantityDelta === 0) {
      throw new ValidationError("ZERO_DELTA_NOT_ALLOWED");
    }
    if (input.quantityAfter !== input.quantityBefore + input.quantityDelta) {
      throw new ValidationError("QUANTITY_INVARIANT_BROKEN");
    }
    if (input.revisionAfter <= input.revisionBefore && input.revisionBefore > 0) {
      // New row: before=0 after=1 is ok; existing row must strictly increase.
      if (!(input.revisionBefore === 0 && input.revisionAfter >= 1)) {
        throw new ValidationError("REVISION_INVARIANT_BROKEN");
      }
    }
    if (
      input.revisionBefore > 0 &&
      input.revisionAfter !== input.revisionBefore + 1
    ) {
      throw new ValidationError("REVISION_INVARIANT_BROKEN");
    }

    const transactionNo = this.allocateTransactionNo();
    const warehouseId = this.warehouseIdForLocation(input.locationId);
    const transactionType =
      input.audit.transactionType ||
      legacySourceToTransactionType(
        input.audit.sourceType,
        input.quantityDelta,
      );

    const result = this.db
      .prepare(
        `INSERT INTO inventory_transactions (
           product_id, location_id, batch_no, quantity_delta, quantity_after,
           source_type, source_ref, remark, created_at,
           transaction_no, transaction_type, warehouse_id,
           quantity_before, revision_before, revision_after,
           source_id, source_line_id, correlation_id,
           operator_id, operator_name_snapshot, device_ref, reason
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.productId,
        input.locationId,
        input.batchNo,
        input.quantityDelta,
        input.quantityAfter,
        input.audit.sourceType,
        input.audit.sourceRef,
        input.audit.remark ?? null,
        nowIso(),
        transactionNo,
        transactionType,
        warehouseId,
        input.quantityBefore,
        input.revisionBefore,
        input.revisionAfter,
        input.audit.sourceId ?? null,
        input.audit.sourceLineId ?? null,
        input.audit.correlationId ?? null,
        input.audit.operatorId ?? null,
        input.audit.operatorNameSnapshot ?? null,
        input.audit.deviceRef ?? null,
        input.audit.reason ?? null,
      );
    return Number(result.lastInsertRowid);
  }
}

function sourceTypeAliases(sourceType: string): string[] {
  switch (sourceType) {
    case "inbound":
      return ["inbound", "inbound_order"];
    case "outbound":
      return ["outbound", "outbound_order"];
    case "transfer":
      return ["transfer", "transfer_order", "transfer_out", "transfer_in"];
    case "stocktake":
      return ["stocktake", "stocktake_order", "stocktake_adjustment"];
    case "import":
      return ["import", "initial_import", "initial_inventory_import"];
    case "adjustment":
      return ["adjustment", "manual_adjustment", "layout_clear"];
    default:
      return [sourceType];
  }
}

export { newCorrelationId } from "./inventoryTypes.js";
