import { describe, expect, it } from "vitest";
import {
  LocationRepository,
  NotFoundError,
  openMemoryDatabase,
  ValidationError,
  WarehouseRepository,
} from "../src/db/index.js";
import {
  DiffChangeType,
  FloorMapBlockType,
  WarehouseFloorMapService,
  WarehouseMapDiffService,
  WarehouseMapVersionService,
  type FloorMapDraftSavePayload,
} from "../src/services/warehouseFloorMap/index.js";

function baseDraftPayload(
  overrides: Partial<FloorMapDraftSavePayload> = {},
): FloorMapDraftSavePayload {
  return {
    name: "Draft",
    canvasWidth: 1000,
    canvasHeight: 1000,
    orientation: "horizontal",
    blocks: [],
    bindings: [],
    ...overrides,
  };
}

describe("WarehouseMapDiffService", () => {
  function setup() {
    const db = openMemoryDatabase();
    const warehouses = new WarehouseRepository(db);
    const locations = new LocationRepository(db);
    const floorMap = new WarehouseFloorMapService(db);
    const versions = new WarehouseMapVersionService(db, "/tmp/wms-diff-test");
    const diff = new WarehouseMapDiffService(db);
    return { db, warehouses, locations, floorMap, versions, diff };
  }

  it("returns no changes when comparing an unchanged layout to itself", () => {
    const { warehouses, versions, diff } = setup();
    const wh = warehouses.create({ code: "D1", name: "Empty" });
    const draft = versions.getOrCreateDraft(wh.id);
    const result = diff.diffLayouts(draft, draft);
    expect(result.changes).toHaveLength(0);
  });

  it("detects BLOCK_ADDED and BLOCK_REMOVED", () => {
    const { warehouses, versions, diff } = setup();
    const wh = warehouses.create({ code: "D2", name: "AddRemove" });
    const draft = versions.getOrCreateDraft(wh.id);
    const withBlock = versions.saveDraft(
      draft.id,
      baseDraftPayload({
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
            metadata: null,
          },
        ],
      }),
    );

    const result = diff.diffLayouts(draft, withBlock);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.type).toBe(DiffChangeType.BLOCK_ADDED);

    const backToEmpty = versions.saveDraft(withBlock.id, baseDraftPayload());
    const removeResult = diff.diffLayouts(withBlock, backToEmpty);
    expect(removeResult.changes).toHaveLength(1);
    expect(removeResult.changes[0]?.type).toBe(DiffChangeType.BLOCK_REMOVED);
  });

  it("marks BLOCK_REMOVED as HIGH severity when the block still had bound locations", () => {
    const { warehouses, locations, versions, diff } = setup();
    const wh = warehouses.create({ code: "D3", name: "RemoveBound" });
    const loc = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const draft = versions.getOrCreateDraft(wh.id);
    const withBoundBlock = versions.saveDraft(
      draft.id,
      baseDraftPayload({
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
      }),
    );

    const removed = versions.saveDraft(withBoundBlock.id, baseDraftPayload());
    const result = diff.diffLayouts(withBoundBlock, removed);
    const blockChange = result.changes.find((c) => c.type === DiffChangeType.BLOCK_REMOVED);
    expect(blockChange?.severity).toBe("HIGH");
  });

  it("detects BLOCK_MOVED with distance, ignoring sub-epsilon jitter", () => {
    const { warehouses, versions, diff } = setup();
    const wh = warehouses.create({ code: "D4", name: "Move" });
    const draft = versions.getOrCreateDraft(wh.id);
    const block = {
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
    };
    const before = versions.saveDraft(draft.id, baseDraftPayload({ blocks: [block] }));

    const jitter = versions.saveDraft(
      before.id,
      baseDraftPayload({ blocks: [{ ...block, x: 0.1, y: 0.1 }] }),
    );
    expect(diff.diffLayouts(before, jitter).changes).toHaveLength(0);

    const moved = versions.saveDraft(
      before.id,
      baseDraftPayload({ blocks: [{ ...block, x: 30, y: 40 }] }),
    );
    const result = diff.diffLayouts(before, moved);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.type).toBe(DiffChangeType.BLOCK_MOVED);
    expect(result.changes[0]?.distance).toBeCloseTo(50);
  });

  it("flags large moves as MEDIUM severity and small moves as LOW", () => {
    const { warehouses, versions, diff } = setup();
    const wh = warehouses.create({ code: "D5", name: "MoveSeverity" });
    const draft = versions.getOrCreateDraft(wh.id);
    const block = {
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
    };
    const before = versions.saveDraft(draft.id, baseDraftPayload({ blocks: [block] }));

    const smallMove = versions.saveDraft(
      before.id,
      baseDraftPayload({ blocks: [{ ...block, x: 5, y: 0 }] }),
    );
    expect(diff.diffLayouts(before, smallMove).changes[0]?.severity).toBe("LOW");

    const bigMove = versions.saveDraft(
      before.id,
      baseDraftPayload({ blocks: [{ ...block, x: 200, y: 0 }] }),
    );
    expect(diff.diffLayouts(before, bigMove).changes[0]?.severity).toBe("MEDIUM");
  });

  it("detects BLOCK_RESIZED and BLOCK_ROTATED independently", () => {
    const { warehouses, versions, diff } = setup();
    const wh = warehouses.create({ code: "D6", name: "ResizeRotate" });
    const draft = versions.getOrCreateDraft(wh.id);
    const block = {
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
    };
    const before = versions.saveDraft(draft.id, baseDraftPayload({ blocks: [block] }));

    const resized = versions.saveDraft(
      before.id,
      baseDraftPayload({ blocks: [{ ...block, width: 100 }] }),
    );
    const resizeResult = diff.diffLayouts(before, resized);
    expect(resizeResult.changes.map((c) => c.type)).toEqual([DiffChangeType.BLOCK_RESIZED]);

    const rotated = versions.saveDraft(
      before.id,
      baseDraftPayload({ blocks: [{ ...block, rotation: 90 }] }),
    );
    const rotateResult = diff.diffLayouts(before, rotated);
    expect(rotateResult.changes.map((c) => c.type)).toEqual([DiffChangeType.BLOCK_ROTATED]);
  });

  it("detects BLOCK_LOCK_CHANGED, BLOCK_LABEL_CHANGED and BLOCK_DIRECTION_CHANGED", () => {
    const { warehouses, versions, diff } = setup();
    const wh = warehouses.create({ code: "D7", name: "MetaChanges" });
    const draft = versions.getOrCreateDraft(wh.id);
    const block = {
      blockType: FloorMapBlockType.RACK,
      entityType: "rack",
      entityKey: "A:1",
      blockCode: "A-01",
      label: "Original",
      x: 0,
      y: 0,
      width: 60,
      height: 80,
      rotation: 0,
      zIndex: 0,
      isLocked: false,
      metadata: { horizontalDirection: "LTR" },
    };
    const before = versions.saveDraft(draft.id, baseDraftPayload({ blocks: [block] }));

    const locked = versions.saveDraft(
      before.id,
      baseDraftPayload({ blocks: [{ ...block, isLocked: true }] }),
    );
    expect(diff.diffLayouts(before, locked).changes.map((c) => c.type)).toEqual([
      DiffChangeType.BLOCK_LOCK_CHANGED,
    ]);

    const relabeled = versions.saveDraft(
      before.id,
      baseDraftPayload({ blocks: [{ ...block, label: "Renamed" }] }),
    );
    expect(diff.diffLayouts(before, relabeled).changes.map((c) => c.type)).toEqual([
      DiffChangeType.BLOCK_LABEL_CHANGED,
    ]);

    const redirected = versions.saveDraft(
      before.id,
      baseDraftPayload({
        blocks: [{ ...block, metadata: { horizontalDirection: "RTL" } }],
      }),
    );
    expect(diff.diffLayouts(before, redirected).changes.map((c) => c.type)).toEqual([
      DiffChangeType.BLOCK_DIRECTION_CHANGED,
    ]);
  });

  it("detects BINDING_ADDED, BINDING_REMOVED and BINDING_CHANGED", () => {
    const { warehouses, locations, versions, diff } = setup();
    const wh = warehouses.create({ code: "D8", name: "Bindings" });
    const loc1 = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const loc2 = locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 2 });
    const draft = versions.getOrCreateDraft(wh.id);
    const block = {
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
    };
    const before = versions.saveDraft(
      draft.id,
      baseDraftPayload({
        blocks: [block],
        bindings: [{ blockEntityKey: "A:1", locationId: loc1.id, localRow: 1, localColumn: 1 }],
      }),
    );

    const added = versions.saveDraft(
      before.id,
      baseDraftPayload({
        blocks: [block],
        bindings: [
          { blockEntityKey: "A:1", locationId: loc1.id, localRow: 1, localColumn: 1 },
          { blockEntityKey: "A:1", locationId: loc2.id, localRow: 1, localColumn: 2 },
        ],
      }),
    );
    expect(diff.diffLayouts(before, added).changes.map((c) => c.type)).toEqual([
      DiffChangeType.BINDING_ADDED,
    ]);

    const removed = versions.saveDraft(before.id, baseDraftPayload({ blocks: [block] }));
    expect(diff.diffLayouts(before, removed).changes.map((c) => c.type)).toEqual([
      DiffChangeType.BINDING_REMOVED,
    ]);

    const changed = versions.saveDraft(
      before.id,
      baseDraftPayload({
        blocks: [block],
        bindings: [{ blockEntityKey: "A:1", locationId: loc1.id, localRow: 2, localColumn: 3 }],
      }),
    );
    expect(diff.diffLayouts(before, changed).changes.map((c) => c.type)).toEqual([
      DiffChangeType.BINDING_CHANGED,
    ]);
  });

  it("detects BACKGROUND_CHANGED and CALIBRATION_CHANGED", () => {
    const { warehouses, versions, diff } = setup();
    const wh = warehouses.create({ code: "D9", name: "BackgroundCalibration" });
    const draft = versions.getOrCreateDraft(wh.id);
    const before = versions.saveDraft(draft.id, baseDraftPayload());

    const backgroundChanged = versions.saveDraft(
      before.id,
      baseDraftPayload({ backgroundOpacity: 0.9 }),
    );
    expect(diff.diffLayouts(before, backgroundChanged).changes.map((c) => c.type)).toEqual([
      DiffChangeType.BACKGROUND_CHANGED,
    ]);

    const calibrationChanged = versions.saveDraft(
      before.id,
      baseDraftPayload({
        calibration: { pointA: { x: 0, y: 0 }, pointB: { x: 100, y: 0 }, realDistanceMeters: 5 },
        unitsPerMeter: 20,
      }),
    );
    const calibResult = diff.diffLayouts(before, calibrationChanged);
    expect(calibResult.changes.map((c) => c.type)).toEqual([DiffChangeType.CALIBRATION_CHANGED]);
    expect(calibResult.changes[0]?.severity).toBe("HIGH");
  });

  it("diffDraftVsPublished compares live PUBLISHED and DRAFT rows", () => {
    const { warehouses, locations, floorMap, versions, diff } = setup();
    const wh = warehouses.create({ code: "D10", name: "DraftVsPublished" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    const draft = versions.getOrCreateDraft(wh.id);
    versions.saveDraft(draft.id, baseDraftPayload({ name: "Changed" }));

    const result = diff.diffDraftVsPublished(wh.id);
    expect(result.fromMeta?.label).toBe("PUBLISHED");
    expect(result.toMeta?.label).toBe("DRAFT");
    // All racks removed from draft (empty blocks payload) relative to published generated layout.
    expect(result.changes.some((c) => c.type === DiffChangeType.BLOCK_REMOVED)).toBe(true);
  });

  it("diffDraftVsPublished handles a warehouse with neither draft nor published layout", () => {
    const { warehouses, diff } = setup();
    const wh = warehouses.create({ code: "D11", name: "NoLayouts" });
    const result = diff.diffDraftVsPublished(wh.id);
    expect(result.changes).toHaveLength(0);
  });

  it("diffVersions loads snapshots from archived version rows", () => {
    const { warehouses, locations, floorMap, versions, diff } = setup();
    const wh = warehouses.create({ code: "D12", name: "VersionRows" });
    locations.create({ warehouse_id: wh.id, aisle: "A", zone: 1, level: 1, position: 1 });
    const firstPublished = floorMap.saveLayout(wh.id, floorMap.generatePreview(wh.id));

    versions.getOrCreateDraft(wh.id);
    versions.publishDraft(wh.id);

    const versionList = versions.listVersions(wh.id);
    const archived = versionList.find((v) => v.layoutId === firstPublished.id);
    expect(archived).toBeDefined();

    const currentPublished = versions.getPublishedLayout(wh.id)!;
    const result = diff.diffVersions({ versionId: archived!.id }, { layoutId: currentPublished.id });
    expect(result.fromMeta?.versionId).toBe(archived!.id);
    expect(result.toMeta?.layoutId).toBe(currentPublished.id);
    expect(result.changes).toHaveLength(0);
  });

  it("diffVersions throws NotFoundError for an unknown version id", () => {
    const { diff } = setup();
    expect(() => diff.diffVersions({ versionId: 99999 }, { layoutId: 1 })).toThrow(NotFoundError);
  });

  it("diffVersions throws ValidationError when neither ref field is provided", () => {
    const { diff } = setup();
    expect(() => diff.diffVersions({}, { layoutId: 1 })).toThrow(ValidationError);
  });

  it("summarize counts changes by type and severity", () => {
    const { warehouses, versions, diff } = setup();
    const wh = warehouses.create({ code: "D13", name: "Summarize" });
    const draft = versions.getOrCreateDraft(wh.id);
    const withBlock = versions.saveDraft(
      draft.id,
      baseDraftPayload({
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
        backgroundOpacity: 0.9,
      }),
    );

    const result = diff.diffLayouts(draft, withBlock);
    const summary = diff.summarize(result);
    expect(summary.totalChanges).toBe(2);
    expect(summary.blocksAdded).toBe(1);
    expect(summary.backgroundChanged).toBe(true);
    expect(summary.bySeverity.LOW + summary.bySeverity.MEDIUM + summary.bySeverity.HIGH).toBe(2);
  });

  it("summarize returns all-zero counts for an empty diff", () => {
    const { diff } = setup();
    const summary = diff.summarize({ changes: [] });
    expect(summary.totalChanges).toBe(0);
    expect(summary.blocksAdded).toBe(0);
    expect(summary.backgroundChanged).toBe(false);
  });

  it("toCsv produces a header row plus one row per change", () => {
    const { warehouses, versions, diff } = setup();
    const wh = warehouses.create({ code: "D14", name: "Csv" });
    const draft = versions.getOrCreateDraft(wh.id);
    const withBlock = versions.saveDraft(
      draft.id,
      baseDraftPayload({
        blocks: [
          {
            blockType: FloorMapBlockType.RACK,
            entityType: "rack",
            entityKey: "A:1",
            blockCode: "A-01",
            label: "Rack, \"A1\"",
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
      }),
    );

    const result = diff.diffLayouts(draft, withBlock);
    const csv = diff.toCsv(result);
    const lines = csv.split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      "type,severity,entityKind,key,blockId,locationId,label,distance,oldValue,newValue",
    );
    expect(lines[1]).toContain("BLOCK_ADDED");
    expect(lines[1]).toContain('"Rack, ""A1"""');
  });
});
