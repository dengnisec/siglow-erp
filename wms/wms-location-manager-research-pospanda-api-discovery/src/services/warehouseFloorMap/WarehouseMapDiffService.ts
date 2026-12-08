import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError, validatePositiveInt } from "../../db/validation.js";
import {
  type BindingRow,
  type BlockRow,
  type LayoutRow,
  mapBindingRow,
  mapBlockRow,
  mapLayoutRow,
} from "./WarehouseFloorMapService.js";
import {
  DiffChangeType,
  PublishStatus,
  type DiffChangeTypeValue,
  type DiffRef,
  type DiffSeverity,
  type FloorMapBinding,
  type FloorMapBlock,
  type FloorMapDiffChange,
  type FloorMapDiffResult,
  type FloorMapDiffSummary,
  type FloorMapLayout,
  type LayoutSnapshot,
} from "./types.js";

/** Below this many canvas units, a position delta is not considered a move. */
const MOVE_EPSILON = 0.5;
/** Moves at or above this distance are flagged MEDIUM severity instead of LOW. */
const LARGE_MOVE_THRESHOLD = 50;
/** Calibration units-per-meter relative change beyond this fraction is flagged HIGH. */
const CALIBRATION_CHANGE_RATIO = 0.05;

interface VersionRow {
  id: number;
  layout_id: number;
  snapshot_json: string;
}

type NormalizedSnapshot = LayoutSnapshot;

function blockKey(block: { entityKey: string | null; blockCode: string | null; id: number }): string {
  return block.entityKey ?? block.blockCode ?? `id:${block.id}`;
}

function distance(dx: number, dy: number): number {
  return Math.sqrt(dx * dx + dy * dy);
}

function isRackDirectionMeta(metadata: Record<string, unknown> | null): {
  horizontalDirection?: unknown;
  verticalDirection?: unknown;
} {
  return (metadata ?? {}) as { horizontalDirection?: unknown; verticalDirection?: unknown };
}

/**
 * Stage 17.3: read-only comparison of two layout/version snapshots.
 * Never mutates the database. Blocks are matched by entityKey, falling back
 * to blockCode then id; bindings are matched by locationId (a location can
 * only be bound once per layout, so this is a stable identity across edits).
 */
export class WarehouseMapDiffService {
  constructor(private readonly db: SqliteDatabase) {}

  diffLayouts(
    from: NormalizedSnapshot | FloorMapLayout,
    to: NormalizedSnapshot | FloorMapLayout,
  ): FloorMapDiffResult {
    const a = this.normalize(from);
    const b = this.normalize(to);
    const changes: FloorMapDiffChange[] = [];

    changes.push(...this.diffBlocks(a.blocks, b.blocks, a.bindings));
    changes.push(...this.diffBindings(a.bindings, b.bindings, a.blocks, b.blocks));
    changes.push(...this.diffBackground(a.layout, b.layout));
    changes.push(...this.diffCalibration(a.layout, b.layout));

    return { changes };
  }

  diffVersions(refA: DiffRef, refB: DiffRef): FloorMapDiffResult {
    const from = this.loadSnapshotByRef(refA);
    const to = this.loadSnapshotByRef(refB);
    const result = this.diffLayouts(from.snapshot, to.snapshot);
    result.fromMeta = from.meta;
    result.toMeta = to.meta;
    return result;
  }

  diffDraftVsPublished(warehouseId: number): FloorMapDiffResult {
    const id = validatePositiveInt("warehouseId", warehouseId);
    const published = this.findLayoutRow(id, PublishStatus.PUBLISHED);
    const draft = this.findLayoutRow(id, PublishStatus.DRAFT);

    const fromSnapshot = published ? this.buildSnapshotFromRow(published) : this.emptySnapshot();
    const toSnapshot = draft ? this.buildSnapshotFromRow(draft) : this.emptySnapshot();

    const result = this.diffLayouts(fromSnapshot, toSnapshot);
    result.fromMeta = published ? { layoutId: published.id, label: "PUBLISHED" } : { label: "PUBLISHED" };
    result.toMeta = draft ? { layoutId: draft.id, label: "DRAFT" } : { label: "DRAFT" };
    return result;
  }

