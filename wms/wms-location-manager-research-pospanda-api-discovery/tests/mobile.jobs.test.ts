import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import {
  MobileCountJobService,
  MobileCountUploadService,
  MobileSettingsService,
} from "../src/services/mobile/index.js";
import { StocktakeQuickService } from "../src/services/stocktake/index.js";

describe("MobileCountJobService", () => {
  let db: SqliteDatabase;
  let jobs: MobileCountJobService;
  let uploads: MobileCountUploadService;
  let settingsSvc: MobileSettingsService;
  let quick: StocktakeQuickService;
  let warehouseId: number;
  let p1Id: number;
  let p2Id: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    jobs = new MobileCountJobService(db);
    uploads = new MobileCountUploadService(db);
    settingsSvc = new MobileSettingsService(db);
    quick = new StocktakeQuickService(db);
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
      reference: "905001",
      name: "Lamp",
      barcode: "8053630050015",
    });
    const p2 = products.create({
      reference: "905002",
      name: "Bulb",
      barcode: "8053630050022",
    });
    p1Id = p1.id;
    p2Id = p2.id;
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
    settingsSvc.save({
      ...settingsSvc.load(),
      enabled: true,
      defaultWarehouseId: warehouseId,
      requireToken: false,
    });
  });

  function settings() {
    return settingsSvc.load();
  }

  it("creates and publishes a job", () => {
    const created = jobs.createJob({
      jobName: "Night count",
      warehouseId,
      assignments: [{ zoneName: "A" }, { zoneName: "B" }],
    });
    expect(created.job.status).toBe("DRAFT");
    expect(created.assignments).toHaveLength(2);
    const published = jobs.publishJob(Number(created.job.id));
    expect(published.job.status).toBe("PUBLISHED");
  });

  it("sums two non-overlapping assignment uploads", () => {
    const created = jobs.createJob({
      jobName: "Zones",
      warehouseId,
      assignments: [
        { zoneName: "A", locationFrom: "A-01", locationTo: "A-99" },
        { zoneName: "B", locationFrom: "B-01", locationTo: "B-99" },
      ],
    });
    jobs.publishJob(Number(created.job.id));
    const [a, b] = created.assignments as Array<Record<string, unknown>>;
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();

    const u1 = uploads.upload(
      {
        sessionCode: "JOB-A",
        sessionId: "sess-a",
        deviceId: "PDA-1",
        jobId: String(created.job.job_uuid),
        assignmentId: String(a!.assignment_uuid),
        assignmentRevision: 1,
        items: [{ barcode: "8053630050015", quantity: 4 }],
        transactions: [
          {
            barcode: "8053630050015",
            quantityDelta: 4,
          },
        ],
      },
      {
        settings: settings(),
        idempotencyKey: "job-a-1",
        deviceHeader: "PDA-1",
      },
    );
    expect(u1.duplicate).toBe(false);

    const u2 = uploads.upload(
      {
        sessionCode: "JOB-B",
        sessionId: "sess-b",
        deviceId: "PDA-2",
        jobId: String(created.job.job_uuid),
        assignmentId: String(b!.assignment_uuid),
        assignmentRevision: 1,
        items: [{ barcode: "8053630050022", quantity: 6 }],
        transactions: [
          {
            barcode: "8053630050022",
            quantityDelta: 6,
          },
        ],
      },
      {
        settings: settings(),
        idempotencyKey: "job-b-1",
        deviceHeader: "PDA-2",
      },
    );
    expect(u2.duplicate).toBe(false);

    const detail = jobs.getJob(Number(created.job.id))!;
    expect(detail.summary.uploaded).toBe(2);
    expect(detail.summary.conflicts).toBe(0);
    const orderId = Number(detail.job.stocktake_order_id);
    expect(orderId).toBeGreaterThan(0);
    const summary = quick.listSummaryPage({
      orderId,
      page: 1,
      filter: "all",
    });
    const lamp = summary.rows.find((r) => r.productId === p1Id);
    const bulb = summary.rows.find((r) => r.productId === p2Id);
    expect(lamp?.countedQuantity).toBe(4);
    expect(bulb?.countedQuantity).toBe(6);

    const invTx = db
      .prepare(`SELECT COUNT(*) AS c FROM inventory_transactions`)
      .get() as { c: number };
    expect(invTx.c).toBe(0);
  });

  it("marks device conflict on same assignment from different devices", () => {
    const created = jobs.createJob({
      jobName: "Single zone",
      warehouseId,
      allowMultiDevice: false,
      assignments: [{ zoneName: "A", locationFrom: "A-01", locationTo: "A-99" }],
    });
    jobs.publishJob(Number(created.job.id));
    const asn = (created.assignments as Array<Record<string, unknown>>)[0]!;

    uploads.upload(
      {
        sessionCode: "C1",
        sessionId: "s1",
        deviceId: "PDA-1",
        jobId: String(created.job.job_uuid),
        assignmentId: String(asn.assignment_uuid),
        assignmentRevision: 1,
        items: [{ barcode: "8053630050015", quantity: 1 }],
        transactions: [{ barcode: "8053630050015", quantityDelta: 1 }],
      },
      {
        settings: settings(),
        idempotencyKey: "c1",
        deviceHeader: "PDA-1",
      },
    );

    uploads.upload(
      {
        sessionCode: "C2",
        sessionId: "s2",
        deviceId: "PDA-2",
        jobId: String(created.job.job_uuid),
        assignmentId: String(asn.assignment_uuid),
        assignmentRevision: 1,
        items: [{ barcode: "8053630050015", quantity: 2 }],
        transactions: [{ barcode: "8053630050015", quantityDelta: 2 }],
      },
      {
        settings: settings(),
        idempotencyKey: "c2",
        deviceHeader: "PDA-2",
      },
    );

    const detail = jobs.getJob(Number(created.job.id))!;
    expect(detail.summary.conflicts).toBeGreaterThan(0);
    const conflictUpload = (detail.uploads as Array<Record<string, unknown>>).find(
      (u) => u.conflict_status === "DEVICE_CONFLICT",
    );
    expect(conflictUpload).toBeTruthy();
  });

  it("marks overlap assignments", () => {
    const created = jobs.createJob({
      jobName: "Overlap",
      warehouseId,
      assignments: [
        { zoneName: "Shared", locationFrom: "A-01", locationTo: "A-50" },
        { zoneName: "Shared", locationFrom: "A-40", locationTo: "A-90" },
      ],
    });
    const asns = created.assignments as Array<Record<string, unknown>>;
    expect(asns.every((a) => a.overlap_group === "OVERLAP")).toBe(true);
  });

  it("blocks canEnterReview when an assignment is missing", () => {
    const created = jobs.createJob({
      jobName: "Partial",
      warehouseId,
      assignments: [
        { zoneName: "A", locationFrom: "A-01", locationTo: "A-99" },
        { zoneName: "B", locationFrom: "B-01", locationTo: "B-99" },
      ],
    });
    jobs.publishJob(Number(created.job.id));
    const a = (created.assignments as Array<Record<string, unknown>>)[0]!;
    uploads.upload(
      {
        sessionCode: "ONLY-A",
        sessionId: "only-a",
        deviceId: "PDA-1",
        jobId: String(created.job.job_uuid),
        assignmentId: String(a.assignment_uuid),
        assignmentRevision: 1,
        items: [{ barcode: "8053630050015", quantity: 1 }],
        transactions: [{ barcode: "8053630050015", quantityDelta: 1 }],
      },
      {
        settings: settings(),
        idempotencyKey: "only-a",
        deviceHeader: "PDA-1",
      },
    );
    const review = jobs.canEnterReview(Number(created.job.id));
    expect(review.ok).toBe(false);
    expect(review.reasons.some((r) => r.startsWith("ASSIGNMENT_PENDING"))).toBe(
      true,
    );
  });

  it("v0.1.0 upload without job still works", () => {
    const result = uploads.upload(
      {
        sessionCode: "LEGACY",
        items: [{ barcode: "8053630050015", quantity: 3 }],
      },
      {
        settings: settings(),
        idempotencyKey: "legacy-1",
        deviceHeader: "PDA-LEGACY",
      },
    );
    expect(result.ok).toBe(true);
    expect(result.stocktakeOrderId).toBeTruthy();
    expect(
      result.warnings.some((w) => w.code === "LEGACY_TRANSACTIONS"),
    ).toBe(true);
    const linked = db
      .prepare(
        `SELECT job_id FROM mobile_count_uploads WHERE upload_uuid = ?`,
      )
      .get(result.uploadId) as { job_id: number | null };
    expect(linked.job_id).toBeNull();
  });
});
