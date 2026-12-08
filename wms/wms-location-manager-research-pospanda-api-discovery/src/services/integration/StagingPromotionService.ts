import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import { ProductRepository } from "../../db/repositories/ProductRepository.js";
import { WarehouseRepository } from "../../db/repositories/WarehouseRepository.js";
import {
  OutboundOrderCoreService,
  UPDATABLE_STATUSES,
} from "../outbound/OutboundOrderCoreService.js";
import type {
  OutboundOrderCore,
  OutboundOrderCoreDetail,
  UpdateOutboundOrderCoreInput,
} from "../outbound/outboundOrderCoreTypes.js";
import { StagingOutboundService } from "./StagingOutboundService.js";
import type { StagingOutboundOrderDetail } from "./stagingOutboundTypes.js";

function nowIso(): string {
  return new Date().toISOString();
}

export interface PromotionPreview {
  valid: boolean;
  issues: string[];
  staging: StagingOutboundOrderDetail;
}

export interface PromoteInput {
  stagingOrderId: number;
  actor: string;
  /** Optimistic concurrency guard against the staging row's updated_at seen by the caller. */
  expectedUpdatedAt?: string | null;
}

export interface ApplyErpOrderUpdateChanges {
  customerCode?: string | null;
  customerName?: string | null;
  shippingName?: string | null;
  shippingAddress1?: string | null;
  shippingAddress2?: string | null;
  shippingCity?: string | null;
  shippingPostcode?: string | null;
  shippingProvince?: string | null;
  shippingCountry?: string | null;
  shippingPhone?: string | null;
  shippingEmail?: string | null;
  orderDate?: string | null;
  requiredShipDate?: string | null;
  notes?: string | null;
}

export interface ApplyErpOrderUpdateInput {
  outboundOrderId: number;
  actor?: string | null;
  changes: ApplyErpOrderUpdateChanges;
}

export interface ApplyErpOrderCancelInput {
  outboundOrderId: number;
  actor?: string | null;
  reason?: string | null;
}

export interface ApplyErpOrderResult {
  outcome: "applied" | "conflict";
  reason?: string;
  order: OutboundOrderCore;
}

/**
 * Stage 19.1: promotes a `ready` staging sales order into a formal `outbound_orders` row
 * (single transaction: header + lines + relation + event + staging bookkeeping + external
 * link repoint), and applies/rejects later ERP updates or cancels against an already-promoted
 * formal order. Never touches inventory. Never edits external identities after promotion.
 */
export class StagingPromotionService {
  private readonly staging: StagingOutboundService;
  private readonly outboundCore: OutboundOrderCoreService;
  private readonly products: ProductRepository;
  private readonly warehouses: WarehouseRepository;

  constructor(private readonly db: SqliteDatabase) {
    this.staging = new StagingOutboundService(db);
    this.outboundCore = new OutboundOrderCoreService(db);
    this.products = new ProductRepository(db);
    this.warehouses = new WarehouseRepository(db);
  }

  private validateForPromotion(staging: StagingOutboundOrderDetail): string[] {
    const issues: string[] = [];
    if (staging.status === "promoted") return issues; // already promoted — handled as idempotent no-op by caller
    if (staging.status !== "ready") {
      issues.push(`STAGING_ORDER_NOT_READY: status is "${staging.status}"`);
    }
    if (staging.warehouse_id == null || !this.warehouses.findById(staging.warehouse_id)) {
      issues.push("WAREHOUSE_MISSING_OR_INVALID");
    }
    const activeLines = staging.lines.filter((l) => l.line_status === "active");
    if (activeLines.length === 0) {
      issues.push("NO_ACTIVE_LINES");
    }
    for (const line of activeLines) {
      if (line.match_status !== "matched" && line.match_status !== "manual_matched") {
        issues.push(`LINE_NOT_MATCHED: external_line_id=${line.external_line_id}`);
        continue;
      }
      if (line.product_id == null) {
        issues.push(`LINE_MISSING_PRODUCT: external_line_id=${line.external_line_id}`);
        continue;
      }
      const product = this.products.findById(line.product_id);
      if (!product || product.is_active === 0) {
        issues.push(`LINE_PRODUCT_ARCHIVED: external_line_id=${line.external_line_id}`);
      }
      if (!Number.isInteger(line.ordered_quantity) || line.ordered_quantity <= 0) {
        issues.push(`LINE_INVALID_QUANTITY: external_line_id=${line.external_line_id}`);
      }
    }
    return issues;
  }

