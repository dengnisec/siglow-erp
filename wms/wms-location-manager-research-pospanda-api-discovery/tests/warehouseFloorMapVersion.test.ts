import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LocationRepository,
  NotFoundError,
  openMemoryDatabase,
  ValidationError,
  WarehouseRepository,
  type SqliteDatabase,
} from "../src/db/index.js";
import {
  FloorMapBlockType,
  WarehouseFloorMapService,
  WarehouseMapVersionService,
} from "../src/services/warehouseFloorMap/index.js";

describe("WarehouseMapVersionService", () => {
  let db: SqliteDatabase;
  let warehouses: WarehouseRepository;
  let locations: LocationRepository;
  let floorMap: WarehouseFloorMapService;
  let versions: WarehouseMapVersionService;
  let tmpDir: string;

  beforeEach(() => {
    db = openMemoryDatabase();
    warehouses = new WarehouseRepository(db);
    locations = new LocationRepository(db);
    floorMap = new WarehouseFloorMapService(db);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wms-version-test-"));
    versions = new WarehouseMapVersionService(db, tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("getPublishedLayout returns null when no layout exists yet", () => {
    const wh = warehouses.create({ code: "VS1", name: "None" });
    expect(versions.getPublishedLayout(wh.id)).toBeNull();
  });

  it("getOrCreateDraft creates an empty draft when there is no published layout", () => {
    const wh = warehouses.create({ code: "VS2", name: "EmptyDraft" });
    const draft = versions.getOrCreateDraft(wh.id);
    expect(draft.publishStatus).toBe("DRAFT");
    expect(draft.blocks).toHaveLength(0);
    expect(versions.getPublishedLayout(wh.id)).toBeNull();
  });

  it("getOrCreateDraft clones blocks/bindings from the published layout on first call", () => {
    const wh = warehouses.create({ code: "VS3", name: "Clone" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const published = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    const draft = versions.getOrCreateDraft(wh.id);
    expect(draft.id).not.toBe(published.id);
    expect(draft.publishStatus).toBe("DRAFT");
    expect(draft.blocks).toHaveLength(published.blocks.length);
    expect(draft.bindings).toHaveLength(published.bindings.length);

    // Published layout itself must be untouched.
    const stillPublished = versions.getPublishedLayout(wh.id);
    expect(stillPublished?.id).toBe(published.id);
    expect(stillPublished?.blocks).toHaveLength(published.blocks.length);
  });

  it("getOrCreateDraft returns the same draft on subsequent calls (no duplicate drafts)", () => {
    const wh = warehouses.create({ code: "VS4", name: "Idempotent" });
    const first = versions.getOrCreateDraft(wh.id);
    const second = versions.getOrCreateDraft(wh.id);
    expect(second.id).toBe(first.id);
  });

  it("saveDraft rejects writes to a non-draft layout", () => {
    const wh = warehouses.create({ code: "VS5", name: "NotDraft" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const published = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    expect(() =>
      versions.saveDraft(published.id, {
        name: "x",
        canvasWidth: 100,
        canvasHeight: 100,
        orientation: "horizontal",
        blocks: [],
        bindings: [],
      }),
    ).toThrow(ValidationError);
  });

  it("saveDraft persists blocks, bindings and background/calibration settings", () => {
    const wh = warehouses.create({ code: "VS6", name: "SaveDraft" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const draft = versions.getOrCreateDraft(wh.id);

    const saved = versions.saveDraft(draft.id, {
      name: "My Draft",
      canvasWidth: 500,
      canvasHeight: 400,
      orientation: "horizontal",
      backgroundOpacity: 0.6,
      calibration: { pointA: { x: 0, y: 0 }, pointB: { x: 100, y: 0 }, realDistanceMeters: 5 },
      unitsPerMeter: 20,
      blocks: [
        {
          blockType: FloorMapBlockType.RACK,
          entityType: "rack",
          entityKey: "A:1",
          blockCode: "A-01",
          label: "Rack A1",
          x: 0,
          y: 0,
          width: 60,
          height: 80,
          rotation: 0,
          zIndex: 0,
          isLocked: false,
          metadata: { aisle: "A", zone: 1 },
        },
      ],
      bindings: [{ blockEntityKey: "A:1", locationId: loc.id, localRow: 1, localColumn: 1 }],
    });

    expect(saved.name).toBe("My Draft");
    expect(saved.canvasWidth).toBe(500);
    expect(saved.backgroundOpacity).toBe(0.6);
    expect(saved.unitsPerMeter).toBe(20);
    expect(saved.calibration?.realDistanceMeters).toBe(5);
    expect(saved.blocks).toHaveLength(1);
    expect(saved.bindings).toHaveLength(1);
    expect(saved.bindings[0]?.locationId).toBe(loc.id);
  });

  it("saveDraft rejects rack overlap", () => {
    const wh = warehouses.create({ code: "VS7", name: "OverlapDraft" });
    const draft = versions.getOrCreateDraft(wh.id);

    expect(() =>
      versions.saveDraft(draft.id, {
        name: "Overlap",
        canvasWidth: 500,
        canvasHeight: 400,
        orientation: "horizontal",
        blocks: [
          {
            blockType: FloorMapBlockType.RACK,
            entityType: "rack",
            entityKey: "A:1",
            blockCode: "A-01",
            label: null,
            x: 0,
            y: 0,
            width: 60,
            height: 80,
            rotation: 0,
            zIndex: 0,
            isLocked: false,
            metadata: null,
          },
          {
            blockType: FloorMapBlockType.RACK,
            entityType: "rack",
            entityKey: "A:2",
            blockCode: "A-02",
            label: null,
            x: 10,
            y: 10,
            width: 60,
            height: 80,
            rotation: 0,
            zIndex: 0,
            isLocked: false,
            metadata: null,
          },
        ],
        bindings: [],
      }),
    ).toThrow(ValidationError);
  });

  it("publishDraft blocks on ERROR-severity validation issues", () => {
    const wh = warehouses.create({ code: "VS8", name: "BlockPublish" });
    const draft = versions.getOrCreateDraft(wh.id);
    const loc1 = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });

    versions.saveDraft(draft.id, {
      name: "Draft",
      canvasWidth: 500,
      canvasHeight: 400,
      orientation: "horizontal",
      blocks: [
        {
          blockType: FloorMapBlockType.RACK,
          entityType: "rack",
          entityKey: "A:1",
          blockCode: "A-01",
          label: null,
          x: 0,
          y: 0,
          width: 60,
          height: 80,
          rotation: 0,
          zIndex: 0,
          isLocked: false,
          metadata: null,
        },
      ],
      bindings: [{ blockEntityKey: "A:1", locationId: loc1.id, localRow: 1, localColumn: 1 }],
    });

    // Directly write a second rack overlapping the first one — an ERROR-level
    // validation issue that must block publish.
    const ts = new Date().toISOString();
    db.prepare(
      `INSERT INTO warehouse_map_blocks (
         layout_id, block_type, entity_type, entity_key, block_code, label,
         x, y, width, height, rotation, z_index, metadata_json, is_locked,
         created_at, updated_at
       ) VALUES (?, 'rack', 'rack', 'A:99', 'A-99', NULL, 0, 0, 60, 80, 0, 0, NULL, 0, ?, ?)`,
    ).run(draft.id, ts, ts);

    const result = versions.publishDraft(wh.id);
    expect(result.published).toBe(false);
    expect(result.issues.some((i) => i.severity === "ERROR")).toBe(true);
    expect(versions.getPublishedLayout(wh.id)).toBeNull();
  });

  it("publishDraft promotes the draft and archives the previous published layout", () => {
    const wh = warehouses.create({ code: "VS9", name: "Publish" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const firstPublished = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    const draft = versions.getOrCreateDraft(wh.id);
    const draftFull = versions.saveDraft(draft.id, {
      name: "Renamed",
      canvasWidth: draft.canvasWidth,
      canvasHeight: draft.canvasHeight,
      orientation: draft.orientation,
      blocks: draft.blocks.map((b) => ({
        blockType: b.blockType,
        entityType: b.entityType,
        entityKey: b.entityKey ?? `k-${b.id}`,
        blockCode: b.blockCode,
        label: b.label,
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        rotation: b.rotation,
        zIndex: b.zIndex,
        isLocked: b.isLocked,
        metadata: b.metadata,
      })),
      bindings: draft.bindings.map((binding) => {
        const block = draft.blocks.find((b) => b.id === binding.blockId)!;
        return {
          blockEntityKey: block.entityKey ?? `k-${block.id}`,
          locationId: binding.locationId,
          localRow: binding.localRow,
          localColumn: binding.localColumn,
        };
      }),
    });
    expect(draftFull.name).toBe("Renamed");

    const result = versions.publishDraft(wh.id);
    expect(result.published).toBe(true);
    expect(result.layout?.name).toBe("Renamed");
    expect(result.layout?.publishStatus).toBe("PUBLISHED");

    const nowPublished = versions.getPublishedLayout(wh.id);
    expect(nowPublished?.id).toBe(draft.id);

    const archivedRow = db
      .prepare(`SELECT publish_status, is_active FROM warehouse_map_layouts WHERE id = ?`)
      .get(firstPublished.id) as { publish_status: string; is_active: number };
    expect(archivedRow.publish_status).toBe("ARCHIVED");
    expect(archivedRow.is_active).toBe(0);

    // Original browse overview must reflect the newly published layout, not the draft.
    expect(floorMap.getOverviewData(wh.id).layout?.id).toBe(draft.id);
  });

  it("publishDraft with no prior published layout still succeeds", () => {
    const wh = warehouses.create({ code: "VS10", name: "FirstPublish" });
    versions.getOrCreateDraft(wh.id);
    const result = versions.publishDraft(wh.id);
    expect(result.published).toBe(true);
    expect(result.layout?.publishStatus).toBe("PUBLISHED");
  });

  it("publishDraft throws when there is no draft to publish", () => {
    const wh = warehouses.create({ code: "VS11", name: "NoDraft" });
    expect(() => versions.publishDraft(wh.id)).toThrow(ValidationError);
  });

  it("listVersions returns archived snapshots newest-first after a publish", () => {
    const wh = warehouses.create({ code: "VS12", name: "History" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    versions.getOrCreateDraft(wh.id);
    versions.publishDraft(wh.id);

    const list = versions.listVersions(wh.id);
    expect(list.length).toBeGreaterThanOrEqual(1);
    expect(list[0]?.status).toBe("ARCHIVED");
  });

  it("restoreVersion creates a new draft from a snapshot without altering the archived version", () => {
    const wh = warehouses.create({ code: "VS13", name: "Restore" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const originalPublished = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    versions.getOrCreateDraft(wh.id);
    versions.publishDraft(wh.id); // archives originalPublished into a version row

    const versionList = versions.listVersions(wh.id);
    const archivedVersion = versionList.find((v) => v.layoutId === originalPublished.id);
    expect(archivedVersion).toBeDefined();

    const restoredDraft = versions.restoreVersion(archivedVersion!.id);
    expect(restoredDraft.publishStatus).toBe("DRAFT");
    expect(restoredDraft.blocks).toHaveLength(originalPublished.blocks.length);

    // Restoring must not mutate the version row itself.
    const versionListAfter = versions.listVersions(wh.id);
    expect(versionListAfter).toHaveLength(versionList.length);
  });

  it("restoreVersion replaces any existing draft rather than creating a second one", () => {
    const wh = warehouses.create({ code: "VS14", name: "ReplaceDraft" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));
    versions.getOrCreateDraft(wh.id);
    versions.publishDraft(wh.id);

    const versionList = versions.listVersions(wh.id);
    const anotherDraft = versions.getOrCreateDraft(wh.id);
    expect(anotherDraft.publishStatus).toBe("DRAFT");

    versions.restoreVersion(versionList[0]!.id);

    const draftRows = db
      .prepare(`SELECT COUNT(*) AS cnt FROM warehouse_map_layouts WHERE warehouse_id = ? AND publish_status = 'DRAFT'`)
      .get(wh.id) as { cnt: number };
    expect(draftRows.cnt).toBe(1);
  });

  it("restoreVersion throws NotFoundError for an unknown version id", () => {
    expect(() => versions.restoreVersion(99999)).toThrow(NotFoundError);
  });

  it("deleteDraft removes a draft layout and its blocks/bindings", () => {
    const wh = warehouses.create({ code: "VS15", name: "DeleteDraft" });
    const draft = versions.getOrCreateDraft(wh.id);
    const result = versions.deleteDraft(draft.id);
    expect(result.deleted).toBe(true);
    expect(
      db.prepare(`SELECT COUNT(*) AS cnt FROM warehouse_map_layouts WHERE id = ?`).get(draft.id),
    ).toEqual({ cnt: 0 });
  });

  it("deleteDraft refuses to delete a published layout", () => {
    const wh = warehouses.create({ code: "VS16", name: "NoDeletePublished" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const published = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));
    expect(() => versions.deleteDraft(published.id)).toThrow(ValidationError);
  });

  it("deleteDraft is a safe no-op for an unknown id", () => {
    expect(versions.deleteDraft(99999)).toEqual({ deleted: false });
  });

  it("draft edits never affect the published overview until publish", () => {
    const wh = warehouses.create({ code: "VS17", name: "Isolation" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const published = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));
    const publishedOverviewBefore = floorMap.getOverviewData(wh.id);

    const draft = versions.getOrCreateDraft(wh.id);
    versions.saveDraft(draft.id, {
      name: "Changed name only in draft",
      canvasWidth: draft.canvasWidth,
      canvasHeight: draft.canvasHeight,
      orientation: draft.orientation,
      blocks: [],
      bindings: [],
    });

    const publishedOverviewAfter = floorMap.getOverviewData(wh.id);
    expect(publishedOverviewAfter.layout?.id).toBe(published.id);
    expect(publishedOverviewAfter.layout?.name).toBe(publishedOverviewBefore.layout?.name);

    const draftOverview = floorMap.getDraftOverview(wh.id);
    expect(draftOverview.layout?.name).toBe("Changed name only in draft");
    expect(draftOverview.racks).toHaveLength(0);
  });

  it("publishDraft stores a diff summary on the newly archived version row", () => {
    const wh = warehouses.create({ code: "VS18", name: "DiffOnPublish" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const firstPublished = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    const draft = versions.getOrCreateDraft(wh.id);
    versions.saveDraft(draft.id, {
      name: "Renamed for diff",
      canvasWidth: draft.canvasWidth,
      canvasHeight: draft.canvasHeight,
      orientation: draft.orientation,
      blocks: [],
      bindings: [],
    });

    const result = versions.publishDraft(wh.id);
    expect(result.published).toBe(true);
    expect(result.diffSummary?.blocksRemoved).toBeGreaterThan(0);
    expect(result.highRisk?.deletedBlockRatioExceeded).toBe(true);

    const versionList = versions.listVersions(wh.id);
    const archived = versionList.find((v) => v.layoutId === firstPublished.id);
    expect(archived?.diffSummary?.blocksRemoved).toBeGreaterThan(0);
  });

  it("previewPublish returns the same diff summary and high-risk flags publishDraft would produce, without writing anything", () => {
    const wh = warehouses.create({ code: "VS18B", name: "PreviewDiff" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    const draft = versions.getOrCreateDraft(wh.id);
    versions.saveDraft(draft.id, {
      name: "Renamed for preview",
      canvasWidth: draft.canvasWidth,
      canvasHeight: draft.canvasHeight,
      orientation: draft.orientation,
      blocks: [],
      bindings: [],
    });

    const versionsBefore = versions.listVersions(wh.id);
    const preview = versions.previewPublish(wh.id);
    expect(preview.diffSummary.blocksRemoved).toBeGreaterThan(0);
    expect(preview.highRisk.deletedBlockRatioExceeded).toBe(true);
    // Read-only: no new archived version and the draft is still a draft.
    expect(versions.listVersions(wh.id)).toEqual(versionsBefore);
    expect(floorMap.getDraftOverview(wh.id).layout?.name).toBe("Renamed for preview");

    const result = versions.publishDraft(wh.id);
    expect(result.diffSummary).toEqual(preview.diffSummary);
    expect(result.highRisk).toEqual(preview.highRisk);
  });

  it("publishDraft returns an empty diff summary and no high-risk flags for the first-ever publish", () => {
    const wh = warehouses.create({ code: "VS19", name: "FirstPublishDiff" });
    versions.getOrCreateDraft(wh.id);
    const result = versions.publishDraft(wh.id);
    expect(result.published).toBe(true);
    expect(result.diffSummary?.totalChanges).toBe(0);
    expect(result.highRisk?.deletedBoundRacks).toBe(false);
    expect(result.highRisk?.deletedBlockRatioExceeded).toBe(false);
  });

  it("publishDraft flags deletedBoundRacks when a bound rack is removed from the draft", () => {
    const wh = warehouses.create({ code: "VS20", name: "DeletedBoundRack" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const draft = versions.getOrCreateDraft(wh.id);
    versions.saveDraft(draft.id, {
      name: "WithRack",
      canvasWidth: 500,
      canvasHeight: 400,
      orientation: "horizontal",
      blocks: [
        {
          blockType: FloorMapBlockType.RACK,
          entityType: "rack",
          entityKey: "A:1",
          blockCode: "A-01",
          label: null,
          x: 0,
          y: 0,
          width: 60,
          height: 80,
          rotation: 0,
          zIndex: 0,
          isLocked: false,
          metadata: null,
        },
      ],
      bindings: [{ blockEntityKey: "A:1", locationId: loc.id, localRow: 1, localColumn: 1 }],
    });
    versions.publishDraft(wh.id);

    const secondDraft = versions.getOrCreateDraft(wh.id);
    versions.saveDraft(secondDraft.id, {
      name: "RackRemoved",
      canvasWidth: 500,
      canvasHeight: 400,
      orientation: "horizontal",
      blocks: [],
      bindings: [],
    });
    const result = versions.publishDraft(wh.id);
    expect(result.highRisk?.deletedBoundRacks).toBe(true);
    expect(result.highRisk?.deletedBoundRacksCount).toBe(1);
  });

  it("publishDraft flags backgroundChanged and calibrationChangedMuch high-risk flags", () => {
    const wh = warehouses.create({ code: "VS21", name: "HighRiskFlags" });
    const firstDraft = versions.getOrCreateDraft(wh.id);
    versions.saveDraft(firstDraft.id, {
      name: "Base",
      canvasWidth: 500,
      canvasHeight: 400,
      orientation: "horizontal",
      calibration: { pointA: { x: 0, y: 0 }, pointB: { x: 100, y: 0 }, realDistanceMeters: 5 },
      unitsPerMeter: 20,
      blocks: [],
      bindings: [],
    });
    versions.publishDraft(wh.id);

    const secondDraft = versions.getOrCreateDraft(wh.id);
    versions.saveDraft(secondDraft.id, {
      name: "Base",
      canvasWidth: 500,
      canvasHeight: 400,
      orientation: "horizontal",
      backgroundOpacity: 0.9,
      calibration: { pointA: { x: 0, y: 0 }, pointB: { x: 100, y: 0 }, realDistanceMeters: 10 },
      unitsPerMeter: 40,
      blocks: [],
      bindings: [],
    });
    const result = versions.publishDraft(wh.id);
    expect(result.highRisk?.backgroundChanged).toBe(true);
    expect(result.highRisk?.calibrationChangedMuch).toBe(true);
  });
});
