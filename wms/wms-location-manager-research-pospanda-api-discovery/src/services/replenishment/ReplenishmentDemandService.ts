import type { SqliteDatabase } from "../../db/index.js";
import { AvailabilityService } from "../allocation/AvailabilityService.js";
import type {
  DemandSnapshot,
  PickingFaceProfile,
  ReplenishmentPolicy,
  ReplenishmentPriorityCode,
  ReplenishmentTriggerType,
} from "./replenishmentTypes.js";

/**
 * Main-only demand / gap calculation. Renderer must never submit trusted need.
 */
export class ReplenishmentDemandService {
  private readonly availability: AvailabilityService;

  constructor(private readonly db: SqliteDatabase) {
    this.availability = new AvailabilityService(db);
  }

  onHandAtLocation(productId: number, locationId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(quantity), 0) AS qty
         FROM product_locations
         WHERE product_id = ? AND location_id = ?`,
      )
      .get(productId, locationId) as { qty: number };
    return Number(row.qty);
  }

  reservedAtLocation(productId: number, locationId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(r.active_quantity, r.quantity)), 0) AS reserved
         FROM inventory_reservations r
         JOIN product_locations pl ON pl.id = r.inventory_relation_id
         WHERE pl.product_id = ? AND pl.location_id = ? AND r.status = 'active'`,
      )
      .get(productId, locationId) as { reserved: number };
    return Number(row.reserved);
  }

  openOutboundDemand(warehouseId: number, productId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(
           MAX(0, oi.ordered_quantity - COALESCE(oi.shipped_quantity, 0)
                 - COALESCE(oi.cancelled_quantity, 0))
         ), 0) AS demand
         FROM outbound_order_items oi
         JOIN outbound_orders o ON o.id = oi.order_id
         WHERE o.warehouse_id = ?
           AND oi.product_id = ?
           AND oi.line_status = 'open'
           AND o.status NOT IN ('cancelled', 'completed', 'shipped', 'closed')`,
      )
      .get(warehouseId, productId) as { demand: number };
    return Math.max(0, Number(row.demand));
  }

  waveDemand(warehouseId: number, productId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(MAX(0,
           COALESCE(wi.required_quantity, 0)
           - COALESCE(wi.picked_quantity, 0)
           - COALESCE(wi.short_quantity, 0)
         )), 0) AS demand
         FROM picking_wave_task_items wi
         JOIN picking_waves w ON w.id = wi.wave_id
         WHERE w.warehouse_id = ?
           AND wi.product_id = ?
           AND w.status NOT IN ('cancelled', 'completed', 'closed')
           AND wi.status NOT IN ('picked', 'sorted')`,
      )
      .get(warehouseId, productId) as { demand: number };
    return Math.max(0, Number(row.demand));
  }

  activeReplenishmentIn(productId: number, targetLocationId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(remaining_quantity), 0) AS qty
         FROM replenishment_tasks
         WHERE product_id = ?
           AND target_location_id = ?
           AND status IN ('ready', 'assigned', 'in_progress', 'partially_completed', 'draft')`,
      )
      .get(productId, targetLocationId) as { qty: number };
    return Number(row.qty);
  }

  activeReplenishmentOutHeld(inventoryRelationId: number): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(remaining_held_quantity), 0) AS qty
         FROM replenishment_allocations
         WHERE inventory_relation_id = ?
           AND status IN ('active', 'partially_released')
           AND (released_at IS NULL)
           AND expires_at > ?`,
      )
      .get(inventoryRelationId, new Date().toISOString()) as { qty: number };
    return Number(row.qty);
  }

  /** Available for replenishment source (excludes order reservations + replen holds). */
  sourceAvailable(inventoryRelationId: number, onHand: number): number {
    const orderReserved = this.availability.reservedQuantity(inventoryRelationId);
    const held = this.activeReplenishmentOutHeld(inventoryRelationId);
    return Math.max(0, onHand - orderReserved - held);
  }

  resolveTargetQuantity(
    profile: PickingFaceProfile,
    policy: ReplenishmentPolicy,
  ): number {
    if (profile.targetQuantity != null && profile.targetQuantity > 0) {
      return profile.targetQuantity;
    }
    if (policy.defaultTarget != null && policy.defaultTarget > 0) {
      return Math.min(policy.defaultTarget, profile.maximumQuantity);
    }
    return profile.maximumQuantity;
  }

  computeDemand(input: {
    warehouseId: number;
    profile: PickingFaceProfile;
    policy: ReplenishmentPolicy;
    preferredTrigger?: ReplenishmentTriggerType | undefined;
  }): DemandSnapshot {
    const { warehouseId, profile, policy } = input;
    const onHand = this.onHandAtLocation(profile.productId, profile.locationId);
    const reserved = this.reservedAtLocation(profile.productId, profile.locationId);
    const available = Math.max(0, onHand - reserved);
    const openDemand = this.openOutboundDemand(warehouseId, profile.productId);
    const waveDemand = this.waveDemand(warehouseId, profile.productId);
    const activeIn = this.activeReplenishmentIn(
      profile.productId,
      profile.locationId,
    );
    const projected = onHand - reserved + activeIn;
    const target = this.resolveTargetQuantity(profile, policy);
    const reasons: string[] = [];
    const warnings: string[] = [];

    let trigger: ReplenishmentTriggerType =
      input.preferredTrigger ?? "MIN_MAX";
    let need = 0;

    if (input.preferredTrigger === "MANUAL") {
      need = Math.max(0, target - projected);
      trigger = "MANUAL";
      reasons.push("manual_review");
    } else if (input.preferredTrigger === "ORDER_DRIVEN") {
      const afterOrders = projected - openDemand;
      if (afterOrders < profile.minimumQuantity) {
        need = Math.max(0, target - afterOrders);
        trigger = "ORDER_DRIVEN";
        reasons.push("open_order_demand");
      }
    } else if (input.preferredTrigger === "WAVE_DRIVEN") {
      const afterWave = projected - waveDemand;
      if (afterWave < profile.minimumQuantity) {
        need = Math.max(0, target - afterWave);
        trigger = "WAVE_DRIVEN";
        reasons.push("wave_demand");
      }
    } else if (input.preferredTrigger === "SAFETY_STOCK") {
      const afterDemand = projected - openDemand - waveDemand;
      if (afterDemand < profile.safetyStockQuantity) {
        need = Math.max(0, target - afterDemand);
        trigger = "SAFETY_STOCK";
        reasons.push("below_safety_stock");
      }
    } else if (input.preferredTrigger === "SHORT_PICK_RECOVERY") {
      need = Math.max(0, target - projected);
      trigger = "SHORT_PICK_RECOVERY";
      reasons.push("short_pick_recovery_allowed");
      warnings.push("does_not_bypass_dynamic_reallocation");
    } else if (input.preferredTrigger === "SCHEDULED_REVIEW") {
      if (projected < profile.minimumQuantity) {
        need = Math.max(0, target - projected);
        trigger = "SCHEDULED_REVIEW";
        reasons.push("scheduled_below_minimum");
      }
    } else {
      // Auto: MIN_MAX first, then safety / order / wave signals
      if (projected < profile.minimumQuantity) {
        need = Math.max(0, target - projected);
        trigger = "MIN_MAX";
        reasons.push("below_minimum");
      } else if (projected - openDemand - waveDemand < profile.safetyStockQuantity) {
        need = Math.max(0, target - (projected - openDemand - waveDemand));
        trigger = "SAFETY_STOCK";
        reasons.push("projected_below_safety");
      } else if (projected < openDemand && openDemand > 0) {
        need = Math.max(0, target - (projected - openDemand));
        trigger = "ORDER_DRIVEN";
        reasons.push("order_gap");
      } else if (projected < waveDemand && waveDemand > 0) {
        need = Math.max(0, target - (projected - waveDemand));
        trigger = "WAVE_DRIVEN";
        reasons.push("wave_gap");
      }
    }

    // Cap by maximum headroom (do not exceed max after active in)
    const headroom = Math.max(0, profile.maximumQuantity - onHand - activeIn);
    if (need > headroom) {
      warnings.push("capped_by_maximum");
      need = headroom;
    }
    need = Math.max(0, need);

    return {
      onHandPicking: onHand,
      reservedPicking: reserved,
      availablePicking: available,
      openDemand,
      waveDemand,
      activeReplenishmentIn: activeIn,
      activeReplenishmentOut: 0,
      projectedAvailable: projected,
      replenishmentNeed: need,
      targetQuantity: target,
      minimumQuantity: profile.minimumQuantity,
      maximumQuantity: profile.maximumQuantity,
      safetyStockQuantity: profile.safetyStockQuantity,
      triggerType: trigger,
      reasons,
      warnings,
    };
  }

  priorityFor(demand: DemandSnapshot, abcClass?: string | null): {
    code: ReplenishmentPriorityCode;
    score: number;
  } {
    let score = 50;
    if (demand.projectedAvailable <= 0) score += 40;
    else if (demand.projectedAvailable < demand.safetyStockQuantity) score += 30;
    else if (demand.projectedAvailable < demand.minimumQuantity) score += 20;
    if (demand.openDemand > demand.availablePicking) score += 15;
    if (demand.waveDemand > demand.availablePicking) score += 15;
    if (abcClass === "A") score += 10;
    else if (abcClass === "B") score += 5;

    let code: ReplenishmentPriorityCode = "normal";
    if (score >= 90) code = "critical";
    else if (score >= 80) code = "urgent";
    else if (score >= 65) code = "high";
    else if (score < 40) code = "low";
    return { code, score };
  }
}
