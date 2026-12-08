import type { OutboundOrderCoreStatus } from "../services/outbound/outboundOrderCoreTypes.js";

export type OutboundDetailTab = "info" | "ops" | "history";

export type OutboundNextActionKind =
  | "set_ready"
  | "prepare_picking"
  | "finish_route_and_task"
  | "create_task"
  | "assign_or_start"
  | "open_shipment"
  | "release_hold"
  | "none";

export interface OutboundNextAction {
  kind: OutboundNextActionKind;
  /** i18n key under outboundCore.workflow.* */
  labelKey: string;
  /** i18n key for short hint under the CTA */
  hintKey: string;
}

export function resolveOutboundNextAction(input: {
  status: OutboundOrderCoreStatus;
  routeReady: boolean;
  hasPickingTask: boolean;
  pickingTaskActive: boolean;
}): OutboundNextAction {
  const { status, routeReady, hasPickingTask, pickingTaskActive } = input;

  if (status === "cancelled" || status === "completed" || status === "shipped") {
    return { kind: "none", labelKey: "workflow.done", hintKey: "workflow.doneHint" };
  }
  if (status === "conflict") {
    return { kind: "none", labelKey: "workflow.conflict", hintKey: "workflow.conflictHint" };
  }
  if (status === "on_hold") {
    return { kind: "release_hold", labelKey: "workflow.releaseHold", hintKey: "workflow.releaseHoldHint" };
  }
  if (status === "draft") {
    return { kind: "set_ready", labelKey: "setReady", hintKey: "workflow.setReadyHint" };
  }
  if (status === "ready") {
    return {
      kind: "prepare_picking",
      labelKey: "workflow.preparePicking",
      hintKey: "workflow.preparePickingHint",
    };
  }
  if (status === "allocated") {
    if (!routeReady) {
      return {
        kind: "finish_route_and_task",
        labelKey: "workflow.finishRouteAndTask",
        hintKey: "workflow.finishRouteAndTaskHint",
      };
    }
    if (!hasPickingTask) {
      return {
        kind: "create_task",
        labelKey: "workflow.createTask",
        hintKey: "workflow.createTaskHint",
      };
    }
    if (pickingTaskActive) {
      return {
        kind: "assign_or_start",
        labelKey: "workflow.assignOrStart",
        hintKey: "workflow.assignOrStartHint",
      };
    }
  }
  if (
    status === "picking" ||
    status === "partially_picked" ||
    status === "picked" ||
    status === "shipping" ||
    status === "partially_shipped"
  ) {
    return {
      kind: "open_shipment",
      labelKey: "workflow.openShipment",
      hintKey: "workflow.openShipmentHint",
    };
  }
  return { kind: "none", labelKey: "workflow.done", hintKey: "workflow.doneHint" };
}