  summarize(diff: FloorMapDiffResult): FloorMapDiffSummary {
    const byType: Partial<Record<DiffChangeTypeValue, number>> = {};
    const bySeverity: Record<DiffSeverity, number> = { LOW: 0, MEDIUM: 0, HIGH: 0 };
    let blocksAdded = 0;
    let blocksRemoved = 0;
    let blocksMoved = 0;
    let blocksResized = 0;
    let blocksRotated = 0;
    let bindingsAdded = 0;
    let bindingsRemoved = 0;
    let bindingsChanged = 0;
    let backgroundChanged = false;
    let calibrationChanged = false;

    for (const change of diff.changes) {
      byType[change.type] = (byType[change.type] ?? 0) + 1;
      bySeverity[change.severity] += 1;
      switch (change.type) {
        case DiffChangeType.BLOCK_ADDED:
          blocksAdded += 1;
          break;
        case DiffChangeType.BLOCK_REMOVED:
          blocksRemoved += 1;
          break;
        case DiffChangeType.BLOCK_MOVED:
          blocksMoved += 1;
          break;
        case DiffChangeType.BLOCK_RESIZED:
          blocksResized += 1;
          break;
        case DiffChangeType.BLOCK_ROTATED:
          blocksRotated += 1;
          break;
        case DiffChangeType.BINDING_ADDED:
          bindingsAdded += 1;
          break;
        case DiffChangeType.BINDING_REMOVED:
          bindingsRemoved += 1;
          break;
        case DiffChangeType.BINDING_CHANGED:
          bindingsChanged += 1;
          break;
        case DiffChangeType.BACKGROUND_CHANGED:
          backgroundChanged = true;
          break;
        case DiffChangeType.CALIBRATION_CHANGED:
          calibrationChanged = true;
          break;
        default:
          break;
      }
    }

    return {
      totalChanges: diff.changes.length,
      byType,
      bySeverity,
      blocksAdded,
      blocksRemoved,
      blocksMoved,
      blocksResized,
      blocksRotated,
      bindingsAdded,
      bindingsRemoved,
      bindingsChanged,
      backgroundChanged,
      calibrationChanged,
    };
  }

