import { describe, expect, it } from "vitest";
import { resolveOutboundNextAction } from "../src/ui/outboundWorkflow.js";

describe("resolveOutboundNextAction", () => {
  it("suggests prepare picking for ready orders", () => {
    const action = resolveOutboundNextAction({
      status: "ready",
      routeReady: false,
      hasPickingTask: false,
      pickingTaskActive: false,
    });
    expect(action.kind).toBe("prepare_picking");
  });

  it("suggests finish route when allocated without a ready route", () => {
    const action = resolveOutboundNextAction({
      status: "allocated",
      routeReady: false,
      hasPickingTask: false,
      pickingTaskActive: false,
    });
    expect(action.kind).toBe("finish_route_and_task");
  });

  it("suggests create task when route is ready", () => {
    const action = resolveOutboundNextAction({
      status: "allocated",
      routeReady: true,
      hasPickingTask: false,
      pickingTaskActive: false,
    });
    expect(action.kind).toBe("create_task");
  });

  it("suggests shipment after picking starts", () => {
    const action = resolveOutboundNextAction({
      status: "picking",
      routeReady: true,
      hasPickingTask: true,
      pickingTaskActive: true,
    });
    expect(action.kind).toBe("open_shipment");
  });
});
