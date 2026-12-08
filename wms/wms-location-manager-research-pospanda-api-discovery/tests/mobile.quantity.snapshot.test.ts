import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  ProductLocationRepository,
  ProductRepository,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { MobileCountJobService } from "../src/services/mobile/index.js";
import {
  computeDifferenceSummary,
  aggregateActualFromEntries,
} from "../src/services/mobile/MobileDifferenceService.js";
import { addQuantity, toCanonical } from "../src/services/mobile/quantityMath.js";

describe("quantityMath", () => {
  it("0.1 + 0.2 = 0.3 without float noise", () => {
    const sum = addQuantity({ minor: 1, scale: 1 }, { minor: 2, scale: 1 });
    expect(toCanonical(sum)).toBe("0.3");
  });
});

describe("difference decimal kinds", () => {
  it("MATCHED SHORTAGE OVERAGE UNKNOWN", () => {
    const summary = computeDifferenceSummary({
      comparisonMode: "EXPECTED_COMPARISON",
      expected: [
        { barcode: "A", expectedQuantity: 0, expectedQuantityMinor: 15, decimalScale: 1 },
        { barcode: "B", expectedQuantity: 0, expectedQuantityMinor: 20, decimalScale: 1 },
        { barcode: "C", expectedQuantity: 0, expectedQuantityMinor: 10, decimalScale: 1 },
      ],
      actual: [
        { barcode: "A", actualQuantity: 0, actualQuantityMinor: 15, decimalScale: 1 },
        { barcode: "B", actualQuantity: 0, actualQuantityMinor: 15, decimalScale: 1 },
        { barcode: "C", actualQuantity: 0, actualQuantityMinor: 12, decimalScale: 1 },
        {
          barcode: "U",
          actualQuantity: 0,
          actualQuantityMinor: 5,
          decimalScale: 1,
          isUnknown: true,
        },
      ],
    });
    expect(summary.matchedCount).toBe(1);
    expect(summary.shortageCount).toBe(1);
    expect(summary.overageCount).toBe(1);
    expect(summary.unknownCount).toBe(1);
    expect(summary.lines.find((l) => l.barcode === "B")?.differenceCanonical).toBe(
      "-0.5",
    );
  });

  it("aggregates minor+scale entries", () => {
    const actual = aggregateActualFromEntries([
      { barcode: "X", quantityMinor: 1, decimalScale: 1 },
      { barcode: "X", quantityMinor: 2, decimalScale: 1 },
    ]);
    expect(actual[0]?.actualQuantityMinor).toBe(3);
    expect(
      toCanonical({ minor: actual[0]!.actualQuantityMinor!, scale: 1 }),
    ).toBe("0.3");
  });
});

describe("expected snapshot immutability", () => {
  let db: SqliteDatabase;
  let jobs: MobileCountJobService;
  let warehouseId: number;
  let locationCode: string;

  beforeEach(() => {
    db = openMemoryDatabase();
    jobs = new MobileCountJobService(db);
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
    locationCode = loc.location_code;
    const p1 = products.create({
      reference: "905001",
      name: "Lamp",
      barcode: "8053630050015",
    });
    productLocations.create({
      product_id: p1.id,
      location_id: loc.id,
      quantity: 10,
    });
  });

  it("publish creates snapshot; inventory change does not alter download", () => {
    const created = jobs.createJob({
      jobName: "QC-SNAP",
      warehouseId,
      createdBy: "test",
      assignments: [
        {
          zoneName: "Z1",
          locationFrom: locationCode,
          locationTo: locationCode,
        },
      ],
    });
    jobs.publishJob(Number(created.job.id));
    const asg = created.assignments[0] as {
      assignment_uuid: string;
    };
    const first = jobs.getExpectedLinesForAssignment({
      jobUuid: String(created.job.job_uuid),
      assignmentUuid: asg.assignment_uuid,
    });
    expect(first.expectedLines.length).toBeGreaterThan(0);
    expect(first.expectedLinesRevision).toBe(1);
    const checksum1 = first.expectedLinesChecksum;
    const qty1 = first.expectedLines[0]!.expectedQuantityMinor as number;

    db.prepare(`UPDATE product_locations SET quantity = 99`).run();

    const second = jobs.getExpectedLinesForAssignment({
      jobUuid: String(created.job.job_uuid),
      assignmentUuid: asg.assignment_uuid,
    });
    expect(second.expectedLinesChecksum).toBe(checksum1);
    expect(second.expectedLinesRevision).toBe(1);
    expect(second.expectedLines[0]!.expectedQuantityMinor).toBe(qty1);
  });
});
