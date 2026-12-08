import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import {
  MobileApiError,
  MobileCountJobService,
  MobileCountUploadService,
  MobileDeviceRegistryService,
  MobileHttpServer,
  MobileSettingsService,
  compareSemver,
  resetMobileHttpServerForTests,
} from "../src/services/mobile/index.js";
import http from "node:http";

function requestJson(
  port: number,
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method,
        headers: {
          ...(payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(payload),
              }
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
    if (payload) req.write(payload);
    req.end();
  });
}

describe("compareSemver", () => {
  it("compares numeric segments not string order", () => {
    expect(compareSemver("0.1.9", "0.1.10")).toBe(-1);
    expect(compareSemver("0.2.0", "0.1.3")).toBe(1);
    expect(compareSemver("0.2.0", "0.2.0")).toBe(0);
    expect(compareSemver("v0.2.0", "0.2.0")).toBe(0);
    expect(compareSemver("0.1.0", "0.2.0")).toBe(-1);
  });
});

describe("MobileDeviceRegistryService", () => {
  let db: SqliteDatabase;
  let registry: MobileDeviceRegistryService;
  let jobs: MobileCountJobService;
  let uploads: MobileCountUploadService;
  let settingsSvc: MobileSettingsService;
  let warehouseId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    registry = new MobileDeviceRegistryService(db);
    jobs = new MobileCountJobService(db);
    uploads = new MobileCountUploadService(db);
    settingsSvc = new MobileSettingsService(db);
    const warehouses = new WarehouseRepository(db);
    const locations = new LocationRepository(db);
    const products = new ProductRepository(db);
    const productLocations = new ProductLocationRepository(db);
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    warehouseId = wh.id;
    const loc = locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p1 = products.create({
      reference: "SKU1",
      name: "P1",
      barcode: "8053630050015",
    });
    productLocations.create({
      product_id: p1.id,
      location_id: loc.id,
      quantity: 10,
    });
    settingsSvc.save({
      ...settingsSvc.load(),
      enabled: true,
      requireToken: true,
      apiToken: "test-token",
      defaultWarehouseId: warehouseId,
      listenHost: "127.0.0.1",
    });
  });

  it("registers device on ping upsert", () => {
    const row = registry.upsertOnPing({
      deviceId: "PDA-01",
      appVersion: "1.0.0-rc.1",
      androidVersion: "13",
      catalogVersion: "cat-1",
      tokenOk: true,
    });
    expect(row.device_id).toBe("PDA-01");
    expect(row.status).toBe("ACTIVE");
    expect(row.last_app_version).toBe("1.0.0-rc.1");
    expect(registry.listDevices()).toHaveLength(1);
  });

  it("marks outdated when below recommended", () => {
    const row = registry.upsertOnPing({
      deviceId: "PDA-OLD",
      appVersion: "0.1.3",
    });
    expect(row.status).toBe("OUTDATED");
    const extras = registry.buildPingExtras(row);
    expect(extras.warnings.some((w) => w.code === "APP_VERSION_OUTDATED")).toBe(
      true,
    );
  });

  it("legacy client without appVersion still works", () => {
    const row = registry.upsertOnPing({ deviceId: "PDA-LEGACY" });
    expect(row.status).toBe("UNREGISTERED");
    expect(registry.isAllowed("PDA-LEGACY")).toBe(true);
  });

  it("disable blocks claim; re-enable restores; audit rows", () => {
    registry.upsertOnPing({ deviceId: "PDA-01", appVersion: "0.2.0" });
    registry.setStatus("PDA-01", "disable", {
      operatorName: "admin",
      note: "lost device",
    });
    expect(registry.isAllowed("PDA-01")).toBe(false);

    const created = jobs.createJob({
      jobName: "Claim gate",
      warehouseId,
      assignments: [{ zoneName: "A", locationFrom: "A01", locationTo: "A10" }],
    });
    jobs.publishJob(Number(created.job.id));
    const a = (created.assignments as Array<Record<string, unknown>>)[0]!;
    const issued = jobs.issueClaimToken(Number(a.id), { ttlHours: 24 });

    expect(() =>
      // claim check is in HTTP layer; mirror isAllowed gate here
      (() => {
        if (!registry.isAllowed("PDA-01")) {
          throw new MobileApiError("DEVICE_DISABLED", "disabled", 403);
        }
        return jobs.claimAssignment({
          jobUuid: String(created.job.job_uuid),
          assignmentUuid: String(a.assignment_uuid),
          claimToken: issued.claimToken,
          deviceId: "PDA-01",
        });
      })(),
    ).toThrow(MobileApiError);

    registry.setStatus("PDA-01", "enable", { operatorName: "admin" });
    expect(registry.isAllowed("PDA-01")).toBe(true);
    const claimed = jobs.claimAssignment({
      jobUuid: String(created.job.job_uuid),
      assignmentUuid: String(a.assignment_uuid),
      claimToken: issued.claimToken,
      deviceId: "PDA-01",
    });
    expect(claimed.ok).toBe(true);

    const audit = registry.listAudit("PDA-01");
    expect(audit.some((x) => x.action === "DISABLE")).toBe(true);
    expect(audit.some((x) => x.action === "ENABLE")).toBe(true);
    expect(audit.some((x) => x.action === "REGISTER")).toBe(true);
  });

  it("disable upload returns review required without data loss", () => {
    registry.upsertOnPing({ deviceId: "PDA-01", appVersion: "0.2.0" });
    registry.setStatus("PDA-01", "disable");

    const result = uploads.upload(
      {
        sessionCode: "QC-DIS-001",
        deviceId: "PDA-01",
        appVersion: "0.2.0",
        items: [{ barcode: "8053630050015", quantity: 3 }],
      },
      {
        settings: settingsSvc.load(),
        idempotencyKey: "QC-DIS-001",
        deviceHeader: "PDA-01",
      },
    );
    expect(result.ok).toBe(true);
    expect(result.uploadId).toBeTruthy();

    // HTTP layer marks NEEDS_REVIEW + warning; simulate same post-step
    db.prepare(
      `UPDATE mobile_count_uploads SET status = 'NEEDS_REVIEW' WHERE upload_uuid = ?`,
    ).run(result.uploadId);
    const row = db
      .prepare(`SELECT status FROM mobile_count_uploads WHERE upload_uuid = ?`)
      .get(result.uploadId) as { status: string };
    expect(row.status).toBe("NEEDS_REVIEW");
    const count = db
      .prepare(`SELECT COUNT(*) AS c FROM mobile_count_uploads`)
      .get() as { c: number };
    expect(count.c).toBe(1);
  });
});

