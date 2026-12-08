import { beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  openMemoryDatabase,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import { MobileLocationSyncService } from "../src/services/mobile/MobileLocationSyncService.js";
import { MobileSettingsService } from "../src/services/mobile/MobileSettingsService.js";

describe("MobileLocationSyncService", () => {
  let db: SqliteDatabase;
  let sync: MobileLocationSyncService;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let whId: number;

  beforeEach(() => {
    db = openMemoryDatabase();
    sync = new MobileLocationSyncService(db);
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    const wh = warehouses.create({ code: "WH1", name: "Main" });
    whId = wh.id;
    locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 1,
    });
    locations.create({
      warehouse_id: wh.id,
      aisle: "A",
      zone: 1,
      level: 1,
      position: 2,
    });
    new MobileSettingsService(db).save({
      ...new MobileSettingsService(db).load(),
      defaultWarehouseId: wh.id,
      enabled: true,
    });
  });

  it("returns location manifest for default warehouse", () => {
    const m = sync.getManifest();
    expect(m.ok).toBe(true);
    expect(m.warehouseId).toBe(whId);
    expect(m.warehouseCode).toBe("WH1");
    expect(m.locationCount).toBe(2);
    expect(m.locationVersion).toMatch(/^[a-f0-9]{16}$/);
  });

  it("pages locations with cursor", () => {
    const page1 = sync.listLocations({ limit: 1 });
    expect(page1.locations).toHaveLength(1);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();
    expect(page1.locations[0]?.locationCode).toBeTruthy();
    expect(page1.locations[0]?.aisle).toBe("A");

    const page2 = sync.listLocations({
      limit: 10,
      cursor: page1.nextCursor,
    });
    expect(page2.locations).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect(page2.locations[0]?.locationCode).not.toBe(
      page1.locations[0]?.locationCode,
    );
  });

  it("uses the only warehouse when defaultWarehouseId is unset", () => {
    new MobileSettingsService(db).save({
      ...new MobileSettingsService(db).load(),
      defaultWarehouseId: null,
    });
    const m = sync.getManifest();
    expect(m.ok).toBe(true);
    expect(m.warehouseId).toBe(whId);
    expect(m.locationCount).toBe(2);
  });

  it("rejects missing warehouse when more than one exists", () => {
    warehouses.create({ code: "WH2", name: "Second" });
    new MobileSettingsService(db).save({
      ...new MobileSettingsService(db).load(),
      defaultWarehouseId: null,
    });
    expect(() => sync.getManifest()).toThrow(/warehouseId|仓库/);
  });
});
