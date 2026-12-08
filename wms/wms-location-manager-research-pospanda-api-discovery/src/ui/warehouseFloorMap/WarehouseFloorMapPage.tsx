import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../../i18n/useTranslation.js";
import { aisleToNumber } from "../../services/aisleSequence.js";
import { WarehouseMapEditHistory } from "../../services/warehouseFloorMap/WarehouseMapEditHistory.js";
import type {
  BatchEditResult,
  BatchEditableBlock,
  CalibrationPoint,
  DiffRef,
  FloorMapBlock,
  FloorMapBlockDraft,
  FloorMapBindingDraft,
  FloorMapDiffResult,
  FloorMapDiffSummary,
  FloorMapDraftSavePayload,
  FloorMapLayerStocktakeData,
  FloorMapLayout,
  FloorMapOverviewData,
  FloorMapRackBlockView,
  LayoutValidationIssue,
  PublishHighRiskFlags,
  RackBlockMetadata,
  ServerFloorMapStatus,
  WarehouseMapLayoutVersion,
} from "../../services/warehouseFloorMap/types.js";
import type {
  WarehouseMapLocationDetail,
  WarehouseMapWarehouse,
  WarehouseMapZoneView,
} from "../../services/warehouseMapTypes.js";
import { LocationDetailPanel } from "../LocationDetailPanel";
import { WarehouseMapGrid } from "../WarehouseMapGrid";
import { getWarehouseMapClient, userFacingError, type WarehouseMapClient } from "../wmsApiClient.js";
import {
  WarehouseFloorMapCanvas,
  type FloorMapBackgroundView,
  type FloorMapBlockDraftOverride,
} from "./WarehouseFloorMapCanvas";
import { WarehouseFloorMapBackgroundToolbar } from "./WarehouseFloorMapBackgroundToolbar";
import { WarehouseFloorMapBatchToolbar } from "./WarehouseFloorMapBatchToolbar";
import { WarehouseFloorMapCalibrationDialog } from "./WarehouseFloorMapCalibrationDialog";
import { WarehouseFloorMapDiffViewer } from "./WarehouseFloorMapDiffViewer";
import { WarehouseFloorMapExportDialog } from "./WarehouseFloorMapExportDialog";
import { WarehouseFloorMapGenerateDialog } from "./WarehouseFloorMapGenerateDialog";
import { WarehouseFloorMapLegend } from "./WarehouseFloorMapLegend";
import { WarehouseFloorMapPinDialog } from "./WarehouseFloorMapPinDialog";
import { WarehouseFloorMapRackPropertiesPanel } from "./WarehouseFloorMapRackPropertiesPanel";
import { WarehouseFloorMapScaleBar } from "./WarehouseFloorMapScaleBar";
import { WarehouseFloorMapStatsCards } from "./WarehouseFloorMapStatsCards";
import { WarehouseFloorMapValidationModal } from "./WarehouseFloorMapValidationModal";
import { WarehouseFloorMapVersionPanel } from "./WarehouseFloorMapVersionPanel";
import { useWarehouseFloorMapSearch } from "./useWarehouseFloorMapSearch";
import { useWarehouseFloorMapViewport } from "./useWarehouseFloorMapViewport";

type FloorMapLayerMode = "occupancy" | "stocktake";

interface WarehouseFloorMapPageProps {
  /** Injectable client for component tests. */
  client?: WarehouseMapClient;
}

type DetailMode = "none" | "rack" | "location";

interface AisleGroup {
  aisle: string;
  racks: FloorMapRackBlockView[];
}

interface EditSnapshot {
  blocks: Map<number, FloorMapBlockDraftOverride>;
  metadata: Map<number, RackBlockMetadata>;
}

function cloneSnapshot(snap: EditSnapshot): EditSnapshot {
  return { blocks: new Map(snap.blocks), metadata: new Map(snap.metadata) };
}

function rackBoundingBox(rack: FloorMapRackBlockView) {
  return { x: rack.block.x, y: rack.block.y, width: rack.block.width, height: rack.block.height };
}

