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
import { InventoryService } from "../src/services/inventory/InventoryService.js";
import {
  MobileCountUploadService,
  MobileHttpServer,
  MobileSettingsService,
  resetMobileHttpServerForTests,
  type MobileApiSettings,
} from "../src/services/mobile/index.js";
import {
  StocktakeQuickService,
  StocktakeService,
} from "../src/services/stocktake/index.js";

function requestJson(
  port: number,
  method: string,
  pathName: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathName,
        method,
        headers: {
          "Content-Type": "application/json",
          ...(data
            ? { "Content-Length": Buffer.byteLength(data) }
            : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: Record<string, unknown> = {};
          try {
            json = JSON.parse(text) as Record<string, unknown>;
          } catch {
            json = { raw: text };
          }
          resolve({ status: res.statusCode ?? 0, json });
        });
      },
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

describe("Stage 16.3 mobile quick count API", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let products: ProductRepository;
  let productLocations: ProductLocationRepository;
  let settingsSvc: MobileSettingsService;
  let uploadSvc: MobileCountUploadService;
  let stocktake: StocktakeService;
  let quick: StocktakeQuickService;
  let inventory: InventoryService;
  let server: MobileHttpServer;
  let port: number;

  function seed() {
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p1 = products.create({
      reference: "905001",
      name: "Lamp",
      barcode: "8053630050015",
    });
    const p2 = products.create({
      reference: "905002",
      name: "Bulb",
      barcode: "8053630050022",
    });
    productLocations.create({
      product_id: p1.id,
      location_id: loc.id,
      quantity: 10,
    });
    productLocations.create({
      product_id: p2.id,
      location_id: loc.id,
      quantity: 3,
    });
    return { wh, p1, p2 };
  }

  beforeEach(async () => {
    resetMobileHttpServerForTests();
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    products = new ProductRepository(db);
    productLocations = new ProductLocationRepository(db);
    settingsSvc = new MobileSettingsService(db);
    uploadSvc = new MobileCountUploadService(db);
    stocktake = new StocktakeService(db);
    quick = new StocktakeQuickService(db);
    inventory = new InventoryService(db);
    seed();

    let started = false;
    for (let attempt = 0; attempt < 8 && !started; attempt++) {
      port = 19000 + Math.floor(Math.random() * 4000) + attempt;
      const settings: MobileApiSettings = {
        ...settingsSvc.load(),
        enabled: true,
        listenHost: "127.0.0.1",
        port,
        apiToken: "test-token",
        requireToken: true,
        defaultWarehouseId: 1,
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
    if (!started) throw new Error("unable to bind mobile test server");
  });

  afterEach(async () => {
    await server.stop();
    resetMobileHttpServerForTests();
    db.close();
  });

  it("1-4. ping disabled / token / no secrets", async () => {
    settingsSvc.save({ ...settingsSvc.load(), enabled: false, port });
    await server.restart();
    expect(server.getStatus().running).toBe(false);

    settingsSvc.save({
      ...settingsSvc.load(),
      enabled: true,
      requireToken: true,
      apiToken: "test-token",
      port,
      listenHost: "127.0.0.1",
    });
    await server.restart();

    let res = await requestJson(port, "GET", "/api/mobile/ping", undefined, {
      Authorization: "Bearer wrong",
    });
    expect(res.status).toBe(401);
    expect(res.json.code).toBe("UNAUTHORIZED");

    res = await requestJson(port, "GET", "/api/mobile/ping", undefined, {
      Authorization: "Bearer test-token",
    });
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(res.json.server).toBe("SIGLOW-WMS");
    expect(JSON.stringify(res.json)).not.toMatch(/password|sqlite/i);
    expect(res.json.features).toBeTruthy();
  });

  it("5-8. upload + idempotency", async () => {
    const payload = {
      sessionCode: "QC-TEST-001",
      sessionName: "粗盘-test",
      operatorName: "Mario",
      deviceId: "PDA-01",
      items: [
        { barcode: "8053630050015", quantity: 12 },
        { barcode: "000999", quantity: 2 },
      ],
    };
    const headers = {
      Authorization: "Bearer test-token",
      "Idempotency-Key": "QC-TEST-001",
      "X-Device-ID": "PDA-01",
    };
    const r1 = await requestJson(
      port,
      "POST",
      "/api/mobile/count-sessions",
      payload,
      headers,
    );
    expect(r1.status).toBe(200);
    expect(r1.json.ok).toBe(true);
    expect(r1.json.duplicate).toBe(false);
    expect(r1.json.receivedItems).toBe(2);
    expect(r1.json.matchedItems).toBe(1);
    expect(r1.json.unmatchedItems).toBe(1);
    const orderId = r1.json.stocktakeOrderId as number;
    const order = stocktake.getOrder(orderId)!;
    expect(order.count_mode).toBe("quick");
    expect(order.source_type).toBe("mobile_quick_count");

    const r2 = await requestJson(
      port,
      "POST",
      "/api/mobile/count-sessions",
      payload,
      headers,
    );
    expect(r2.json.duplicate).toBe(true);
    expect(r2.json.uploadId).toBe(r1.json.uploadId);
    const countOrders = db
      .prepare(
        `SELECT COUNT(*) AS c FROM stocktake_orders WHERE source_type = 'mobile_quick_count'`,
      )
      .get() as { c: number };
    expect(countOrders.c).toBe(1);

    const r3 = await requestJson(
      port,
      "POST",
      "/api/mobile/count-sessions",
      { ...payload, items: [{ barcode: "8053630050015", quantity: 99 }] },
      headers,
    );
    expect(r3.status).toBe(409);
    expect(r3.json.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("10-14. validation + leading zero + alphanum", async () => {
    const headers = {
      Authorization: "Bearer test-token",
      "Idempotency-Key": "K1",
    };
    let res = await requestJson(
      port,
      "POST",
      "/api/mobile/count-sessions",
      { sessionCode: "S1", items: [] },
      headers,
    );
    expect(res.status).toBe(400);

    res = await requestJson(
      port,
      "POST",
      "/api/mobile/count-sessions",
      {
        sessionCode: "S2",
        items: [{ barcode: "8053630050015", quantity: -1 }],
      },
      { ...headers, "Idempotency-Key": "K2" },
    );
    expect(res.status).toBe(400);

    res = await requestJson(
      port,
      "POST",
      "/api/mobile/count-sessions",
      {
        sessionCode: "S3",
        items: [{ barcode: "8053630050015", quantity: 1.5 }],
      },
      { ...headers, "Idempotency-Key": "K3" },
    );
    // Bare float quantity rejected — must use quantityMinor + decimalScale (no round).
    expect(res.status).toBe(400);

    res = await requestJson(
      port,
      "POST",
      "/api/mobile/count-sessions",
      {
        sessionCode: "S3ok",
        items: [
          {
            barcode: "8053630050015",
            quantityMinor: 15,
            decimalScale: 1,
          },
        ],
      },
      { ...headers, "Idempotency-Key": "K3ok" },
    );
    expect(res.status).toBe(200);

    res = await requestJson(
      port,
      "POST",
      "/api/mobile/count-sessions",
      {
        sessionCode: "S3b",
        items: [{ barcode: "8053630050015", quantity: Number.NaN }],
      },
      { ...headers, "Idempotency-Key": "K3b" },
    );
    expect(res.status).toBe(400);

    // leading zero unmatched preserved
    res = await requestJson(
      port,
      "POST",
      "/api/mobile/count-sessions",
      {
        sessionCode: "S4",
        items: [{ barcode: "00012345", quantity: 1 }],
      },
      { ...headers, "Idempotency-Key": "K4" },
    );
    expect(res.status).toBe(200);
    const detail = uploadSvc.getUpload(
      (
        db
          .prepare(`SELECT id FROM mobile_count_uploads WHERE mobile_session_code='S4'`)
          .get() as { id: number }
      ).id,
    )!;
    expect(detail.items[0]!.barcode).toBe("00012345");

    res = await requestJson(
      port,
      "POST",
      "/api/mobile/count-sessions",
      {
        sessionCode: "S5",
        items: [{ barcode: "ABC-123_xyz", quantity: 2 }],
      },
      { ...headers, "Idempotency-Key": "K5" },
    );
    expect(res.status).toBe(200);
  });

  it("15-17. unmatched / ambiguous / multi-barcode product rollup", () => {
    const productId = (
      db
        .prepare(`SELECT id FROM products WHERE reference='905001'`)
        .get() as { id: number }
    ).id;
    db.prepare(
      `INSERT INTO product_barcodes (product_id, barcode, label, created_at)
       VALUES (?, 'ALIAS-P1', 'pack', ?)`,
    ).run(productId, new Date().toISOString());

    const settings = settingsSvc.load();
    const result = uploadSvc.upload(
      {
        sessionCode: "S-MULTI",
        deviceId: "PDA-02",
        items: [
          { barcode: "8053630050015", quantity: 10 },
          { barcode: "ALIAS-P1", quantity: 20 },
          { barcode: "UNKNOWN", quantity: 1 },
        ],
      },
      {
        settings,
        idempotencyKey: "S-MULTI",
        deviceHeader: "PDA-02",
      },
    );
    expect(result.matchedItems).toBe(2);
    expect(result.unmatchedItems).toBe(1);
    const orderId = result.stocktakeOrderId!;
    const summary = quick.listSummaryPage({
      orderId,
      page: 1,
      filter: "all",
    });
    const row = summary.rows.find((r) => r.productId === productId);
    expect(row?.countedQuantity).toBe(30);
  });

  it("19-21,25-29. review lock + no inventory write + detailed review idempotent + items-only", async () => {
    const settings = settingsSvc.load();
    const result = uploadSvc.upload(
      {
        sessionCode: "S-DONE",
        deviceId: "PDA-03",
        items: [{ barcode: "8053630050015", quantity: 7 }],
        // no transactions — v0.1.0 compatible
      },
      {
        settings,
        idempotencyKey: "S-DONE",
        deviceHeader: "PDA-03",
      },
    );
    expect(
      result.warnings.some(
        (w) =>
          w.code === "LEGACY_TRANSACTIONS" || w.message.includes("流水"),
      ),
    ).toBe(true);
    const orderId = result.stocktakeOrderId!;
    quick.enterReview(orderId);

    expect(() =>
      uploadSvc.upload(
        {
          sessionCode: "S-DONE",
          deviceId: "PDA-03",
          revision: 2,
          items: [{ barcode: "8053630050015", quantity: 9 }],
        },
        {
          settings,
          idempotencyKey: "S-DONE-2",
          deviceHeader: "PDA-03",
        },
      ),
    ).toThrow(/SESSION_LOCKED|审核|完成/);

    const txBefore = db
      .prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`)
      .get() as { c: number };
    quick.complete(orderId);
    const txAfter = db
      .prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`)
      .get() as { c: number };
    expect(txAfter.c).toBe(txBefore.c);

    const qty = (
      db
        .prepare(
          `SELECT SUM(quantity) AS q FROM product_locations WHERE product_id = 1`,
        )
        .get() as { q: number }
    ).q;
    expect(qty).toBe(10); // unchanged

    const d1 = quick.createDetailedReview({
      quickOrderId: orderId,
      productIds: [1],
    });
    const d2 = quick.createDetailedReview({
      quickOrderId: orderId,
      productIds: [1],
    });
    expect(d2.detailedOrder.id).toBe(d1.detailedOrder.id);
    void inventory;
  });

  it("23. max items limit", () => {
    const settings = {
      ...settingsSvc.load(),
      maxItems: 2,
    };
    expect(() =>
      uploadSvc.upload(
        {
          sessionCode: "S-MAX",
          items: [
            { barcode: "A", quantity: 1 },
            { barcode: "B", quantity: 1 },
            { barcode: "C", quantity: 1 },
          ],
        },
        {
          settings,
          idempotencyKey: "S-MAX",
          deviceHeader: "PDA",
        },
      ),
    ).toThrow(/最多/);
  });

  describe("Stage 16.4 idempotency semantics", () => {
    it("1. same key + same payload → duplicate, no extra rows", () => {
      const settings = settingsSvc.load();
      const body = {
        sessionCode: "IDEM-1",
        sessionId: "uuid-idem-1",
        deviceId: "PDA-IDEM",
        items: [{ barcode: "8053630050015", quantity: 3 }],
      };
      const r1 = uploadSvc.upload(body, {
        settings,
        idempotencyKey: "KEY-IDEM-1",
        deviceHeader: "PDA-IDEM",
      });
      const r2 = uploadSvc.upload(body, {
        settings,
        idempotencyKey: "KEY-IDEM-1",
        deviceHeader: "PDA-IDEM",
      });
      expect(r2.duplicate).toBe(true);
      expect(r2.uploadId).toBe(r1.uploadId);
      const rows = db
        .prepare(
          `SELECT COUNT(*) AS c FROM mobile_count_uploads WHERE mobile_session_code='IDEM-1'`,
        )
        .get() as { c: number };
      expect(rows.c).toBe(1);
    });

    it("2. same key + different payload → 409 even if revision higher", () => {
      const settings = settingsSvc.load();
      uploadSvc.upload(
        {
          sessionCode: "IDEM-2",
          deviceId: "PDA-IDEM",
          revision: 1,
          items: [{ barcode: "8053630050015", quantity: 1 }],
        },
        {
          settings,
          idempotencyKey: "KEY-IDEM-2",
          deviceHeader: "PDA-IDEM",
        },
      );
      expect(() =>
        uploadSvc.upload(
          {
            sessionCode: "IDEM-2",
            deviceId: "PDA-IDEM",
            revision: 2,
            items: [{ barcode: "8053630050015", quantity: 99 }],
          },
          {
            settings,
            idempotencyKey: "KEY-IDEM-2",
            deviceHeader: "PDA-IDEM",
          },
        ),
      ).toThrow(/IDEMPOTENCY_CONFLICT|幂等键/);
    });

    it("3. new key + higher revision while counting → new immutable upload", () => {
      const settings = settingsSvc.load();
      const r1 = uploadSvc.upload(
        {
          sessionCode: "IDEM-3",
          sessionId: "uuid-idem-3",
          deviceId: "PDA-IDEM",
          revision: 1,
          items: [{ barcode: "8053630050015", quantity: 5 }],
        },
        {
          settings,
          idempotencyKey: "KEY-IDEM-3-r1",
          deviceHeader: "PDA-IDEM",
        },
      );
      const prevRow = db
        .prepare(
          `SELECT id, payload_hash, mobile_revision, total_quantity FROM mobile_count_uploads WHERE upload_uuid = ?`,
        )
        .get(r1.uploadId) as {
        id: number;
        payload_hash: string;
        mobile_revision: number;
        total_quantity: number;
      };
      const prevItems = (
        db
          .prepare(
            `SELECT barcode, quantity FROM mobile_count_upload_items WHERE upload_id = ?`,
          )
          .all(prevRow.id) as Array<{ barcode: string; quantity: number }>
      ).map((i) => ({ ...i }));

      const r2 = uploadSvc.upload(
        {
          sessionCode: "IDEM-3",
          sessionId: "uuid-idem-3",
          deviceId: "PDA-IDEM",
          revision: 2,
          items: [{ barcode: "8053630050015", quantity: 8 }],
        },
        {
          settings,
          idempotencyKey: "KEY-IDEM-3-r2",
          deviceHeader: "PDA-IDEM",
        },
      );
      expect(r2.duplicate).toBe(false);
      expect(r2.uploadId).not.toBe(r1.uploadId);
      expect(r2.stocktakeOrderId).toBe(r1.stocktakeOrderId);

      const afterPrev = db
        .prepare(
          `SELECT payload_hash, mobile_revision, total_quantity FROM mobile_count_uploads WHERE id = ?`,
        )
        .get(prevRow.id) as {
        payload_hash: string;
        mobile_revision: number;
        total_quantity: number;
      };
      expect(afterPrev.payload_hash).toBe(prevRow.payload_hash);
      expect(afterPrev.mobile_revision).toBe(1);
      expect(afterPrev.total_quantity).toBe(5);
      const afterItems = db
        .prepare(
          `SELECT barcode, quantity FROM mobile_count_upload_items WHERE upload_id = ?`,
        )
        .all(prevRow.id) as Array<{ barcode: string; quantity: number }>;
      expect(afterItems).toEqual(prevItems);

      const all = db
        .prepare(
          `SELECT mobile_revision, previous_upload_id FROM mobile_count_uploads
           WHERE mobile_session_code='IDEM-3' ORDER BY mobile_revision`,
        )
        .all() as Array<{
        mobile_revision: number;
        previous_upload_id: number | null;
      }>;
      expect(all).toHaveLength(2);
      expect(all[1]!.previous_upload_id).toBe(prevRow.id);

      const summary = quick.listSummaryPage({
        orderId: r2.stocktakeOrderId!,
        page: 1,
        filter: "all",
      });
      const counted = summary.rows.reduce(
        (s, row) => s + row.countedQuantity,
        0,
      );
      expect(counted).toBe(8);
    });

    it("4. lower revision → STALE_REVISION", () => {
      const settings = settingsSvc.load();
      uploadSvc.upload(
        {
          sessionCode: "IDEM-4",
          deviceId: "PDA-IDEM",
          revision: 3,
          items: [{ barcode: "8053630050015", quantity: 1 }],
        },
        {
          settings,
          idempotencyKey: "KEY-IDEM-4-r3",
          deviceHeader: "PDA-IDEM",
        },
      );
      expect(() =>
        uploadSvc.upload(
          {
            sessionCode: "IDEM-4",
            deviceId: "PDA-IDEM",
            revision: 2,
            items: [{ barcode: "8053630050015", quantity: 1 }],
          },
          {
            settings,
            idempotencyKey: "KEY-IDEM-4-r2",
            deviceHeader: "PDA-IDEM",
          },
        ),
      ).toThrow(/STALE_REVISION|低于/);
    });

    it("5. review status + new revision → SESSION_LOCKED", () => {
      const settings = settingsSvc.load();
      const r1 = uploadSvc.upload(
        {
          sessionCode: "IDEM-5",
          deviceId: "PDA-IDEM",
          items: [{ barcode: "8053630050015", quantity: 2 }],
        },
        {
          settings,
          idempotencyKey: "KEY-IDEM-5-r1",
          deviceHeader: "PDA-IDEM",
        },
      );
      quick.enterReview(r1.stocktakeOrderId!);
      try {
        uploadSvc.upload(
          {
            sessionCode: "IDEM-5",
            deviceId: "PDA-IDEM",
            revision: 2,
            items: [{ barcode: "8053630050015", quantity: 4 }],
          },
          {
            settings,
            idempotencyKey: "KEY-IDEM-5-r2",
            deviceHeader: "PDA-IDEM",
          },
        );
        expect.unreachable("should throw");
      } catch (err) {
        expect((err as { code?: string }).code).toBe("SESSION_LOCKED");
      }
    });

    it("6. completed status + new revision → SESSION_LOCKED", () => {
      const settings = settingsSvc.load();
      const r1 = uploadSvc.upload(
        {
          sessionCode: "IDEM-6",
          deviceId: "PDA-IDEM",
          items: [{ barcode: "8053630050015", quantity: 2 }],
        },
        {
          settings,
          idempotencyKey: "KEY-IDEM-6-r1",
          deviceHeader: "PDA-IDEM",
        },
      );
      quick.enterReview(r1.stocktakeOrderId!);
      quick.complete(r1.stocktakeOrderId!);
      try {
        uploadSvc.upload(
          {
            sessionCode: "IDEM-6",
            deviceId: "PDA-IDEM",
            revision: 2,
            items: [{ barcode: "8053630050015", quantity: 4 }],
          },
          {
            settings,
            idempotencyKey: "KEY-IDEM-6-r2",
            deviceHeader: "PDA-IDEM",
          },
        );
        expect.unreachable("should throw");
      } catch (err) {
        expect((err as { code?: string }).code).toBe("SESSION_LOCKED");
      }
    });

    it("7. historical upload rows are never overwritten", () => {
      const settings = settingsSvc.load();
      const r1 = uploadSvc.upload(
        {
          sessionCode: "IDEM-7",
          deviceId: "PDA-IDEM",
          revision: 1,
          items: [
            { barcode: "8053630050015", quantity: 1 },
            { barcode: "UNKNOWN-X", quantity: 2 },
          ],
        },
        {
          settings,
          idempotencyKey: "KEY-IDEM-7-r1",
          deviceHeader: "PDA-IDEM",
        },
      );
      const id1 = (
        db
          .prepare(
            `SELECT id FROM mobile_count_uploads WHERE upload_uuid = ?`,
          )
          .get(r1.uploadId) as { id: number }
      ).id;
      const snap = db
        .prepare(`SELECT * FROM mobile_count_uploads WHERE id = ?`)
        .get(id1) as Record<string, unknown>;
      const itemSnap = db
        .prepare(
          `SELECT barcode, quantity, match_status FROM mobile_count_upload_items WHERE upload_id = ? ORDER BY barcode`,
        )
        .all(id1);

      uploadSvc.upload(
        {
          sessionCode: "IDEM-7",
          deviceId: "PDA-IDEM",
          revision: 2,
          items: [{ barcode: "8053630050015", quantity: 10 }],
        },
        {
          settings,
          idempotencyKey: "KEY-IDEM-7-r2",
          deviceHeader: "PDA-IDEM",
        },
      );

      const after = db
        .prepare(`SELECT * FROM mobile_count_uploads WHERE id = ?`)
        .get(id1) as Record<string, unknown>;
      expect(after.payload_hash).toBe(snap.payload_hash);
      expect(after.idempotency_key).toBe(snap.idempotency_key);
      expect(after.mobile_revision).toBe(1);
      expect(after.total_quantity).toBe(3);
      expect(
        db
          .prepare(
            `SELECT barcode, quantity, match_status FROM mobile_count_upload_items WHERE upload_id = ? ORDER BY barcode`,
          )
          .all(id1),
      ).toEqual(itemSnap);
    });
  });
});
