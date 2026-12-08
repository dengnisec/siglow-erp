import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { AllocationService } from "../src/services/allocation/AllocationService.js";
import { OutboundOrderCoreService } from "../src/services/outbound/OutboundOrderCoreService.js";
import { RoutingService } from "../src/services/routing/RoutingService.js";
import { PickingTaskService } from "../src/services/picking/PickingTaskService.js";
import {
  MobileHttpServer,
  MobilePickingService,
  MobileSettingsService,
  resetMobileHttpServerForTests,
} from "../src/services/mobile/index.js";

function requestJson(
  port: number,
  method: string,
  pathName: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<{ status: number; json?: Record<string, unknown> | undefined }> {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(JSON.stringify(body), "utf8");
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathName,
        method,
        headers: {
          Accept: "application/json",
          ...(payload
            ? { "Content-Type": "application/json", "Content-Length": String(payload.length) }
            : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c as Buffer));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: Record<string, unknown> | undefined;
          try {
            json = JSON.parse(text) as Record<string, unknown>;
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe("Mobile picking service", () => {
  let db: SqliteDatabase;
  let mobile: MobilePickingService;
  let tasks: PickingTaskService;
  let orderId: number;
  let locationCode: string;
  let barcode: string;

  beforeEach(() => {
    db = openMemoryDatabase();
    mobile = new MobilePickingService(db);
    tasks = new PickingTaskService(db);
    const core = new OutboundOrderCoreService(db);
    const allocation = new AllocationService(db);
    const routing = new RoutingService(db);
    const warehouses = new WarehouseRepository(db);
    const products = new ProductRepository(db);
    const locations = new LocationRepository(db);
    const productLocations = new ProductLocationRepository(db);

    const warehouseId = warehouses.create({ code: "WH-MP", name: "Mobile Pick" }).id;
    barcode = "BC-MP1";
    const productId = products.create({
      reference: "MP1",
      name: "Mobile Product",
      barcode,
    }).id;
    const loc = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    });
    locationCode = loc.location_code;
    db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(loc.id);
    productLocations.create({
      product_id: productId,
      location_id: loc.id,
      quantity: 20,
    });

    const detail = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: 3 }],
      createdBy: "tester",
    });
    orderId = detail.order.id;
    core.setReady(orderId, "tester");
    allocation.commit({ orderId, strategyCode: "FIFO", allowPartial: false });
    routing.commit({ orderId, strategyCode: "LOCATION_SEQUENCE", actor: "tester" });
  });

  it("lists created tasks and runs scan confirm via facade", () => {
    const created = tasks.create({ outboundOrderId: orderId, actor: "tester" });
    const listed = mobile.listTasksForDevice("pda-1");
    expect(listed.items.some((t) => t.taskId === created.taskId)).toBe(true);

    mobile.assign(created.taskId, {
      operatorId: "op1",
      operatorName: "Op One",
      deviceId: "pda-1",
    });
    mobile.start(created.taskId, { actor: "op1" });

    const loc = mobile.scanLocation({
      taskId: created.taskId,
      scannedValue: locationCode,
      clientEventId: "ce-loc-1",
      deviceId: "pda-1",
      operatorId: "op1",
    });
    expect(loc.accepted).toBe(true);

    const prod = mobile.scanProduct({
      taskId: created.taskId,
      scannedValue: barcode,
      clientEventId: "ce-prod-1",
      deviceId: "pda-1",
      operatorId: "op1",
      allowReferenceMatch: true,
    });
    expect(prod.accepted).toBe(true);
    const itemId = Number(prod.itemId);

    const qty = mobile.confirmQuantity({
      taskId: created.taskId,
      itemId,
      quantity: 3,
      clientEventId: "ce-qty-1",
      deviceId: "pda-1",
      operatorId: "op1",
      confirmationMethod: "manual",
    });
    expect(qty.accepted).toBe(true);

    const stop = mobile.completeStop({ taskId: created.taskId, actor: "op1" });
    expect(stop.done === true || stop.ok === true || stop.accepted === true || stop.stopId != null).toBe(
      true,
    );

    const done = mobile.completeTask(created.taskId, { actor: "op1" });
    expect(done.ok).toBe(true);
    expect(String(done.status)).toMatch(/completed/);
  });

  it("scanProduct without prior location scan auto-confirms stop", () => {
    const created = tasks.create({ outboundOrderId: orderId, actor: "tester" });
    mobile.assign(created.taskId, {
      operatorId: "op1",
      operatorName: "Op One",
      deviceId: "pda-1",
    });
    mobile.start(created.taskId, { actor: "op1" });

    const prod = mobile.scanProduct({
      taskId: created.taskId,
      scannedValue: barcode,
      clientEventId: "ce-prod-first",
      deviceId: "pda-1",
      operatorId: "op1",
      allowReferenceMatch: true,
    });
    expect(prod.accepted).toBe(true);

    const detailAfter = tasks.getDetail(created.taskId);
    expect(Number(detailAfter.current_stop?.location_confirmed)).toBe(1);
  });
});