function groupBoundingBox(racks: FloorMapRackBlockView[]) {
  const minX = Math.min(...racks.map((r) => r.block.x));
  const minY = Math.min(...racks.map((r) => r.block.y));
  const maxX = Math.max(...racks.map((r) => r.block.x + r.block.width));
  const maxY = Math.max(...racks.map((r) => r.block.y + r.block.height));
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function toBlockDraft(
  block: FloorMapBlock,
  override: FloorMapBlockDraftOverride | undefined,
  metadataOverride: RackBlockMetadata | undefined,
): FloorMapBlockDraft {
  const entityKey = block.entityKey ?? `blk_${block.id}`;
  const metadata = metadataOverride
    ? { ...((block.metadata as RackBlockMetadata | null) ?? {}), ...metadataOverride }
    : block.metadata;
  return {
    blockType: block.blockType,
    entityType: block.entityType,
    entityKey,
    blockCode: block.blockCode,
    label: block.label,
    x: override?.x ?? block.x,
    y: override?.y ?? block.y,
    width: override?.width ?? block.width,
    height: override?.height ?? block.height,
    rotation: override?.rotation ?? block.rotation,
    zIndex: block.zIndex,
    isLocked: override?.isLocked ?? block.isLocked,
    metadata,
  };
}

function buildDraftPayload(
  overview: FloorMapOverviewData,
  draftBlocks: Map<number, FloorMapBlockDraftOverride>,
  draftMetadata: Map<number, RackBlockMetadata>,
): FloorMapDraftSavePayload | null {
  const layout = overview.layout;
  if (!layout) return null;
  const blocks: FloorMapBlockDraft[] = [
    ...overview.racks.map((r) => toBlockDraft(r.block, draftBlocks.get(r.block.id), draftMetadata.get(r.block.id))),
    ...overview.otherBlocks.map((b) => toBlockDraft(b, draftBlocks.get(b.id), undefined)),
  ];
  const bindings: FloorMapBindingDraft[] = overview.racks.flatMap((r) =>
    r.cells.map((cell) => ({
      blockEntityKey: r.block.entityKey ?? `blk_${r.block.id}`,
      locationId: cell.locationId,
      localRow: cell.localRow,
      localColumn: cell.localColumn,
    })),
  );
  return {
    name: layout.name,
    canvasWidth: layout.canvasWidth,
    canvasHeight: layout.canvasHeight,
    orientation: layout.orientation,
    backgroundId: layout.backgroundId,
    backgroundX: layout.backgroundX,
    backgroundY: layout.backgroundY,
    backgroundWidth: layout.backgroundWidth,
    backgroundHeight: layout.backgroundHeight,
    backgroundRotation: layout.backgroundRotation,
    backgroundOpacity: layout.backgroundOpacity,
    backgroundVisible: layout.backgroundVisible,
    backgroundLocked: layout.backgroundLocked,
    calibration: layout.calibration,
    unitsPerMeter: layout.unitsPerMeter,
    blocks,
    bindings,
  };
}

export function WarehouseFloorMapPage({ client }: WarehouseFloorMapPageProps) {
  const { t } = useTranslation();
  const stableClient = useMemo(() => client ?? getWarehouseMapClient(), [client]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewportApi = useWarehouseFloorMapViewport();
  const hasFitOnceRef = useRef(false);
  const historyRef = useRef(new WarehouseMapEditHistory<EditSnapshot>(50));

  const [warehouses, setWarehouses] = useState<WarehouseMapWarehouse[]>([]);
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [overview, setOverview] = useState<FloorMapOverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<ServerFloorMapStatus | null>(null);
  const [focusedAisle, setFocusedAisle] = useState<string | null>(null);

  const [detailMode, setDetailMode] = useState<DetailMode>("none");
  const [selectedRackBlockId, setSelectedRackBlockId] = useState<number | null>(null);
  const [multiSelectIds, setMultiSelectIds] = useState<Set<number>>(new Set());
  const [rackDetail, setRackDetail] = useState<WarehouseMapZoneView | null>(null);
  const [rackDetailLoading, setRackDetailLoading] = useState(false);
  const [selectedLocationId, setSelectedLocationId] = useState<number | null>(null);
  const [locationDetail, setLocationDetail] = useState<WarehouseMapLocationDetail | null>(null);
  const [locationDetailLoading, setLocationDetailLoading] = useState(false);

  // Stage 17.2 PIN-gated edit session.
  const [pinConfigured, setPinConfigured] = useState<boolean | null>(null);
  const [session, setSession] = useState<{ token: string; expiresAt: number } | null>(null);
  const [pinDialogMode, setPinDialogMode] = useState<"setup" | "verify" | null>(null);

  // Draft/edit-mode state.
  const [editMode, setEditMode] = useState(false);
  const [draftOverview, setDraftOverview] = useState<FloorMapOverviewData | null>(null);
  const [draftBlocks, setDraftBlocks] = useState<Map<number, FloorMapBlockDraftOverride>>(new Map());
  const [draftMetadata, setDraftMetadata] = useState<Map<number, RackBlockMetadata>>(new Map());
  const [editLoading, setEditLoading] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  // Validation / publish.
  const [showValidationModal, setShowValidationModal] = useState(false);
  const [validationIssues, setValidationIssues] = useState<LayoutValidationIssue[]>([]);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishDiffSummary, setPublishDiffSummary] = useState<FloorMapDiffSummary | null>(null);
  const [publishHighRisk, setPublishHighRisk] = useState<PublishHighRiskFlags | null>(null);

  // Version history.
  const [showVersionPanel, setShowVersionPanel] = useState(false);
  const [versions, setVersions] = useState<WarehouseMapLayoutVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [restoringVersionId, setRestoringVersionId] = useState<number | null>(null);
  const [versionError, setVersionError] = useState<string | null>(null);

  // Stage 17.3: diff / export / layers.
  const [showDiffViewer, setShowDiffViewer] = useState(false);
  const [diffResult, setDiffResult] = useState<FloorMapDiffResult | null>(null);
  const [showExportDialog, setShowExportDialog] = useState(false);
  const [layerMode, setLayerMode] = useState<FloorMapLayerMode>("occupancy");
  const [stocktakeLayer, setStocktakeLayer] = useState<FloorMapLayerStocktakeData | null>(null);

  // Calibration.
  const [showCalibration, setShowCalibration] = useState(false);
  const [calPointA, setCalPointA] = useState<CalibrationPoint>({ x: 0, y: 0 });
  const [calPointB, setCalPointB] = useState<CalibrationPoint>({ x: 100, y: 0 });
  const [calDistance, setCalDistance] = useState(1);
  const [calPickTarget, setCalPickTarget] = useState<"A" | "B" | null>(null);
  const [calSaving, setCalSaving] = useState(false);
  const [calError, setCalError] = useState<string | null>(null);

  const [backgroundDataUrl, setBackgroundDataUrl] = useState<string | null>(null);

  const [generateOpen, setGenerateOpen] = useState(false);

  const search = useWarehouseFloorMapSearch(stableClient, warehouseId);
  const highlightedLocationIds = useMemo(
    () => new Set(search.results.map((r) => r.locationId)),
    [search.results],
  );

  const activeOverview = editMode ? draftOverview : overview;
  const dirty = draftBlocks.size > 0 || draftMetadata.size > 0;

  const loadWarehouses = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await stableClient.listWarehouses();
    if (!result.ok) {
      setError(userFacingError(result));
      setWarehouses([]);
      setLoading(false);
      return;
    }
    setWarehouses(result.data);
    setWarehouseId((prev) => {
      if (prev && result.data.some((w) => w.id === prev)) return prev;
      return result.data[0]?.id ?? null;
    });
    setLoading(false);
  }, [stableClient]);

  useEffect(() => {
    void loadWarehouses();
  }, [loadWarehouses]);

  useEffect(() => {
    if (!stableClient.floorMapPinStatus) return;
    void stableClient.floorMapPinStatus().then((result) => {
      if (result.ok) setPinConfigured(result.data.configured);
    });
  }, [stableClient]);

  const loadOverview = useCallback(async () => {
    if (warehouseId === null || !stableClient.floorMapOverview) {
      setOverview(null);
      return;
    }
    setLoading(true);
    setError(null);
    const result = await stableClient.floorMapOverview(warehouseId);
    if (!result.ok) {
      setError(userFacingError(result));
      setOverview(null);
      setLoading(false);
      return;
    }
    setOverview(result.data);
    setLoading(false);
  }, [warehouseId, stableClient]);

  const exitEditMode = useCallback(() => {
    setEditMode(false);
    setDraftOverview(null);
    setDraftBlocks(new Map());
    setDraftMetadata(new Map());
    setMultiSelectIds(new Set());
    setEditError(null);
    historyRef.current.clear();
    setCanUndo(false);
    setCanRedo(false);
  }, []);

  useEffect(() => {
    hasFitOnceRef.current = false;
    setDetailMode("none");
    setSelectedRackBlockId(null);
    setSelectedLocationId(null);
    exitEditMode();
    void loadOverview();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- exitEditMode is stable
  }, [loadOverview]);

  useEffect(() => {
    if (!overview?.layout || hasFitOnceRef.current) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    viewportApi.fit(overview.layout.canvasWidth, overview.layout.canvasHeight, rect.width, rect.height);
    hasFitOnceRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fit only once per loaded layout
  }, [overview]);

  // Background image data URL follows whichever layout (published or draft) is on screen.
  useEffect(() => {
    const backgroundId = activeOverview?.layout?.backgroundId ?? null;
    if (backgroundId === null || !stableClient.floorMapBackgroundDataUrl) {
      setBackgroundDataUrl(null);
      return;
    }
    let cancelled = false;
    void stableClient.floorMapBackgroundDataUrl(backgroundId).then((result) => {
      if (!cancelled && result.ok) setBackgroundDataUrl(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, [activeOverview?.layout?.backgroundId, stableClient]);

  const aisleGroups = useMemo<AisleGroup[]>(() => {
    if (!activeOverview) return [];
    const byAisle = new Map<string, FloorMapRackBlockView[]>();
    for (const rack of activeOverview.racks) {
      const list = byAisle.get(rack.aisle) ?? [];
      list.push(rack);
      byAisle.set(rack.aisle, list);
    }
    return Array.from(byAisle.entries())
      .map(([aisle, racks]) => ({ aisle, racks }))
      .filter((g) => g.aisle.trim() !== "")
      .sort((a, b) => {
        try {
          return aisleToNumber(a.aisle) - aisleToNumber(b.aisle);
        } catch {
          return a.aisle.localeCompare(b.aisle);
        }
      });
  }, [activeOverview]);

  const openRackDetail = useCallback(
    async (rack: FloorMapRackBlockView) => {
      if (warehouseId === null || !stableClient.floorMapRackDetail) return;
      setFocusedAisle(rack.aisle || null);
      setDetailMode("rack");
      setSelectedRackBlockId(rack.block.id);
      setSelectedLocationId(null);
      setRackDetailLoading(true);
      const result = await stableClient.floorMapRackDetail(warehouseId, rack.aisle, rack.zone);
      setRackDetailLoading(false);
      if (!result.ok) {
        setError(userFacingError(result));
        setRackDetail(null);
        return;
      }
      setRackDetail(result.data);
      // Do not focusRect onto a single rack: that zooms/centers one small block
      // and leaves a large empty band in the canvas (map looks like it "dropped").
      // Aisle nav still focuses via focusAisle(); rack click only opens the panel.
    },
    [warehouseId, stableClient],
  );

  const openLocationDetail = useCallback(
    async (locationId: number) => {
      if (!stableClient.floorMapLocationDetail) return;
      setDetailMode("location");
      setSelectedLocationId(locationId);
      setLocationDetailLoading(true);
      const result = await stableClient.floorMapLocationDetail(locationId);
      setLocationDetailLoading(false);
      if (!result.ok) {
        setError(userFacingError(result));
        setLocationDetail(null);
        return;
      }
      setLocationDetail(result.data);
    },
    [stableClient],
  );

  const focusAisle = useCallback(
    (aisle: string) => {
      const group = aisleGroups.find((g) => g.aisle === aisle);
      if (!group || group.racks.length === 0) return;

      setFocusedAisle(aisle);
      const racks = [...group.racks].sort(
        (a, b) => a.zone - b.zone || a.block.id - b.block.id,
      );
      const aisleBox = groupBoundingBox(racks);
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        // Prefer fitting the whole aisle; allow zoom-in when the aisle is small.
        viewportApi.focusRect(aisleBox, rect.width, rect.height, 3, "top");
      }

      // Open first zone rack so the side panel clearly shows this aisle.
      void openRackDetail(racks[0]!);
    },
    [aisleGroups, viewportApi, openRackDetail],
  );

  const toggleStatusFilter = useCallback((status: ServerFloorMapStatus) => {
    setStatusFilter((prev) => (prev === status ? null : status));
  }, []);

  const onFit = useCallback(() => {
    if (!activeOverview?.layout) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    viewportApi.fit(activeOverview.layout.canvasWidth, activeOverview.layout.canvasHeight, rect.width, rect.height);
  }, [activeOverview, viewportApi]);

  const onZoomIn = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    viewportApi.zoomButton(1.25, rect.width, rect.height);
  }, [viewportApi]);

  const onZoomOut = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    viewportApi.zoomButton(0.8, rect.width, rect.height);
  }, [viewportApi]);

  // --- PIN / edit session -------------------------------------------------

  const enterDraftMode = useCallback(
    async (token: string) => {
      if (warehouseId === null || !stableClient.floorMapGetDraft || !stableClient.floorMapDraftOverview) return;
      setEditLoading(true);
      setEditError(null);
      const draftResult = await stableClient.floorMapGetDraft(warehouseId, token);
      if (!draftResult.ok) {
        setEditError(userFacingError(draftResult));
        setEditLoading(false);
        return;
      }
      const overviewResult = await stableClient.floorMapDraftOverview(warehouseId, token);
      setEditLoading(false);
      if (!overviewResult.ok) {
        setEditError(userFacingError(overviewResult));
        return;
      }
      setDraftOverview(overviewResult.data);
      setDraftBlocks(new Map());
      setDraftMetadata(new Map());
      setMultiSelectIds(new Set());
      setSelectedRackBlockId(null);
      setDetailMode("none");
      historyRef.current.clear();
      setCanUndo(false);
      setCanRedo(false);
      setEditMode(true);
    },
    [warehouseId, stableClient],
  );

  const startEdit = useCallback(() => {
    if (session && session.expiresAt > Date.now()) {
      void enterDraftMode(session.token);
      return;
    }
    setPinDialogMode(pinConfigured ? "verify" : "setup");
  }, [session, pinConfigured, enterDraftMode]);

  const onPinSuccess = useCallback(
    (newSession: { token: string; expiresAt: number }) => {
      setSession(newSession);
      setPinConfigured(true);
      setPinDialogMode(null);
      void enterDraftMode(newSession.token);
    },
    [enterDraftMode],
  );

  const cancelEdit = useCallback(() => {
    if (dirty && !window.confirm(t("floorMap.editMode.confirmDiscard"))) return;
    if (session && stableClient.floorMapEndEditSession) {
      void stableClient.floorMapEndEditSession(session.token);
    }
    setSession(null);
    exitEditMode();
  }, [dirty, session, stableClient, exitEditMode, t]);

  const onWarehouseChange = useCallback(
    (nextId: number) => {
      if (editMode && dirty && !window.confirm(t("floorMap.editMode.confirmDiscard"))) return;
      setWarehouseId(nextId);
    },
    [editMode, dirty, t],
  );

  // --- Undo / redo ---------------------------------------------------------

  const currentSnapshot = useCallback((): EditSnapshot => ({ blocks: draftBlocks, metadata: draftMetadata }), [
    draftBlocks,
    draftMetadata,
  ]);

  const pushHistory = useCallback(() => {
    historyRef.current.push(cloneSnapshot(currentSnapshot()));
    setCanUndo(historyRef.current.canUndo());
    setCanRedo(historyRef.current.canRedo());
  }, [currentSnapshot]);

  const applySnapshot = useCallback((snap: EditSnapshot) => {
    setDraftBlocks(snap.blocks);
    setDraftMetadata(snap.metadata);
  }, []);

  const undo = useCallback(() => {
    const previous = historyRef.current.undo(cloneSnapshot(currentSnapshot()));
    setCanUndo(historyRef.current.canUndo());
    setCanRedo(historyRef.current.canRedo());
    if (previous) applySnapshot(previous);
  }, [currentSnapshot, applySnapshot]);

  const redo = useCallback(() => {
    const next = historyRef.current.redo(cloneSnapshot(currentSnapshot()));
    setCanUndo(historyRef.current.canUndo());
    setCanRedo(historyRef.current.canRedo());
    if (next) applySnapshot(next);
  }, [currentSnapshot, applySnapshot]);

  useEffect(() => {
    if (!editMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey)) {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editMode, undo, redo]);

  // --- Block editing --------------------------------------------------------

  const dragStartedRef = useRef(false);

  const onDragStart = useCallback(() => {
    if (!dragStartedRef.current) {
      dragStartedRef.current = true;
      pushHistory();
    }
  }, [pushHistory]);

  const onDragEnd = useCallback(() => {
    dragStartedRef.current = false;
  }, []);

  const onDragBlock = useCallback(
    (blockId: number, x: number, y: number) => {
      const source = draftOverview;
      if (!source) return;
      const allBlocks = [...source.racks.map((r) => r.block), ...source.otherBlocks];
      const block = allBlocks.find((b) => b.id === blockId);
      if (!block) return;
      const oldOverride = draftBlocks.get(blockId);
      const oldX = oldOverride?.x ?? block.x;
      const oldY = oldOverride?.y ?? block.y;
      const dx = x - oldX;
      const dy = y - oldY;
      const targets = multiSelectIds.has(blockId) && multiSelectIds.size > 1 ? multiSelectIds : new Set([blockId]);
      setDraftBlocks((prev) => {
        const next = new Map(prev);
        for (const id of targets) {
          const targetBlock = allBlocks.find((b) => b.id === id);
          if (!targetBlock) continue;
          const existing = prev.get(id);
          next.set(id, {
            x: (existing?.x ?? targetBlock.x) + (id === blockId ? x - oldX : dx),
            y: (existing?.y ?? targetBlock.y) + (id === blockId ? y - oldY : dy),
            width: existing?.width ?? targetBlock.width,
            height: existing?.height ?? targetBlock.height,
            rotation: existing?.rotation ?? targetBlock.rotation,
            isLocked: existing?.isLocked ?? targetBlock.isLocked,
          });
        }
        return next;
      });
    },
    [draftOverview, draftBlocks, multiSelectIds],
  );

  const onSelectRack = useCallback(
    (rack: FloorMapRackBlockView, additive: boolean) => {
      if (!editMode) {
        void openRackDetail(rack);
        return;
      }
      const id = rack.block.id;
      setSelectedRackBlockId(id);
      setMultiSelectIds((prev) => {
        if (additive) {
          const next = new Set(prev);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        }
        return new Set([id]);
      });
    },
    [editMode, openRackDetail],
  );

  const selectedRack = useMemo(
    () => draftOverview?.racks.find((r) => r.block.id === selectedRackBlockId) ?? null,
    [draftOverview, selectedRackBlockId],
  );

  const rotateSelected = useCallback(() => {
    if (!draftOverview) return;
    const targets = multiSelectIds.size > 0 ? multiSelectIds : selectedRackBlockId !== null ? new Set([selectedRackBlockId]) : new Set<number>();
    if (targets.size === 0) return;
    pushHistory();
    const allBlocks = [...draftOverview.racks.map((r) => r.block), ...draftOverview.otherBlocks];
    setDraftBlocks((prev) => {
      const next = new Map(prev);
      for (const id of targets) {
        const block = allBlocks.find((b) => b.id === id);
        if (!block) continue;
        const existing = prev.get(id);
        const currentRotation = existing?.rotation ?? block.rotation;
        next.set(id, {
          x: existing?.x ?? block.x,
          y: existing?.y ?? block.y,
          width: existing?.width ?? block.width,
          height: existing?.height ?? block.height,
          rotation: (currentRotation + 90) % 360,
          isLocked: existing?.isLocked ?? block.isLocked,
        });
      }
      return next;
    });
  }, [draftOverview, multiSelectIds, selectedRackBlockId, pushHistory]);

  const toggleLockSelected = useCallback(() => {
    if (!draftOverview) return;
    const targets = multiSelectIds.size > 0 ? multiSelectIds : selectedRackBlockId !== null ? new Set([selectedRackBlockId]) : new Set<number>();
    if (targets.size === 0) return;
    pushHistory();
    const allBlocks = [...draftOverview.racks.map((r) => r.block), ...draftOverview.otherBlocks];
    setDraftBlocks((prev) => {
      const next = new Map(prev);
      for (const id of targets) {
        const block = allBlocks.find((b) => b.id === id);
        if (!block) continue;
        const existing = prev.get(id);
        next.set(id, {
          x: existing?.x ?? block.x,
          y: existing?.y ?? block.y,
          width: existing?.width ?? block.width,
          height: existing?.height ?? block.height,
          rotation: existing?.rotation ?? block.rotation,
          isLocked: !(existing?.isLocked ?? block.isLocked),
        });
      }
      return next;
    });
  }, [draftOverview, multiSelectIds, selectedRackBlockId, pushHistory]);

  const onChangeSelectedGeometry = useCallback(
    (patch: Partial<FloorMapBlockDraftOverride>) => {
      if (!selectedRack) return;
      pushHistory();
      const block = selectedRack.block;
      setDraftBlocks((prev) => {
        const existing = prev.get(block.id);
        const next = new Map(prev);
        next.set(block.id, {
          x: existing?.x ?? block.x,
          y: existing?.y ?? block.y,
          width: existing?.width ?? block.width,
          height: existing?.height ?? block.height,
          rotation: existing?.rotation ?? block.rotation,
          isLocked: existing?.isLocked ?? block.isLocked,
          ...patch,
        });
        return next;
      });
    },
    [selectedRack, pushHistory],
  );

  const onChangeSelectedMetadata = useCallback(
    (patch: Partial<RackBlockMetadata>) => {
      if (!selectedRack) return;
      pushHistory();
      setDraftMetadata((prev) => {
        const next = new Map(prev);
        const existing = next.get(selectedRack.block.id) ?? (selectedRack.block.metadata as RackBlockMetadata | null) ?? {};
        next.set(selectedRack.block.id, { ...existing, ...patch });
        return next;
      });
    },
    [selectedRack, pushHistory],
  );

  // --- Save draft / publish -------------------------------------------------

  const saveDraft = useCallback(async (): Promise<boolean> => {
    if (!draftOverview?.layout || !session || !stableClient.floorMapSaveDraft) return false;
    const payload = buildDraftPayload(draftOverview, draftBlocks, draftMetadata);
    if (!payload) return false;
    setEditSaving(true);
    setEditError(null);
    const result = await stableClient.floorMapSaveDraft(draftOverview.layout.id, payload, session.token);
    setEditSaving(false);
    if (!result.ok) {
      const message = result.error.message;
      if (message.toLowerCase().includes("overlap")) {
        setEditError(t("floorMap.editMode.overlapError"));
      } else {
        setEditError(userFacingError(result));
      }
      return false;
    }
    if (warehouseId !== null && stableClient.floorMapDraftOverview) {
      const refreshed = await stableClient.floorMapDraftOverview(warehouseId, session.token);
      if (refreshed.ok) setDraftOverview(refreshed.data);
    }
    setDraftBlocks(new Map());
    setDraftMetadata(new Map());
    historyRef.current.clear();
    setCanUndo(false);
    setCanRedo(false);
    return true;
  }, [draftOverview, draftBlocks, draftMetadata, session, stableClient, warehouseId, t]);

  const openPublishFlow = useCallback(async () => {
    if (!draftOverview?.layout) return;
    if (dirty) {
      const ok = await saveDraft();
      if (!ok) return;
    }
    setPublishError(null);
    setPublishDiffSummary(null);
    setPublishHighRisk(null);

    if (warehouseId !== null && stableClient.floorMapPublishPreview) {
      const preview = await stableClient.floorMapPublishPreview(warehouseId);
      if (!preview.ok) {
        setEditError(userFacingError(preview));
        return;
      }
      setValidationIssues(preview.data.issues);
      setPublishDiffSummary(preview.data.diffSummary);
      setPublishHighRisk(preview.data.highRisk);
      setShowValidationModal(true);
      return;
    }

    if (!stableClient.floorMapValidateLayout) return;
    const layoutId = draftOverview.layout.id;
    const result = await stableClient.floorMapValidateLayout(layoutId);
    if (!result.ok) {
      setEditError(userFacingError(result));
      return;
    }
    setValidationIssues(result.data);
    setShowValidationModal(true);
  }, [draftOverview, dirty, saveDraft, stableClient, warehouseId]);

  const confirmPublish = useCallback(async () => {
    if (warehouseId === null || !session || !stableClient.floorMapPublishDraft) return;
    setPublishing(true);
    setPublishError(null);
    const result = await stableClient.floorMapPublishDraft(warehouseId, {}, session.token);
    setPublishing(false);
    if (!result.ok) {
      setPublishError(userFacingError(result));
      return;
    }
    if (!result.data.published) {
      setValidationIssues(result.data.issues);
      return;
    }
    setShowValidationModal(false);
    exitEditMode();
    setSession(null);
    await loadOverview();
  }, [warehouseId, session, stableClient, exitEditMode, loadOverview]);

  // --- Version history -------------------------------------------------------

  const openVersionPanel = useCallback(async () => {
    if (warehouseId === null || !stableClient.floorMapListVersions) return;
    setShowVersionPanel(true);
    setVersionsLoading(true);
    setVersionError(null);
    const result = await stableClient.floorMapListVersions(warehouseId);
    setVersionsLoading(false);
    if (!result.ok) {
      setVersionError(userFacingError(result));
      setVersions([]);
      return;
    }
    setVersions(result.data);
  }, [warehouseId, stableClient]);

  const restoreVersion = useCallback(
    async (versionId: number) => {
      if (!session || !stableClient.floorMapRestoreVersion) return;
      setRestoringVersionId(versionId);
      setVersionError(null);
      const result = await stableClient.floorMapRestoreVersion(versionId, session.token);
      setRestoringVersionId(null);
      if (!result.ok) {
        setVersionError(userFacingError(result));
        return;
      }
      setShowVersionPanel(false);
      if (warehouseId !== null && stableClient.floorMapDraftOverview) {
        const refreshed = await stableClient.floorMapDraftOverview(warehouseId, session.token);
        if (refreshed.ok) {
          setDraftOverview(refreshed.data);
          setDraftBlocks(new Map());
          setDraftMetadata(new Map());
          historyRef.current.clear();
        }
      }
    },
    [session, stableClient, warehouseId],
  );

  // --- Calibration -------------------------------------------------------

  const openCalibration = useCallback(() => {
    const existing = draftOverview?.layout?.calibration;
    if (existing) {
      setCalPointA(existing.pointA);
      setCalPointB(existing.pointB);
      setCalDistance(existing.realDistanceMeters);
    }
    setCalError(null);
    setShowCalibration(true);
  }, [draftOverview]);

  const onCanvasPick = useCallback(
    (x: number, y: number) => {
      if (calPickTarget === "A") {
        setCalPointA({ x: Math.round(x), y: Math.round(y) });
        setCalPickTarget(null);
      } else if (calPickTarget === "B") {
        setCalPointB({ x: Math.round(x), y: Math.round(y) });
        setCalPickTarget(null);
      }
    },
    [calPickTarget],
  );

  const applyCalibration = useCallback(async () => {
    if (!draftOverview?.layout || !session || !stableClient.floorMapSaveDraft) return;
    setCalSaving(true);
    setCalError(null);
    const payload = buildDraftPayload(draftOverview, draftBlocks, draftMetadata);
    if (!payload) {
      setCalSaving(false);
      return;
    }
    payload.calibration = { pointA: calPointA, pointB: calPointB, realDistanceMeters: calDistance };
    const result = await stableClient.floorMapSaveDraft(draftOverview.layout.id, payload, session.token);
    setCalSaving(false);
    if (!result.ok) {
      setCalError(userFacingError(result));
      return;
    }
    setDraftOverview((prev) => (prev ? { ...prev, layout: result.data } : prev));
    setDraftBlocks(new Map());
    setDraftMetadata(new Map());
    setShowCalibration(false);
  }, [draftOverview, draftBlocks, draftMetadata, session, stableClient, calPointA, calPointB, calDistance]);

  const clearCalibration = useCallback(async () => {
    if (!draftOverview?.layout || !session || !stableClient.floorMapSaveDraft) return;
    setCalSaving(true);
    setCalError(null);
    const payload = buildDraftPayload(draftOverview, draftBlocks, draftMetadata);
    if (!payload) {
      setCalSaving(false);
      return;
    }
    payload.calibration = null;
    payload.unitsPerMeter = null;
    const result = await stableClient.floorMapSaveDraft(draftOverview.layout.id, payload, session.token);
    setCalSaving(false);
    if (!result.ok) {
      setCalError(userFacingError(result));
      return;
    }
    setDraftOverview((prev) => (prev ? { ...prev, layout: result.data } : prev));
    setDraftBlocks(new Map());
    setDraftMetadata(new Map());
    setShowCalibration(false);
  }, [draftOverview, draftBlocks, draftMetadata, session, stableClient]);

  // --- Export / Diff / Batch / Layers (Stage 17.3) ---------------------------

  const openDraftPublishedDiff = useCallback(async () => {
    if (warehouseId === null || !stableClient.floorMapDiffDraftPublished) return;
    setError(null);
    const result = await stableClient.floorMapDiffDraftPublished(warehouseId);
    if (!result.ok) {
      setError(userFacingError(result));
      return;
    }
    setDiffResult(result.data);
    setShowDiffViewer(true);
  }, [warehouseId, stableClient]);

  const openVersionCompare = useCallback(
    async (refA: DiffRef, refB: DiffRef) => {
      if (!stableClient.floorMapDiffVersions) return;
      setVersionError(null);
      const result = await stableClient.floorMapDiffVersions(refA, refB);
      if (!result.ok) {
        setVersionError(userFacingError(result));
        return;
      }
      setDiffResult(result.data);
      setShowDiffViewer(true);
      setShowVersionPanel(false);
    },
    [stableClient],
  );

  const focusDiffBlock = useCallback(
    (blockId: number) => {
      const rack = activeOverview?.racks.find((r) => r.block.id === blockId);
      if (!rack) return;
      setSelectedRackBlockId(blockId);
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect) {
        viewportApi.focusRect(rackBoundingBox(rack), rect.width, rect.height);
      }
      setShowDiffViewer(false);
    },
    [activeOverview, viewportApi],
  );

  const applyBatchResults = useCallback(
    (results: BatchEditResult[]) => {
      if (!draftOverview || results.length === 0) return;
      pushHistory();
      const allBlocks = [...draftOverview.racks.map((r) => r.block), ...draftOverview.otherBlocks];
      setDraftBlocks((prev) => {
        const next = new Map(prev);
        for (const result of results) {
          const block = allBlocks.find((b) => b.id === result.id);
          if (!block) continue;
          const existing = prev.get(result.id);
          next.set(result.id, {
            x: result.x,
            y: result.y,
            width: result.width,
            height: result.height,
            rotation: result.rotation,
            isLocked: existing?.isLocked ?? block.isLocked,
          });
        }
        return next;
      });
    },
    [draftOverview, pushHistory],
  );

  const batchBlocks = useMemo<BatchEditableBlock[]>(() => {
    if (!draftOverview || multiSelectIds.size < 2) return [];
    const allBlocks = [...draftOverview.racks.map((r) => r.block), ...draftOverview.otherBlocks];
    const result: BatchEditableBlock[] = [];
    for (const id of multiSelectIds) {
      const block = allBlocks.find((b) => b.id === id);
      if (!block) continue;
      const override = draftBlocks.get(id);
      const item: BatchEditableBlock = {
        id,
        x: override?.x ?? block.x,
        y: override?.y ?? block.y,
        width: override?.width ?? block.width,
        height: override?.height ?? block.height,
        rotation: override?.rotation ?? block.rotation,
      };
      if (block.metadata != null) item.metadata = block.metadata;
      result.push(item);
    }
    return result;
  }, [draftOverview, multiSelectIds, draftBlocks]);

  const loadStocktakeLayer = useCallback(async () => {
    if (warehouseId === null || !stableClient.floorMapLayerStocktake) {
      setStocktakeLayer(null);
      return;
    }
    const result = await stableClient.floorMapLayerStocktake(warehouseId);
    if (!result.ok) {
      setError(userFacingError(result));
      setStocktakeLayer(null);
      return;
    }
    setStocktakeLayer(result.data);
  }, [warehouseId, stableClient]);

  const toggleLayerMode = useCallback(() => {
    setLayerMode((prev) => {
      const next = prev === "occupancy" ? "stocktake" : "occupancy";
      if (next === "stocktake") void loadStocktakeLayer();
      return next;
    });
  }, [loadStocktakeLayer]);

  const stocktakeSideList = useMemo(() => {
    if (layerMode !== "stocktake" || !stocktakeLayer) return [];
    return stocktakeLayer.cells.filter((c) => c.status === "counting" || c.status === "diff" || c.status === "review");
  }, [layerMode, stocktakeLayer]);

  const onBackgroundLayoutUpdated = useCallback((layout: FloorMapLayout) => {
    setDraftOverview((prev) => (prev ? { ...prev, layout } : prev));
  }, []);

  const stats = activeOverview?.stats;
  const backgroundView: FloorMapBackgroundView | null = useMemo(() => {
    const layout = activeOverview?.layout;
    if (!layout || layout.backgroundId === null || !backgroundDataUrl) return null;
    return {
      dataUrl: backgroundDataUrl,
      x: layout.backgroundX,
      y: layout.backgroundY,
      width: layout.backgroundWidth ?? layout.canvasWidth,
      height: layout.backgroundHeight ?? layout.canvasHeight,
      rotation: layout.backgroundRotation,
      opacity: layout.backgroundOpacity,
      visible: layout.backgroundVisible,
    };
  }, [activeOverview, backgroundDataUrl]);

  return (
    <div className="floor-map-page">
      <header className="floor-toolbar">
        <div className="floor-toolbar__row floor-toolbar__row--primary">
          <label>
            {t("floorMap.warehouse")}
            <select
              value={warehouseId ?? ""}
              onChange={(e) => e.target.value && onWarehouseChange(Number(e.target.value))}
              disabled={warehouses.length === 0}
            >
              {warehouses.length === 0 ? (
                <option value="">{t("floorMap.noWarehouse")}</option>
              ) : (
                warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {w.name}
                  </option>
                ))
              )}
            </select>
          </label>

          <div className="floor-toolbar__search">
            <input
              type="text"
              value={search.query}
              onChange={(e) => search.setQuery(e.target.value)}
              placeholder={t("floorMap.search.placeholder")}
              aria-label={t("floorMap.search.placeholder")}
            />
            {search.query !== "" ? (
              <button type="button" className="floor-toolbar__btn--ghost" onClick={search.clear}>
                {t("floorMap.search.clear")}
              </button>
            ) : null}
          </div>
        </div>

        <div className="floor-toolbar__row floor-toolbar__row--actions">
          <div className="floor-toolbar__group" role="group" aria-label={t("floorMap.refresh")}>
            <button type="button" onClick={() => void loadOverview()}>
              {t("floorMap.refresh")}
            </button>
            <button type="button" onClick={() => setGenerateOpen(true)} disabled={warehouseId === null}>
              {t("floorMap.generate")}
            </button>
            <button
              type="button"
              onClick={() => setShowExportDialog(true)}
              disabled={!activeOverview?.layout}
            >
              {t("floorMap.exportFullMap")}
            </button>
            <button
              type="button"
              onClick={() => void openDraftPublishedDiff()}
              disabled={warehouseId === null}
            >
              {t("floorMap.versionDiff")}
            </button>
            <button type="button" onClick={toggleLayerMode} disabled={warehouseId === null}>
              {layerMode === "stocktake" ? t("floorMap.layers.occupancy") : t("floorMap.stocktakeLayer")}
            </button>
          </div>

          <div className="floor-toolbar__group floor-toolbar__group--edit" role="group">
            {editMode ? (
              <>
                <button type="button" onClick={() => void saveDraft()} disabled={editSaving || !dirty}>
                  {editSaving ? t("floorMap.editMode.saving") : t("floorMap.saveEdits")}
                </button>
                <button type="button" onClick={() => void openPublishFlow()} disabled={editSaving}>
                  {t("floorMap.editMode.publish")}
                </button>
                <button type="button" onClick={() => void openVersionPanel()}>
                  {t("floorMap.versions.title")}
                </button>
                <button type="button" onClick={openCalibration}>
                  {t("floorMap.calibration.title")}
                </button>
                <button type="button" className="floor-toolbar__btn--ghost" onClick={undo} disabled={!canUndo}>
                  {t("floorMap.editMode.undo")}
                </button>
                <button type="button" className="floor-toolbar__btn--ghost" onClick={redo} disabled={!canRedo}>
                  {t("floorMap.editMode.redo")}
                </button>
                <button type="button" className="floor-toolbar__btn--ghost" onClick={cancelEdit} disabled={editSaving}>
                  {t("floorMap.cancelEdits")}
                </button>
                {dirty ? <span className="floor-dirty-badge">{t("floorMap.editMode.unsavedChanges")}</span> : null}
              </>
            ) : (
              <button type="button" onClick={startEdit} disabled={!overview?.layout || editLoading}>
                {editLoading ? t("floorMap.editMode.loading") : t("floorMap.edit")}
              </button>
            )}
          </div>

          <div className="floor-toolbar__group floor-toolbar__group--view" role="group">
            <button type="button" className="floor-toolbar__btn--ghost" onClick={onFit} disabled={!activeOverview?.layout}>
              {t("floorMap.fit")}
            </button>
            <button type="button" className="floor-toolbar__btn--ghost" onClick={viewportApi.reset}>
              {t("floorMap.resetView")}
            </button>
            <button type="button" className="floor-toolbar__btn--ghost" onClick={onZoomIn}>
              {t("floorMap.zoomIn")}
            </button>
            <button type="button" className="floor-toolbar__btn--ghost" onClick={onZoomOut}>
              {t("floorMap.zoomOut")}
            </button>
          </div>
        </div>

        {editMode && draftOverview?.layout ? (
          <WarehouseFloorMapBackgroundToolbar
            warehouseId={warehouseId ?? 0}
            client={stableClient}
            layout={draftOverview.layout}
            sessionToken={session?.token ?? ""}
            onLayoutUpdated={onBackgroundLayoutUpdated}
            t={t}
          />
        ) : null}

        {editMode && batchBlocks.length >= 2 ? (
          <WarehouseFloorMapBatchToolbar
            blocks={batchBlocks}
            client={stableClient}
            onApply={applyBatchResults}
            t={t}
          />
        ) : null}

        {search.results.length > 0 ? (
          <ul className="floor-search-results" aria-label={t("floorMap.search.resultsAria")}>
            {search.results.map((r) => (
              <li key={`${r.matchKind}-${r.locationId}-${r.productId ?? ""}`}>
                <button
                  type="button"
                  onClick={() => {
                    const rack = overview?.racks.find((rk) => rk.aisle === r.aisle && rk.zone === r.zone);
                    if (rack) void openRackDetail(rack);
                    void openLocationDetail(r.locationId);
                  }}
                >
                  {r.locationCode}
                  {r.reference ? ` · ${r.reference}` : ""}
                  {r.productName ? ` · ${r.productName}` : ""}
                </button>
              </li>
            ))}
          </ul>
        ) : search.query.trim() !== "" && !search.loading ? (
          <p className="floor-search-empty">{t("floorMap.search.noMatch")}</p>
        ) : null}
        {search.error ? (
          <p className="floor-search-empty" role="alert">
            {search.error}
          </p>
        ) : null}

        {stats ? (
          <WarehouseFloorMapStatsCards stats={stats} activeFilter={statusFilter} onToggleFilter={toggleStatusFilter} t={t} />
        ) : null}
      </header>

      {editMode ? <p className="floor-edit-hint">{t("floorMap.editMode.hint")}</p> : null}
      {editError ? (
        <div className="floor-error" role="alert">
          {editError}
        </div>
      ) : null}
      {error ? (
        <div className="floor-error" role="alert">
          {error}
        </div>
      ) : null}

      <div className="floor-body">
        <nav className="floor-aisle-nav" aria-label={t("floorMap.aisleNav.title")}>
          <h3>{t("floorMap.aisleNav.title")}</h3>
          <ul>
            {aisleGroups.map((group) => (
              <li key={group.aisle}>
                <button
                  type="button"
                  className={
                    focusedAisle === group.aisle ? "is-active" : undefined
                  }
                  aria-pressed={focusedAisle === group.aisle}
                  onClick={() => focusAisle(group.aisle)}
                >
                  {group.aisle}
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <section className="floor-main" aria-label={t("floorMap.title")}>
          {loading || (editMode && editLoading) ? (
            <div className="floor-empty" role="status">
              {t("common.loading")}
            </div>
          ) : !activeOverview?.layout ? (
            <div className="floor-empty" role="status">
              {t("floorMap.noLayout")}
            </div>
          ) : (
            <>
              <WarehouseFloorMapCanvas
                overview={activeOverview}
                viewport={viewportApi.viewport}
                containerRef={containerRef}
                onWheelZoom={viewportApi.zoomAtPoint}
                onPanStart={viewportApi.startPan}
                onPanMove={viewportApi.panTo}
                onPanEnd={viewportApi.endPan}
                selectedLocationId={selectedLocationId}
                highlightedLocationIds={highlightedLocationIds}
                selectedRackBlockId={selectedRackBlockId}
                multiSelectedRackBlockIds={multiSelectIds}
                statusFilter={statusFilter}
                focusedAisle={focusedAisle}
                editable={editMode}
                draftBlocks={draftBlocks}
                background={backgroundView}
                pickMode={calPickTarget !== null}
                onCanvasPick={onCanvasPick}
                onSelectCell={(id) => void openLocationDetail(id)}
                onSelectRack={onSelectRack}
                onDragStart={onDragStart}
                onDragBlock={onDragBlock}
                onDragEnd={onDragEnd}
                t={t}
              />
              <WarehouseFloorMapLegend t={t} />
              {activeOverview.layout.unitsPerMeter ? (
                <WarehouseFloorMapScaleBar unitsPerMeter={activeOverview.layout.unitsPerMeter} scale={viewportApi.viewport.scale} t={t} />
              ) : null}
              {viewportApi.viewport.scale < 0.5 ? (
                <p className="floor-lod-hint">{t("floorMap.lod.hintLow")}</p>
              ) : null}
              {editMode && selectedRackBlockId !== null ? (
                <div className="floor-edit-controls">
                  <button type="button" onClick={rotateSelected}>
                    {t("floorMap.editMode.rotate")}
                  </button>
                  <button type="button" onClick={toggleLockSelected}>
                    {draftBlocks.get(selectedRackBlockId)?.isLocked
                      ? t("floorMap.editMode.unlock")
                      : t("floorMap.editMode.lock")}
                  </button>
                </div>
              ) : null}
            </>
          )}
        </section>

        <aside className="floor-detail" aria-label={t("floorMap.rack.cellsAria")}>
          {layerMode === "stocktake" && stocktakeSideList.length > 0 ? (
            <div className="floor-stocktake-layer">
              <h3>{t("floorMap.stocktakeLayer")}</h3>
              <ul className="floor-stocktake-layer__list">
                {stocktakeSideList.map((cell) => (
                  <li key={cell.locationId}>
                    <button type="button" onClick={() => void openLocationDetail(cell.locationId)}>
                      #{cell.locationId} · {t(`floorMap.layers.stocktakeStatus.${cell.status}`)}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {editMode && selectedRack && multiSelectIds.size <= 1 ? (
            <WarehouseFloorMapRackPropertiesPanel
              rack={selectedRack}
              override={draftBlocks.get(selectedRack.block.id) ?? null}
              metadata={draftMetadata.get(selectedRack.block.id) ?? (selectedRack.block.metadata as RackBlockMetadata | null)}
              onChangeGeometry={onChangeSelectedGeometry}
              onChangeMetadata={onChangeSelectedMetadata}
              t={t}
            />
          ) : detailMode === "rack" ? (
            rackDetailLoading ? (
              <p>{t("common.loading")}</p>
            ) : rackDetail ? (
              <>
                <div className="floor-detail__header">
                  <h2>{t("floorMap.rack.title", { code: `${rackDetail.aisle}-${rackDetail.zone}` })}</h2>
                  <button type="button" onClick={() => setDetailMode("none")}>
                    {t("floorMap.rack.close")}
                  </button>
                </div>
                <WarehouseMapGrid
                  view={rackDetail}
                  selectedLocationId={selectedLocationId}
                  highlightedLocationId={null}
                  onSelectLocation={(id) => void openLocationDetail(id)}
                  t={t}
                />
              </>
            ) : null
          ) : detailMode === "location" ? (
            <LocationDetailPanel detail={locationDetail} loading={locationDetailLoading} t={t} />
          ) : (
            <LocationDetailPanel detail={null} loading={false} t={t} />
          )}
        </aside>
      </div>

      {generateOpen && warehouseId !== null ? (
        <WarehouseFloorMapGenerateDialog
          warehouseId={warehouseId}
          client={stableClient}
          onClose={() => setGenerateOpen(false)}
          onSaved={() => {
            setGenerateOpen(false);
            void loadOverview();
          }}
          t={t}
        />
      ) : null}

      {pinDialogMode ? (
        <WarehouseFloorMapPinDialog
          mode={pinDialogMode}
          client={stableClient}
          onClose={() => setPinDialogMode(null)}
          onSuccess={onPinSuccess}
          t={t}
        />
      ) : null}

      {showValidationModal ? (
        <WarehouseFloorMapValidationModal
          issues={validationIssues}
          publishing={publishing}
          publishError={publishError}
          diffSummary={publishDiffSummary}
          highRisk={publishHighRisk}
          onPublish={() => void confirmPublish()}
          onClose={() => setShowValidationModal(false)}
          t={t}
        />
      ) : null}

      {showVersionPanel ? (
        <WarehouseFloorMapVersionPanel
          versions={versions}
          loading={versionsLoading}
          restoringId={restoringVersionId}
          error={versionError}
          publishedLayoutId={overview?.layout?.id ?? null}
          onRestore={(id) => void restoreVersion(id)}
          onCompare={(refA, refB) => void openVersionCompare(refA, refB)}
          onClose={() => setShowVersionPanel(false)}
          t={t}
        />
      ) : null}

      {showDiffViewer && diffResult ? (
        <WarehouseFloorMapDiffViewer
          diff={diffResult}
          client={stableClient}
          onFocusBlock={focusDiffBlock}
          onClose={() => {
            setShowDiffViewer(false);
            setDiffResult(null);
          }}
          t={t}
        />
      ) : null}

      {showExportDialog && warehouseId !== null ? (
        <WarehouseFloorMapExportDialog
          warehouseId={warehouseId}
          source={editMode ? "DRAFT" : "PUBLISHED"}
          client={stableClient}
          onClose={() => setShowExportDialog(false)}
          t={t}
        />
      ) : null}

      {showCalibration ? (
        <WarehouseFloorMapCalibrationDialog
          pointA={calPointA}
          pointB={calPointB}
          realDistanceMeters={calDistance}
          pickTarget={calPickTarget}
          onSetPickTarget={setCalPickTarget}
          onChangePointA={setCalPointA}
          onChangePointB={setCalPointB}
          onChangeDistance={setCalDistance}
          onApply={() => void applyCalibration()}
          onClear={() => void clearCalibration()}
          onClose={() => {
            setShowCalibration(false);
            setCalPickTarget(null);
          }}
          saving={calSaving}
          error={calError}
          t={t}
        />
      ) : null}
    </div>
  );
}
