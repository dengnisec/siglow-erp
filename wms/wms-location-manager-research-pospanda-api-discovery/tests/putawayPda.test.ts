import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import {
  MobileHttpServer,
  MobileSettingsService,
  resetMobileHttpServerForTests,
  type MobileApiSettings,
} from "../src/services/mobile/index.js";
import {
  PutawayPdaService,
  PutawayRecommendationService,
  PutawayTaskService,
} from "../src/services/putaway/index.js";

function request(
  port: number,
  pathName: string,
  headers?: Record<string, string>,
): Promise<{ status: number; json?: Record<string, unknown> | undefined; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathName,
        method: "GET",
        headers,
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
          resolve({ status: res.statusCode ?? 0, json, text });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("Putaway PDA lookup", () => {
  let db: SqliteDatabase;
  let warehouseId: number;
  let stagingId: number;
  let pickA: number;
  let productId: number;
  let taskId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    const warehouses = new WarehouseRepository(db);
    const products = new ProductRepository(db);
    const locs = new LocationRepository(db);
    const inventory = new InventoryService(db);
    const tasks = new PutawayTaskService(db);

    warehouseId = warehouses.create({ code: "WH-PDA", name: "PDA WH" }).id;
    productId = products.create({
      reference: "901094",
      name: "Test SKU",
      barcode: "8053630091094",
    }).id;
    stagingId = locs.create({
      warehouse_id: warehouseId,
      aisle: "R",
      zone: 1,
      level: 1,
      position: 1,
    }).id;
    pickA = locs.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 8,
      level: 2,
      position: 3,
    }).id;
    db.prepare(`UPDATE locations SET location_role = 'receiving', max_units = 10000 WHERE id = ?`).run(
      stagingId,
    );
    db.prepare(
      `UPDATE locations SET location_role = 'picking', max_units = 1000 WHERE id = ?`,
    ).run(pickA);

    const pl = inventory.increaseInventory({
      productId,
      locationId: stagingId,
      quantity: 20,
      sourceType: "inbound",
      sourceRef: "IN-PDA",
    });
    taskId = tasks.createTask({
      warehouseId,
      sourceType: "receiving",
      sourceId: "IN-PDA",
      inventoryRelationId: pl.productLocation.id,
      productId,
      quantityToPutaway: 20,
      currentLocationId: stagingId,
      createdBy: "tester",
    }).id;
  });

  it("looks up location by SKU and barcode after publish", () => {
    const pda = new PutawayPdaService(db);
    pda.publish({
      warehouseId,
      items: [{ taskId, locationId: pickA, quantity: 20 }],
      actor: "test",
    });
    const bySku = pda.lookup("901094", warehouseId);
    expect(bySku.found).toBe(true);
    if (bySku.found) {
      expect(bySku.locationCode).toBe("A-08-02-03");
      expect(bySku.productReference).toBe("901094");
    }
    const byBarcode = pda.lookup("8053630091094", warehouseId);
    expect(byBarcode.found).toBe(true);
    if (byBarcode.found) expect(byBarcode.locationCode).toBe("A-08-02-03");
    const miss = pda.lookup("999999", warehouseId);
    expect(miss.found).toBe(false);
  });

  it("batch recommend publishes locations for PDA scan", async () => {
    const recommend = new PutawayRecommendationService(db);
    await recommend.batchRecommendPreview({ warehouseId, taskIds: [taskId] });
    const pda = new PutawayPdaService(db);
    const hit = pda.lookup("901094", warehouseId);
    expect(hit.found).toBe(true);
    if (hit.found) expect(hit.locationCode).toMatch(/^A-/);
  });
});

describe("Putaway PDA HTTP", () => {
  let db: SqliteDatabase;
  let server: MobileHttpServer;
  let port: number;
  let warehouseId: number;

  afterEach(async () => {
    await server?.stop().catch(() => undefined);
    resetMobileHttpServerForTests();
  });

  beforeEach(async () => {
    resetMobileHttpServerForTests();
    db = openMemoryDatabase();
    const warehouses = new WarehouseRepository(db);
    const products = new ProductRepository(db);
    const locs = new LocationRepository(db);
    const inventory = new InventoryService(db);
    const tasks = new PutawayTaskService(db);
    warehouseId = warehouses.create({ code: "WH-HTTP", name: "HTTP WH" }).id;
    const productId = products.create({
      reference: "901095",
      name: "HTTP SKU",
      barcode: "8053630091095",
    }).id;
    const stagingId = locs.create({
      warehouse_id: warehouseId,
      aisle: "R",
      zone: 1,
      level: 1,
      position: 1,
    }).id;
    const pickA = locs.create({
      warehouse_id: warehouseId,
      aisle: "B",
      zone: 1,
      level: 1,
      position: 2,
    }).id;
    db.prepare(`UPDATE locations SET location_role = 'receiving', max_units = 10000 WHERE id = ?`).run(
      stagingId,
    );
    db.prepare(
      `UPDATE locations SET location_role = 'storage', max_units = 1000 WHERE id = ?`,
    ).run(pickA);
    const pl = inventory.increaseInventory({
      productId,
      locationId: stagingId,
      quantity: 5,
      sourceType: "inbound",
      sourceRef: "IN-HTTP",
    });
    const taskId = tasks.createTask({
      warehouseId,
      sourceType: "receiving",
      sourceId: "IN-HTTP",
      inventoryRelationId: pl.productLocation.id,
      productId,
      quantityToPutaway: 5,
      currentLocationId: stagingId,
      createdBy: "tester",
    }).id;
    new PutawayPdaService(db).publish({
      warehouseId,
      items: [{ taskId, locationId: pickA, quantity: 5 }],
    });

    const settingsSvc = new MobileSettingsService(db);
    let started = false;
    for (let attempt = 0; attempt < 8 && !started; attempt++) {
      port = 19100 + Math.floor(Math.random() * 4000) + attempt;
      const settings: MobileApiSettings = {
        ...settingsSvc.load(),
        enabled: true,
        listenHost: "127.0.0.1",
        port,
        apiToken: "",
        requireToken: false,
        defaultWarehouseId: warehouseId,
      };
      settingsSvc.save(settings);
      server = new MobileHttpServer(db);
      try {
        await server.start();
        started = true;
      } catch {
        await server.stop().catch(() => undefined);
      }
    }
    if (!started) throw new Error("unable to bind putaway pda test server");
  });

  it("serves PDA page and lookup by SKU", async () => {
    const page = await request(port, `/pda/putaway?warehouseId=${warehouseId}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain("扫货号");
    const lookup = await request(
      port,
      `/api/mobile/putaway/lookup?q=901095&warehouseId=${warehouseId}`,
    );
    expect(lookup.status).toBe(200);
    expect(lookup.json?.found).toBe(true);
    expect(lookup.json?.locationCode).toBe("B-01-01-02");
  });
});