describe("Mobile picking HTTP", () => {
  let db: SqliteDatabase;
  let server: MobileHttpServer;
  let port: number;
  let taskId: number;
  let locationCode: string;
  let barcode: string;

  afterEach(async () => {
    await server?.stop().catch(() => undefined);
    resetMobileHttpServerForTests();
  });

  beforeEach(async () => {
    resetMobileHttpServerForTests();
    db = openMemoryDatabase();
    const core = new OutboundOrderCoreService(db);
    const allocation = new AllocationService(db);
    const routing = new RoutingService(db);
    const tasks = new PickingTaskService(db);
    const warehouses = new WarehouseRepository(db);
    const products = new ProductRepository(db);
    const locations = new LocationRepository(db);
    const productLocations = new ProductLocationRepository(db);

    const warehouseId = warehouses.create({ code: "WH-HTTP-P", name: "HTTP Pick" }).id;
    barcode = "BC-HTTP-P";
    const productId = products.create({
      reference: "HP1",
      name: "HTTP Product",
      barcode,
    }).id;
    const loc = locations.create({
      warehouse_id: warehouseId,
      aisle: "C",
      zone: 1,
      level: 1,
      position: 1,
      status: "active",
    });
    locationCode = loc.location_code;
    db.prepare(`UPDATE locations SET location_role = 'picking' WHERE id = ?`).run(loc.id);
    productLocations.create({
      product_id: productId,
      location_id: loc.id,
      quantity: 10,
    });

    const detail = core.createManual({
      warehouseId,
      lines: [{ productId, orderedQuantity: 2 }],
      createdBy: "tester",
    });
    core.setReady(detail.order.id, "tester");
    allocation.commit({
      orderId: detail.order.id,
      strategyCode: "FIFO",
      allowPartial: false,
    });
    routing.commit({
      orderId: detail.order.id,
      strategyCode: "LOCATION_SEQUENCE",
      actor: "tester",
    });
    taskId = tasks.create({ outboundOrderId: detail.order.id, actor: "tester" }).taskId;

    const settingsSvc = new MobileSettingsService(db);
    let started = false;
    for (let attempt = 0; attempt < 8 && !started; attempt++) {
      port = 19200 + Math.floor(Math.random() * 4000) + attempt;
      settingsSvc.save({
        ...settingsSvc.load(),
        enabled: true,
        listenHost: "127.0.0.1",
        port,
        apiToken: "",
        requireToken: false,
      });
      server = new MobileHttpServer(db);
      try {
        await server.start();
        started = true;
      } catch {
        await server.stop().catch(() => undefined);
      }
    }
    if (!started) throw new Error("failed to start mobile http server");
  });

  it("ping advertises pdaPicking and list/detail/assign work", async () => {
    const ping = await requestJson(port, "GET", "/api/mobile/ping");
    expect(ping.status).toBe(200);
    const features = ping.json?.features as Record<string, unknown> | undefined;
    expect(features?.pdaPicking).toBe(true);

    const list = await requestJson(
      port,
      "GET",
      `/api/mobile/picking/tasks?deviceId=pda-http`,
      undefined,
      { "X-Device-ID": "pda-http" },
    );
    expect(list.status).toBe(200);
    const items = (list.json?.items as Array<{ taskId: number }>) ?? [];
    expect(items.some((t) => t.taskId === taskId)).toBe(true);

    const detail = await requestJson(port, "GET", `/api/mobile/picking/tasks/${taskId}`);
    expect(detail.status).toBe(200);
    expect(detail.json?.ok).toBe(true);
    expect((detail.json?.task as { id?: number })?.id).toBe(taskId);

    const assign = await requestJson(
      port,
      "POST",
      `/api/mobile/picking/tasks/${taskId}/assign`,
      {
        operatorId: "op-http",
        operatorName: "HTTP Op",
        deviceId: "pda-http",
      },
      { "X-Device-ID": "pda-http" },
    );
    expect(assign.status).toBe(200);
    expect(assign.json?.ok).toBe(true);

    const start = await requestJson(port, "POST", `/api/mobile/picking/tasks/${taskId}/start`, {
      actor: "op-http",
    });
    expect(start.status).toBe(200);

    const scanLoc = await requestJson(
      port,
      "POST",
      "/api/mobile/picking/scan-location",
      {
        taskId,
        scannedValue: locationCode,
        clientEventId: "http-loc-1",
        deviceId: "pda-http",
        operatorId: "op-http",
      },
      { "X-Device-ID": "pda-http" },
    );
    expect(scanLoc.status).toBe(200);
    expect(scanLoc.json?.accepted).toBe(true);
  });
});