describe("MobileHttpServer device registry integration", () => {
  let db: SqliteDatabase;
  let server: MobileHttpServer;
  let port: number;
  let jobs: MobileCountJobService;
  let registry: MobileDeviceRegistryService;
  let warehouseId: number;

  beforeEach(async () => {
    resetMobileHttpServerForTests();
    db = openMemoryDatabase();
    registry = new MobileDeviceRegistryService(db);
    jobs = new MobileCountJobService(db);
    const warehouses = new WarehouseRepository(db);
    const locations = new LocationRepository(db);
    const products = new ProductRepository(db);
    const productLocations = new ProductLocationRepository(db);
    warehouseId = warehouses.create({ code: "WH1", name: "Main" }).id;
    const loc = locations.create({
      warehouse_id: warehouseId,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    const p1 = products.create({
      reference: "SKU1",
      name: "P1",
      barcode: "8053630050015",
    });
    productLocations.create({
      product_id: p1.id,
      location_id: loc.id,
      quantity: 10,
    });
    const settingsSvc = new MobileSettingsService(db);
    port = 18700 + Math.floor(Math.random() * 1000);
    settingsSvc.save({
      ...settingsSvc.load(),
      enabled: true,
      requireToken: true,
      apiToken: "test-token",
      port,
      listenHost: "127.0.0.1",
      defaultWarehouseId: warehouseId,
    });
    server = new MobileHttpServer(db);
    await server.start();
  });

  afterEach(async () => {
    await server.stop();
    resetMobileHttpServerForTests();
    db.close();
  });

  it("ping registers device and returns version fields", async () => {
    const res = await requestJson(
      port,
      "GET",
      "/api/mobile/ping?deviceId=PDA-HTTP&appVersion=1.0.0-rc.1",
      undefined,
      { Authorization: "Bearer test-token", "X-Device-ID": "PDA-HTTP" },
    );
    expect(res.status).toBe(200);
    expect(res.json.ok).toBe(true);
    expect(res.json.minimumSupportedAppVersion).toBe("0.1.0");
    expect(res.json.recommendedAppVersion).toBe("1.0.0-rc.2");
    expect(res.json.latestAppVersion).toBe("1.0.0-rc.2");
    expect(res.json.deviceStatus).toBe("ACTIVE");
    expect(registry.getByDeviceId("PDA-HTTP")?.last_app_version).toBe("1.0.0-rc.1");
  });

  it("legacy ping without appVersion still 200", async () => {
    const res = await requestJson(
      port,
      "GET",
      "/api/mobile/ping",
      undefined,
      { Authorization: "Bearer test-token", "X-Device-ID": "PDA-LEGACY" },
    );
    expect(res.status).toBe(200);
    expect(res.json.deviceStatus).toBe("UNREGISTERED");
    expect(res.json.ok).toBe(true);
  });

  it("disabled device: ping warns, claim blocked, upload kept with review warning", async () => {
    registry.upsertOnPing({ deviceId: "PDA-X", appVersion: "0.2.0" });
    registry.setStatus("PDA-X", "disable");

    const ping = await requestJson(
      port,
      "GET",
      "/api/mobile/ping?deviceId=PDA-X&appVersion=0.2.0",
      undefined,
      { Authorization: "Bearer test-token", "X-Device-ID": "PDA-X" },
    );
    expect(ping.status).toBe(200);
    expect(ping.json.deviceStatus).toBe("DISABLED");
    const pingWarnings = ping.json.warnings as Array<{ code: string }>;
    expect(pingWarnings.some((w) => w.code === "DEVICE_DISABLED")).toBe(true);

    const created = jobs.createJob({
      jobName: "Gate",
      warehouseId,
      assignments: [{ zoneName: "Z", locationFrom: "A01", locationTo: "A05" }],
    });
    jobs.publishJob(Number(created.job.id));
    const a = (created.assignments as Array<Record<string, unknown>>)[0]!;
    const issued = jobs.issueClaimToken(Number(a.id), { ttlHours: 12 });

    const claim = await requestJson(
      port,
      "POST",
      `/api/mobile/count-jobs/${created.job.job_uuid}/assignments/${a.assignment_uuid}/claim`,
      {
        claimToken: issued.claimToken,
        deviceId: "PDA-X",
      },
      { Authorization: "Bearer test-token", "X-Device-ID": "PDA-X" },
    );
    expect(claim.status).toBe(403);
    expect(claim.json.code).toBe("DEVICE_DISABLED");

    const upload = await requestJson(
      port,
      "POST",
      "/api/mobile/count-sessions",
      {
        sessionCode: "QC-DIS-HTTP",
        deviceId: "PDA-X",
        items: [{ barcode: "8053630050015", quantity: 1 }],
      },
      {
        Authorization: "Bearer test-token",
        "X-Device-ID": "PDA-X",
        "Idempotency-Key": "QC-DIS-HTTP",
      },
    );
    expect(upload.status).toBe(200);
    expect(upload.json.ok).toBe(true);
    expect(upload.json.status).toBe("NEEDS_REVIEW");
    const uw = upload.json.warnings as Array<{ code: string }>;
    expect(
      uw.some((w) => w.code === "DEVICE_DISABLED_REVIEW_REQUIRED"),
    ).toBe(true);
    const kept = db
      .prepare(`SELECT COUNT(*) AS c FROM mobile_count_uploads`)
      .get() as { c: number };
    expect(kept.c).toBe(1);
  });
});