  /** CSV export of a diff result — one row per change. */
  toCsv(diff: FloorMapDiffResult): string {
    const header = [
      "type",
      "severity",
      "entityKind",
      "key",
      "blockId",
      "locationId",
      "label",
      "distance",
      "oldValue",
      "newValue",
    ];
    const escape = (value: unknown): string => {
      if (value === undefined || value === null) return "";
      const str = typeof value === "string" ? value : JSON.stringify(value);
      if (/[",\n]/.test(str)) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };
    const lines = [header.join(",")];
    for (const change of diff.changes) {
      lines.push(
        [
          change.type,
          change.severity,
          change.entityKind,
          change.key,
          change.blockId ?? "",
          change.locationId ?? "",
          escape(change.label),
          change.distance !== undefined ? change.distance.toFixed(2) : "",
          escape(change.oldValue),
          escape(change.newValue),
        ].join(","),
      );
    }
    return lines.join("\r\n");
  }

  private diffBlocks(
    from: FloorMapBlock[],
    to: FloorMapBlock[],
    fromBindings: FloorMapBinding[] = [],
  ): FloorMapDiffChange[] {
    const changes: FloorMapDiffChange[] = [];
    const fromByKey = new Map(from.map((b) => [blockKey(b), b]));
    const toByKey = new Map(to.map((b) => [blockKey(b), b]));
    const boundLocationCountByBlockId = new Map<number, number>();
    for (const binding of fromBindings) {
      boundLocationCountByBlockId.set(
        binding.blockId,
        (boundLocationCountByBlockId.get(binding.blockId) ?? 0) + 1,
      );
    }

    for (const [key, block] of fromByKey) {
      if (!toByKey.has(key)) {
        const boundLocationCount = boundLocationCountByBlockId.get(block.id) ?? 0;
        changes.push({
          type: DiffChangeType.BLOCK_REMOVED,
          severity: boundLocationCount > 0 ? "HIGH" : "MEDIUM",
          entityKind: "block",
          key,
          blockId: block.id,
          label: block.label ?? block.blockCode,
          oldValue: {
            x: block.x,
            y: block.y,
            width: block.width,
            height: block.height,
            boundLocationCount,
          },
        });
      }
    }
    for (const [key, block] of toByKey) {
      if (!fromByKey.has(key)) {
        changes.push({
          type: DiffChangeType.BLOCK_ADDED,
          severity: "LOW",
          entityKind: "block",
          key,
          blockId: block.id,
          label: block.label ?? block.blockCode,
          newValue: { x: block.x, y: block.y, width: block.width, height: block.height },
        });
      }
    }

    for (const [key, fromBlock] of fromByKey) {
      const toBlock = toByKey.get(key);
      if (!toBlock) continue;

      const dx = toBlock.x - fromBlock.x;
      const dy = toBlock.y - fromBlock.y;
      const dist = distance(dx, dy);
      if (dist >= MOVE_EPSILON) {
        changes.push({
          type: DiffChangeType.BLOCK_MOVED,
          severity: dist >= LARGE_MOVE_THRESHOLD ? "MEDIUM" : "LOW",
          entityKind: "block",
          key,
          blockId: toBlock.id,
          label: toBlock.label ?? toBlock.blockCode,
          oldValue: { x: fromBlock.x, y: fromBlock.y },
          newValue: { x: toBlock.x, y: toBlock.y },
          distance: dist,
        });
      }

      if (fromBlock.width !== toBlock.width || fromBlock.height !== toBlock.height) {
        changes.push({
          type: DiffChangeType.BLOCK_RESIZED,
          severity: "LOW",
          entityKind: "block",
          key,
          blockId: toBlock.id,
          label: toBlock.label ?? toBlock.blockCode,
          oldValue: { width: fromBlock.width, height: fromBlock.height },
          newValue: { width: toBlock.width, height: toBlock.height },
        });
      }

      if (fromBlock.rotation !== toBlock.rotation) {
        changes.push({
          type: DiffChangeType.BLOCK_ROTATED,
          severity: "LOW",
          entityKind: "block",
          key,
          blockId: toBlock.id,
          label: toBlock.label ?? toBlock.blockCode,
          oldValue: fromBlock.rotation,
          newValue: toBlock.rotation,
        });
      }

      if (fromBlock.isLocked !== toBlock.isLocked) {
        changes.push({
          type: DiffChangeType.BLOCK_LOCK_CHANGED,
          severity: "LOW",
          entityKind: "block",
          key,
          blockId: toBlock.id,
          label: toBlock.label ?? toBlock.blockCode,
          oldValue: fromBlock.isLocked,
          newValue: toBlock.isLocked,
        });
      }

      if ((fromBlock.label ?? null) !== (toBlock.label ?? null)) {
        changes.push({
          type: DiffChangeType.BLOCK_LABEL_CHANGED,
          severity: "LOW",
          entityKind: "block",
          key,
          blockId: toBlock.id,
          label: toBlock.label ?? toBlock.blockCode,
          oldValue: fromBlock.label,
          newValue: toBlock.label,
        });
      }

      const fromMeta = isRackDirectionMeta(fromBlock.metadata);
      const toMeta = isRackDirectionMeta(toBlock.metadata);
      if (
        fromMeta.horizontalDirection !== toMeta.horizontalDirection ||
        fromMeta.verticalDirection !== toMeta.verticalDirection
      ) {
        changes.push({
          type: DiffChangeType.BLOCK_DIRECTION_CHANGED,
          severity: "LOW",
          entityKind: "block",
          key,
          blockId: toBlock.id,
          label: toBlock.label ?? toBlock.blockCode,
          oldValue: {
            horizontalDirection: fromMeta.horizontalDirection,
            verticalDirection: fromMeta.verticalDirection,
          },
          newValue: {
            horizontalDirection: toMeta.horizontalDirection,
            verticalDirection: toMeta.verticalDirection,
          },
        });
      }
    }

    return changes;
  }

  private diffBindings(
    from: FloorMapBinding[],
    to: FloorMapBinding[],
    fromBlocks: FloorMapBlock[],
    toBlocks: FloorMapBlock[],
  ): FloorMapDiffChange[] {
    const changes: FloorMapDiffChange[] = [];
    // Block rows are recreated (new ids) on every draft save, so binding identity is compared via
    // the same stable block key used for block diffing rather than the raw (and unstable) blockId.
    const fromKeyById = new Map(fromBlocks.map((b) => [b.id, blockKey(b)]));
    const toKeyById = new Map(toBlocks.map((b) => [b.id, blockKey(b)]));
    const fromByLoc = new Map(from.map((b) => [b.locationId, b]));
    const toByLoc = new Map(to.map((b) => [b.locationId, b]));

    for (const [locationId, binding] of fromByLoc) {
      if (!toByLoc.has(locationId)) {
        changes.push({
          type: DiffChangeType.BINDING_REMOVED,
          severity: "MEDIUM",
          entityKind: "binding",
          key: String(locationId),
          locationId,
          blockId: binding.blockId,
          oldValue: { blockId: binding.blockId, localRow: binding.localRow, localColumn: binding.localColumn },
        });
      }
    }
    for (const [locationId, binding] of toByLoc) {
      if (!fromByLoc.has(locationId)) {
        changes.push({
          type: DiffChangeType.BINDING_ADDED,
          severity: "MEDIUM",
          entityKind: "binding",
          key: String(locationId),
          locationId,
          blockId: binding.blockId,
          newValue: { blockId: binding.blockId, localRow: binding.localRow, localColumn: binding.localColumn },
        });
      }
    }
    for (const [locationId, fromBinding] of fromByLoc) {
      const toBinding = toByLoc.get(locationId);
      if (!toBinding) continue;
      const fromBlockKey = fromKeyById.get(fromBinding.blockId) ?? `id:${fromBinding.blockId}`;
      const toBlockKey = toKeyById.get(toBinding.blockId) ?? `id:${toBinding.blockId}`;
      if (
        fromBlockKey !== toBlockKey ||
        fromBinding.localRow !== toBinding.localRow ||
        fromBinding.localColumn !== toBinding.localColumn
      ) {
        changes.push({
          type: DiffChangeType.BINDING_CHANGED,
          severity: "LOW",
          entityKind: "binding",
          key: String(locationId),
          locationId,
          blockId: toBinding.blockId,
          oldValue: {
            blockId: fromBinding.blockId,
            localRow: fromBinding.localRow,
            localColumn: fromBinding.localColumn,
          },
          newValue: {
            blockId: toBinding.blockId,
            localRow: toBinding.localRow,
            localColumn: toBinding.localColumn,
          },
        });
      }
    }
    return changes;
  }

  private diffBackground(
    from: Omit<FloorMapLayout, "blocks" | "bindings">,
    to: Omit<FloorMapLayout, "blocks" | "bindings">,
  ): FloorMapDiffChange[] {
    const relevantFields: Array<keyof Omit<FloorMapLayout, "blocks" | "bindings">> = [
      "backgroundId",
      "backgroundX",
      "backgroundY",
      "backgroundWidth",
      "backgroundHeight",
      "backgroundRotation",
      "backgroundOpacity",
      "backgroundVisible",
      "backgroundLocked",
    ];
    const changed = relevantFields.some((field) => from[field] !== to[field]);
    if (!changed) return [];
    return [
      {
        type: DiffChangeType.BACKGROUND_CHANGED,
        severity: "MEDIUM",
        entityKind: "background",
        key: "background",
        oldValue: {
          backgroundId: from.backgroundId,
          backgroundX: from.backgroundX,
          backgroundY: from.backgroundY,
          backgroundWidth: from.backgroundWidth,
          backgroundHeight: from.backgroundHeight,
          backgroundRotation: from.backgroundRotation,
          backgroundOpacity: from.backgroundOpacity,
          backgroundVisible: from.backgroundVisible,
          backgroundLocked: from.backgroundLocked,
        },
        newValue: {
          backgroundId: to.backgroundId,
          backgroundX: to.backgroundX,
          backgroundY: to.backgroundY,
          backgroundWidth: to.backgroundWidth,
          backgroundHeight: to.backgroundHeight,
          backgroundRotation: to.backgroundRotation,
          backgroundOpacity: to.backgroundOpacity,
          backgroundVisible: to.backgroundVisible,
          backgroundLocked: to.backgroundLocked,
        },
      },
    ];
  }

  private diffCalibration(
    from: Omit<FloorMapLayout, "blocks" | "bindings">,
    to: Omit<FloorMapLayout, "blocks" | "bindings">,
  ): FloorMapDiffChange[] {
    const fromUnits = from.unitsPerMeter;
    const toUnits = to.unitsPerMeter;
    const fromCal = JSON.stringify(from.calibration);
    const toCal = JSON.stringify(to.calibration);
    if (fromUnits === toUnits && fromCal === toCal) return [];

    let severity: DiffSeverity = "MEDIUM";
    if (fromUnits && toUnits) {
      const ratio = Math.abs(toUnits - fromUnits) / fromUnits;
      severity = ratio >= CALIBRATION_CHANGE_RATIO ? "HIGH" : "LOW";
    } else if (fromUnits !== toUnits) {
      severity = "HIGH";
    }

    return [
      {
        type: DiffChangeType.CALIBRATION_CHANGED,
        severity,
        entityKind: "calibration",
        key: "calibration",
        oldValue: { unitsPerMeter: fromUnits, calibration: from.calibration },
        newValue: { unitsPerMeter: toUnits, calibration: to.calibration },
      },
    ];
  }

  private normalize(input: NormalizedSnapshot | FloorMapLayout): NormalizedSnapshot {
    if ("blocks" in input && "bindings" in input && !("layout" in input)) {
      const { blocks, bindings, ...layout } = input as FloorMapLayout;
      return { layout, blocks, bindings };
    }
    return input as NormalizedSnapshot;
  }

  private emptySnapshot(): NormalizedSnapshot {
    return {
      layout: {
        id: 0,
        warehouseId: 0,
        name: "",
        version: 0,
        canvasWidth: 0,
        canvasHeight: 0,
        backgroundType: "none",
        backgroundImagePath: null,
        orientation: "horizontal",
        isActive: false,
        createdAt: "",
        updatedAt: "",
        publishStatus: PublishStatus.DRAFT,
        backgroundId: null,
        backgroundX: 0,
        backgroundY: 0,
        backgroundWidth: null,
        backgroundHeight: null,
        backgroundRotation: 0,
        backgroundOpacity: 0.4,
        backgroundVisible: true,
        backgroundLocked: true,
        calibration: null,
        unitsPerMeter: null,
      },
      blocks: [],
      bindings: [],
    };
  }

  private loadSnapshotByRef(ref: DiffRef): {
    snapshot: NormalizedSnapshot;
    meta: { layoutId?: number; versionId?: number; label?: string };
  } {
    if (ref.versionId !== undefined) {
      const id = validatePositiveInt("versionId", ref.versionId);
      const row = this.db
        .prepare(`SELECT * FROM warehouse_map_layout_versions WHERE id = ?`)
        .get(id) as VersionRow | undefined;
      if (!row) throw new NotFoundError(`Version not found: ${id}`);
      const snapshot = JSON.parse(row.snapshot_json) as NormalizedSnapshot;
      return { snapshot, meta: { versionId: id, layoutId: row.layout_id, label: `v${id}` } };
    }
    if (ref.layoutId !== undefined) {
      const id = validatePositiveInt("layoutId", ref.layoutId);
      const row = this.db
        .prepare(`SELECT * FROM warehouse_map_layouts WHERE id = ?`)
        .get(id) as LayoutRow | undefined;
      if (!row) throw new NotFoundError(`Layout not found: ${id}`);
      return {
        snapshot: this.buildSnapshotFromRow(row),
        meta: { layoutId: id, label: row.publish_status },
      };
    }
    throw new ValidationError("A diff reference requires either versionId or layoutId");
  }

  private buildSnapshotFromRow(row: LayoutRow): NormalizedSnapshot {
    const blockRows = this.db
      .prepare(`SELECT * FROM warehouse_map_blocks WHERE layout_id = ? ORDER BY z_index, id`)
      .all(row.id) as BlockRow[];
    const bindingRows = this.db
      .prepare(`SELECT * FROM warehouse_map_location_bindings WHERE layout_id = ?`)
      .all(row.id) as BindingRow[];
    return {
      layout: mapLayoutRow(row),
      blocks: blockRows.map(mapBlockRow),
      bindings: bindingRows.map(mapBindingRow),
    };
  }

  private findLayoutRow(warehouseId: number, status: string): LayoutRow | undefined {
    return this.db
      .prepare(`SELECT * FROM warehouse_map_layouts WHERE warehouse_id = ? AND publish_status = ?`)
      .get(warehouseId, status) as LayoutRow | undefined;
  }
}
