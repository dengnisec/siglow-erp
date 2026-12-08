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
  MobileApiError,
  createMobileConflictService,
  MobileCountJobService,
  MobileCountUploadService,
  MobileSettingsService,
} from "../src/services/mobile/index.js";
import { StocktakeQuickService } from "../src/services/stocktake/index.js";

describe("MobileConflictService", () => {
  let db: SqliteDatabase;
  let jobs: MobileCountJobService;
  let uploads: MobileCountUploadService;
  let conflicts: ReturnType<typeof createMobileConflictService>;
  let settingsSvc: MobileSettingsService;
  let quick: StocktakeQuickService;
  let warehouseId: number;
  let p1Id: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    jobs = new MobileCountJobService(db);
    uploads = new MobileCountUploadService(db);
    conflicts = createMobileConflictService(db, jobs);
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
    p1Id = p1.id;
    productLocations.create({
      product_id: p1.id,
      location_id: loc.id,
      quantity: 10,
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

  function createDeviceConflictJob() {
    const created = jobs.createJob({
      jobName: "Conflict job",
      warehouseId,
      allowMultiDevice: false,
      assignments: [
        { zoneName: "A", locationFrom: "A-01", locationTo: "A-99" },
      ],
    });
    const jobId = Number(created.job.id);
    jobs.publishJob(jobId);
    const asn = (created.assignments as Array<Record<string, unknown>>)[0]!;
    const jobUuid = String(created.job.job_uuid);
    const assignmentUuid = String(asn.assignment_uuid);

    uploads.upload(
      {
        sessionCode: "C1",
        sessionId: "s1",
        deviceId: "PDA-1",
        jobId: jobUuid,
        assignmentId: assignmentUuid,
        assignmentRevision: 1,
        items: [{ barcode: "8053630050015", quantity: 3 }],
        transactions: [{ barcode: "8053630050015", quantityDelta: 3 }],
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
        jobId: jobUuid,
        assignmentId: assignmentUuid,
        assignmentRevision: 1,
        items: [{ barcode: "8053630050015", quantity: 5 }],
        transactions: [{ barcode: "8053630050015", quantityDelta: 5 }],
      },
      {
        settings: settings(),
        idempotencyKey: "c2",
        deviceHeader: "PDA-2",
      },
    );

    const open = conflicts.detect(jobId);
    expect(open.length).toBeGreaterThan(0);
    const conflict = open[0]!;
    const uploadIds = JSON.parse(conflict.upload_ids_json) as number[];
    expect(uploadIds.length).toBe(2);
    return { jobId, conflict, uploadIds };
  }

  function snapshotUploads() {
    return db
      .prepare(
        `SELECT id, upload_uuid, payload_hash, total_quantity, received_item_count,
                status, mobile_revision
         FROM mobile_count_uploads ORDER BY id`,
      )
      .all();
  }

  function countedQty(jobId: number): number {
    const detail = jobs.getJob(jobId)!;
    const orderId = Number(detail.job.stocktake_order_id);
    const summary = quick.listSummaryPage({
      orderId,
      page: 1,
      filter: "all",
    });
    return summary.rows.find((r) => r.productId === p1Id)?.countedQuantity ?? 0;
  }

  it("accept_a keeps first upload quantity", () => {
    const { jobId, conflict, uploadIds } = createDeviceConflictJob();
    expect(jobs.canEnterReview(jobId).ok).toBe(false);

    const resolved = conflicts.resolve({
      conflictId: conflict.id,
      resolutionType: "accept_a",
      operator: "admin",
      note: "keep A",
    });
    expect(resolved.status).toBe("RESOLVED");
    expect(resolved.resolution_type).toBe("accept_a");
    expect(countedQty(jobId)).toBe(3);

    const audit = db
      .prepare(
        `SELECT * FROM mobile_count_conflict_audit WHERE conflict_id = ?`,
      )
      .all(conflict.id) as Array<Record<string, unknown>>;
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.parse(String(audit[0]!.selected_upload_ids_json))).toEqual([
      uploadIds[0],
    ]);
  });

  it("sum with warning path adds both quantities", () => {
    const { jobId, conflict } = createDeviceConflictJob();

    expect(() =>
      conflicts.resolve({
        conflictId: conflict.id,
        resolutionType: "sum",
        operator: "admin",
      }),
    ).toThrow(MobileApiError);

    const resolved = conflicts.resolve({
      conflictId: conflict.id,
      resolutionType: "sum",
      confirmSumWarning: true,
      operator: "admin",
      note: "different physical stock",
    });
    expect(resolved.status).toBe("RESOLVED");
    expect(resolved.resolution_type).toBe("sum");
    expect(countedQty(jobId)).toBe(8);
  });

  it("exclude upload drops the excluded quantity", () => {
    const { jobId, conflict, uploadIds } = createDeviceConflictJob();
    const excluded = uploadIds[1]!;

    conflicts.resolve({
      conflictId: conflict.id,
      resolutionType: "exclude",
      excludedUploadIds: [excluded],
      operator: "admin",
    });
    expect(countedQty(jobId)).toBe(3);
  });

  it("original uploads remain immutable after resolve", () => {
    const { conflict } = createDeviceConflictJob();
    const before = snapshotUploads();

    conflicts.resolve({
      conflictId: conflict.id,
      resolutionType: "accept_b",
      operator: "admin",
    });

    const after = snapshotUploads();
    expect(after).toEqual(before);
    expect(after).toHaveLength(2);
  });

  it("unresolved conflicts block review", () => {
    const { jobId } = createDeviceConflictJob();
    const review = jobs.canEnterReview(jobId);
    expect(review.ok).toBe(false);
    expect(review.reasons).toContain("OPEN_CONFLICTS");
  });

  it("resolved allows review when assignments complete", () => {
    const { jobId, conflict } = createDeviceConflictJob();
    conflicts.resolve({
      conflictId: conflict.id,
      resolutionType: "accept_a",
      operator: "admin",
    });
    const review = jobs.canEnterReview(jobId);
    expect(review.ok).toBe(true);
    expect(review.reasons).toEqual([]);

    const detail = jobs.getJob(jobId)!;
    expect(detail.job.status).toBe("READY_FOR_REVIEW");
  });
});
