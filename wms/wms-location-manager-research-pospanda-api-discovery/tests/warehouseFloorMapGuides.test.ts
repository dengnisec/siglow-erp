import { describe, expect, it } from "vitest";
import { NotFoundError, openMemoryDatabase, ValidationError, WarehouseRepository, type SqliteDatabase } from "../src/db/index.js";
import {
  WarehouseMapGuideService,
  WarehouseMapVersionService,
} from "../src/services/warehouseFloorMap/index.js";

describe("WarehouseMapGuideService", () => {
  function setup() {
    const db: SqliteDatabase = openMemoryDatabase();
    const warehouses = new WarehouseRepository(db);
    const versions = new WarehouseMapVersionService(db, "/tmp/wms-guides-test");
    const guides = new WarehouseMapGuideService(db);
    return { db, warehouses, versions, guides };
  }

  it("returns an empty list for a layout with no guides", () => {
    const { warehouses, versions, guides } = setup();
    const wh = warehouses.create({ code: "G1", name: "Empty" });
    const draft = versions.getOrCreateDraft(wh.id);
    expect(guides.list(draft.id)).toEqual([]);
  });

  it("throws NotFoundError for an unknown layout id", () => {
    const { guides } = setup();
    expect(() => guides.list(99999)).toThrow(NotFoundError);
  });

  it("addGuide creates a single guide and returns it", () => {
    const { warehouses, versions, guides } = setup();
    const wh = warehouses.create({ code: "G2", name: "Add" });
    const draft = versions.getOrCreateDraft(wh.id);

    const guide = guides.addGuide(draft.id, { orientation: "vertical", position: 120, label: "Aisle A" });
    expect(guide.id).toBeGreaterThan(0);
    expect(guide.orientation).toBe("vertical");
    expect(guide.position).toBe(120);
    expect(guide.label).toBe("Aisle A");
    expect(guide.isLocked).toBe(false);

    const list = guides.list(draft.id);
    expect(list).toHaveLength(1);
  });

  it("addGuide rejects an invalid orientation or non-finite position", () => {
    const { warehouses, versions, guides } = setup();
    const wh = warehouses.create({ code: "G3", name: "Invalid" });
    const draft = versions.getOrCreateDraft(wh.id);

    expect(() =>
      guides.addGuide(draft.id, { orientation: "diagonal" as never, position: 10 }),
    ).toThrow(ValidationError);
    expect(() => guides.addGuide(draft.id, { orientation: "horizontal", position: NaN })).toThrow(
      ValidationError,
    );
  });

  it("deleteGuide removes a guide and is a safe no-op for an unknown id", () => {
    const { warehouses, versions, guides } = setup();
    const wh = warehouses.create({ code: "G4", name: "Delete" });
    const draft = versions.getOrCreateDraft(wh.id);
    const guide = guides.addGuide(draft.id, { orientation: "horizontal", position: 50 });

    expect(guides.deleteGuide(guide.id)).toEqual({ deleted: true });
    expect(guides.list(draft.id)).toHaveLength(0);
    expect(guides.deleteGuide(99999)).toEqual({ deleted: false });
  });

  it("save replaces the full guide set for a layout in one call", () => {
    const { warehouses, versions, guides } = setup();
    const wh = warehouses.create({ code: "G5", name: "Save" });
    const draft = versions.getOrCreateDraft(wh.id);
    guides.addGuide(draft.id, { orientation: "horizontal", position: 10 });

    const saved = guides.save(draft.id, [
      { orientation: "vertical", position: 30, label: "V1" },
      { orientation: "vertical", position: 60, label: "V2", isLocked: true },
    ]);
    expect(saved).toHaveLength(2);
    expect(saved.every((g) => g.orientation === "vertical")).toBe(true);
    expect(saved.find((g) => g.label === "V2")?.isLocked).toBe(true);
  });

  it("save with an empty array clears all guides for a layout", () => {
    const { warehouses, versions, guides } = setup();
    const wh = warehouses.create({ code: "G6", name: "Clear" });
    const draft = versions.getOrCreateDraft(wh.id);
    guides.addGuide(draft.id, { orientation: "horizontal", position: 10 });

    const saved = guides.save(draft.id, []);
    expect(saved).toEqual([]);
  });

  it("guides for one layout are isolated from guides on another layout", () => {
    const { warehouses, versions, guides } = setup();
    const whA = warehouses.create({ code: "G7A", name: "A" });
    const whB = warehouses.create({ code: "G7B", name: "B" });
    const draftA = versions.getOrCreateDraft(whA.id);
    const draftB = versions.getOrCreateDraft(whB.id);

    guides.addGuide(draftA.id, { orientation: "horizontal", position: 1 });
    guides.addGuide(draftB.id, { orientation: "vertical", position: 2 });

    expect(guides.list(draftA.id)).toHaveLength(1);
    expect(guides.list(draftB.id)).toHaveLength(1);
    expect(guides.list(draftA.id)[0]?.orientation).toBe("horizontal");
  });

  it("removes guides when the underlying layout is deleted (cascade)", () => {
    const { db, warehouses, versions, guides } = setup();
    const wh = warehouses.create({ code: "G8", name: "Cascade" });
    const draft = versions.getOrCreateDraft(wh.id);
    guides.addGuide(draft.id, { orientation: "horizontal", position: 5 });

    versions.deleteDraft(draft.id);
    const remaining = db
      .prepare(`SELECT COUNT(*) AS cnt FROM warehouse_map_guides WHERE layout_id = ?`)
      .get(draft.id) as { cnt: number };
    expect(remaining.cnt).toBe(0);
  });
});