  /** Read-only re-validation, safe to call repeatedly (e.g. before showing a Promote button). */
  preview(stagingOrderId: number): PromotionPreview {
    const id = validatePositiveInt("stagingOrderId", stagingOrderId);
    const staging = this.staging.getOrderDetail(id);
    if (!staging) throw new NotFoundError("STAGING_ORDER_NOT_FOUND");
    const issues = this.validateForPromotion(staging);
    return { valid: issues.length === 0, issues, staging };
  }

  /**
   * Idempotent: if the staging order was already promoted, returns the existing formal order
   * without creating a duplicate or touching inventory. Single atomic transaction otherwise.
   */
  promote(input: PromoteInput): OutboundOrderCoreDetail {
    const stagingOrderId = validatePositiveInt("stagingOrderId", input.stagingOrderId);
    const actor = input.actor?.trim();
    if (!actor) throw new ValidationError("actor is required");

    const run = this.db.transaction(() => {
      const staging = this.staging.getOrderDetail(stagingOrderId);
      if (!staging) throw new NotFoundError("STAGING_ORDER_NOT_FOUND");

      if (staging.promoted_outbound_order_id != null) {
        return staging.promoted_outbound_order_id;
      }
      if (input.expectedUpdatedAt != null && staging.updated_at !== input.expectedUpdatedAt) {
        throw new ValidationError("STAGING_ORDER_CHANGED");
      }
      const issues = this.validateForPromotion(staging);
      if (issues.length > 0) {
        throw new ValidationError(`STAGING_ORDER_NOT_READY_FOR_PROMOTION: ${issues.join("; ")}`);
      }

      const orderId = this.outboundCore.insertOrderRow({
        orderType: "promoted",
        status: "ready",
        sourceType: "erp",
        sourceRef: staging.order_no,
        warehouseId: staging.warehouse_id!,
        orderDate: staging.order_date,
        requiredShipDate: staging.required_ship_date,
        customerCode: staging.customer_code,
        customerName: staging.customer_name,
        shippingName: staging.shipping_name,
        shippingAddress1: staging.shipping_address_1,
        shippingAddress2: staging.shipping_address_2,
        shippingCity: staging.shipping_city,
        shippingPostcode: staging.shipping_postcode,
        shippingProvince: staging.shipping_province,
        shippingCountry: staging.shipping_country,
        shippingPhone: staging.shipping_phone,
        shippingEmail: staging.shipping_email,
        notes: staging.notes,
        sourceId: staging.source_id,
        sourceSystemId: null,
        externalOrderId: staging.external_order_id,
        externalOrderNo: staging.external_order_no,
        stagingOrderId: staging.id,
        createdBy: actor,
      });

      const activeLines = staging.lines.filter((l) => l.line_status === "active");
      for (const line of activeLines) {
        this.outboundCore.insertItemRow({
          orderId,
          productId: line.product_id!,
          lineNo: line.line_no,
          externalLineId: line.external_line_id,
          productReferenceSnapshot: line.product_reference_snapshot,
          barcodeSnapshot: line.barcode_snapshot,
          descriptionSnapshot: line.description_snapshot,
          unitOfMeasure: line.unit_of_measure,
          orderedQuantity: line.ordered_quantity,
        });
      }
      this.outboundCore.recalculateTotals(orderId);
      this.outboundCore.insertRelation({
        outboundOrderId: orderId,
        fromEntityType: "staging_outbound_order",
        fromEntityId: staging.id,
        toEntityType: "outbound_order",
        toEntityId: orderId,
        relationType: "promoted_from_staging",
      });
      this.outboundCore.appendEvent(orderId, {
        eventType: "promoted_from_staging",
        toStatus: "ready",
        actor,
        message: `promoted from staging order ${staging.order_no} (${activeLines.length} line(s))`,
      });

      const now = nowIso();
      this.db
        .prepare(
          `UPDATE staging_outbound_orders
           SET status = 'promoted', promoted_at = ?, promoted_by = ?, promoted_outbound_order_id = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(now, actor, orderId, now, staging.id);

      // Repoint the document-level external link at the new formal order; the
      // outbound_order_relations row above preserves the historical staging link.
      this.db
        .prepare(
          `UPDATE external_entity_links
           SET wms_entity_type = 'outbound_order', wms_entity_id = ?, updated_at = ?
           WHERE source_id = ? AND external_entity_type = 'sales_order' AND external_entity_id = ?
             AND ifnull(external_line_id, '') = ''`,
        )
        .run(orderId, now, staging.source_id, staging.external_order_id);

      return orderId;
    });

    const outboundOrderId = run();
    return this.outboundCore.getDetail(outboundOrderId)!;
  }

  private forceConflict(order: OutboundOrderCore, actor: string | null, message: string): void {
    const ts = nowIso();
    this.db.prepare(`UPDATE outbound_orders SET status = 'conflict', updated_at = ? WHERE id = ?`).run(ts, order.id);
    this.outboundCore.appendEvent(order.id, {
      eventType: "erp_conflict",
      fromStatus: order.status,
      toStatus: "conflict",
      actor,
      message,
    });
  }

  /**
   * Applies an ERP-sourced update to an already-promoted formal order only while it is still
   * draft/ready/on_hold with zero allocated/picked/shipped quantity; otherwise flags the order
   * as `conflict` (never mutated further) and logs why. Never changes external identities.
   */
  applyErpOrderUpdate(input: ApplyErpOrderUpdateInput): ApplyErpOrderResult {
    const orderId = validatePositiveInt("outboundOrderId", input.outboundOrderId);
    const run = this.db.transaction(() => {
      const order = this.outboundCore.getOrder(orderId);
      if (!order) throw new NotFoundError("OUTBOUND_ORDER_NOT_FOUND");
      if (order.status === "completed" || order.status === "cancelled") {
        throw new ValidationError("ORDER_TERMINAL");
      }
      const editable = UPDATABLE_STATUSES.has(order.status) && !this.outboundCore.hasExecutionProgress(orderId);
      if (!editable) {
        this.forceConflict(order, input.actor ?? null, "erp_update_rejected: order_in_progress_or_not_editable");
        return { outcome: "conflict" as const, reason: "order_in_progress_or_not_editable" };
      }
      const changes: UpdateOutboundOrderCoreInput = {
        id: orderId,
        updatedBy: input.actor ?? "erp",
        ...input.changes,
      };
      this.outboundCore.update(changes);
      this.outboundCore.appendEvent(orderId, {
        eventType: "erp_update_applied",
        actor: input.actor ?? null,
      });
      return { outcome: "applied" as const };
    });
    const result = run();
    return { ...result, order: this.outboundCore.getOrder(orderId)! };
  }

  /**
   * Cancels an already-promoted formal order on ERP request only while it is still
   * draft/ready/on_hold with zero execution progress; otherwise flags `conflict` instead.
   */
  applyErpOrderCancel(input: ApplyErpOrderCancelInput): ApplyErpOrderResult {
    const orderId = validatePositiveInt("outboundOrderId", input.outboundOrderId);
    const run = this.db.transaction(() => {
      const order = this.outboundCore.getOrder(orderId);
      if (!order) throw new NotFoundError("OUTBOUND_ORDER_NOT_FOUND");
      if (order.status === "completed" || order.status === "cancelled") {
        throw new ValidationError("ORDER_TERMINAL");
      }
      try {
        this.outboundCore.cancel(orderId, input.actor ?? "erp", input.reason ?? "erp_cancel_request");
        return { outcome: "applied" as const };
      } catch (error) {
        if (error instanceof ValidationError) {
          this.forceConflict(order, input.actor ?? null, `erp_cancel_rejected: ${error.message}`);
          return { outcome: "conflict" as const, reason: error.message };
        }
        throw error;
      }
    });
    const result = run();
    return { ...result, order: this.outboundCore.getOrder(orderId)! };
  }
}
