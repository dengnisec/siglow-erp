import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import type { LocationStatus, LocationStructureKind } from "../db/types.js";
import type { ShelfTemplate } from "../db/repositories/ShelfTemplateRepository.js";
import type { GenerateLocationsInput } from "../services/locationGenerationTypes.js";
import type {
  LayoutClearAssociationsResult,
  LayoutGeneratePreview,
  LayoutLocationRow,
  LayoutPreviewResult,
  LayoutStructure,
  LayoutStructureByIdsInput,
  LayoutStructureRangeInput,
  LayoutWarehouseSummary,
} from "../services/layout/layoutTypes.js";
import type { WarehouseMapLocationDetail } from "../services/warehouseMapTypes.js";
import { LocationDetailPanel } from "./LocationDetailPanel";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient";

interface WarehouseDesignerPageProps {
  client?: WarehouseMapClient;
}

type PendingKind =
  | "generate"
  | "status"
  | "structure"
  | "deleteLocations"
  | "clearAssociations"
  | "renameAisle"
  | "deleteAisle"
  | "deleteWarehouse";

interface PendingAction {
  kind: PendingKind;
  title: string;
  preview: LayoutPreviewResult;
  generateExtra?: {
    plannedCount: number;
    willCreate: number;
    willSkip: number;
    sampleCodes: string[];
  };
  onCommit: () => Promise<void>;
}

const STATUS_VALUES: LocationStatus[] = ["active", "inactive", "blocked"];
const STRUCTURE_VALUES: LocationStructureKind[] = [
  "none",
  "pillar",
  "passage",
];

function emitLayoutChanged(): void {
  window.dispatchEvent(new CustomEvent("wms-layout-changed"));
}

export function WarehouseDesignerPage({ client }: WarehouseDesignerPageProps) {
  const { t } = useTranslation();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [warehouses, setWarehouses] = useState<LayoutWarehouseSummary[]>([]);
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [structure, setStructure] = useState<LayoutStructure | null>(null);
  const [selectedAisle, setSelectedAisle] = useState<string | null>(null);

  const [newWarehouseCode, setNewWarehouseCode] = useState("");
  const [newWarehouseName, setNewWarehouseName] = useState("");

  const [newAisleCode, setNewAisleCode] = useState("");

  const [renameAisleFrom, setRenameAisleFrom] = useState<string | null>(null);
  const [renameAisleTo, setRenameAisleTo] = useState("");

  const [selectedLocationIds, setSelectedLocationIds] = useState<
    Set<number>
  >(new Set());
  const [batchStatus, setBatchStatus] = useState<LocationStatus>("active");

  const [genAisleStart, setGenAisleStart] = useState("");
  const [genAisleEnd, setGenAisleEnd] = useState("");
  const [genZoneStart, setGenZoneStart] = useState(1);
  const [genZoneEnd, setGenZoneEnd] = useState(1);
  const [genLevelStart, setGenLevelStart] = useState(1);
  const [genLevelEnd, setGenLevelEnd] = useState(1);
  const [genPositionStart, setGenPositionStart] = useState(1);
  const [genPositionEnd, setGenPositionEnd] = useState(1);
  const [genStatus, setGenStatus] = useState<LocationStatus>("active");

  const [structKind, setStructKind] =
    useState<LocationStructureKind>("pillar");
  const [structAisleStart, setStructAisleStart] = useState("");
  const [structAisleEnd, setStructAisleEnd] = useState("");
  const [structZoneStart, setStructZoneStart] = useState(1);
  const [structZoneEnd, setStructZoneEnd] = useState(1);
  const [structLevelStart, setStructLevelStart] = useState(1);
  const [structLevelEnd, setStructLevelEnd] = useState(1);
  const [structPositionStart, setStructPositionStart] = useState(1);
  const [structPositionEnd, setStructPositionEnd] = useState(1);

  const [templates, setTemplates] = useState<ShelfTemplate[]>([]);
  const [newTemplateName, setNewTemplateName] = useState("");

  const [pendingAction, setPendingAction] = useState<PendingAction | null>(
    null,
  );

  const [detailLocationId, setDetailLocationId] = useState<number | null>(
    null,
  );
  const [detail, setDetail] = useState<WarehouseMapLocationDetail | null>(
    null,
  );
  const [detailLoading, setDetailLoading] = useState(false);

  const loadWarehouses = useCallback(async () => {
    setError(null);
    try {
      const res = await api.layoutListWarehouses?.();
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      const data = res.data as LayoutWarehouseSummary[];
      setWarehouses(data);
      setWarehouseId((prev) => {
        if (prev && data.some((w) => w.id === prev)) return prev;
        return data[0]?.id ?? null;
      });
    } catch {
      setError(t("layout.errors.electronRequired"));
    }
  }, [api, t]);

  const loadStructure = useCallback(async () => {
    if (warehouseId === null) {
      setStructure(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.layoutGetStructure?.({
        warehouseId,
        aisle: selectedAisle ?? undefined,
      });
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        setStructure(null);
        return;
      }
      setStructure(res.data as LayoutStructure);
      setSelectedLocationIds(new Set());
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, warehouseId, selectedAisle, t]);

  const loadTemplates = useCallback(async () => {
    try {
      const res = await api.layoutListTemplates?.();
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      setTemplates(res.data as ShelfTemplate[]);
    } catch {
      setError(t("layout.errors.electronRequired"));
    }
  }, [api, t]);

  useEffect(() => {
    void loadWarehouses();
    void loadTemplates();
  }, [loadWarehouses, loadTemplates]);

  useEffect(() => {
    void loadStructure();
  }, [loadStructure]);

  useEffect(() => {
    setDetail(null);
    setDetailLocationId(null);
  }, [warehouseId, selectedAisle]);

  useEffect(() => {
    if (!selectedAisle) return;
    setStructAisleStart((prev) => prev.trim() || selectedAisle);
    setStructAisleEnd((prev) => prev.trim() || selectedAisle);
    setGenAisleStart((prev) => prev.trim() || selectedAisle);
    setGenAisleEnd((prev) => prev.trim() || selectedAisle);
  }, [selectedAisle]);

  const openLocationDetail = useCallback(
    async (locationId: number) => {
      setDetailLocationId(locationId);
      setDetailLoading(true);
      setError(null);
      try {
        const res = await api.getLocationDetail(locationId);
        if (!res.ok) {
          setError(userFacingError(res) || res.error.message);
          setDetail(null);
          return;
        }
        setDetail(res.data);
      } catch {
        setError(t("layout.errors.electronRequired"));
        setDetail(null);
      } finally {
        setDetailLoading(false);
      }
    },
    [api, t],
  );

  useEffect(() => {
    const onInventoryChanged = () => {
      if (detailLocationId !== null) {
        void openLocationDetail(detailLocationId);
      }
    };
    window.addEventListener("wms-inventory-changed", onInventoryChanged);
    return () => {
      window.removeEventListener("wms-inventory-changed", onInventoryChanged);
    };
  }, [detailLocationId, openLocationDetail]);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadWarehouses(), loadStructure()]);
  }, [loadWarehouses, loadStructure]);

  const onCreateWarehouse = useCallback(async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.layoutCreateWarehouse?.({
        code: newWarehouseCode,
        name: newWarehouseName,
      });
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      const created = res.data as LayoutWarehouseSummary;
      setNewWarehouseCode("");
      setNewWarehouseName("");
      setNotice(t("layout.createWarehouse.created", { code: created.code }));
      await loadWarehouses();
      setWarehouseId(created.id);
      emitLayoutChanged();
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, newWarehouseCode, newWarehouseName, loadWarehouses, t]);

  const onCreateAisle = useCallback(async () => {
    if (warehouseId === null) {
      setError(t("layout.errors.selectWarehouseFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.layoutCreateAisle?.({
        warehouseId,
        aisle: newAisleCode,
      });
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      setNotice(t("layout.tree.added", { aisle: newAisleCode.toUpperCase() }));
      setNewAisleCode("");
      await refreshAll();
      emitLayoutChanged();
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, warehouseId, newAisleCode, refreshAll, t]);

  const onMoveAisle = useCallback(
    async (aisle: string, direction: -1 | 1) => {
      if (warehouseId === null || !structure) return;
      const order = structure.aisles.map((a) => a.aisle);
      const idx = order.indexOf(aisle);
      const swapIdx = idx + direction;
      if (idx < 0 || swapIdx < 0 || swapIdx >= order.length) return;
      const current = order[idx];
      const swapped = order[swapIdx];
      if (current === undefined || swapped === undefined) return;
      order[idx] = swapped;
      order[swapIdx] = current;
      setBusy(true);
      setError(null);
      try {
        const res = await api.layoutReorderAisles?.({
          warehouseId,
          aisleOrder: order,
        });
        if (!res) throw new Error("unavailable");
        if (!res.ok) {
          setError(userFacingError(res) || res.error.message);
          return;
        }
        setNotice(t("layout.tree.reordered"));
        await loadStructure();
        emitLayoutChanged();
      } catch {
        setError(t("layout.errors.electronRequired"));
      } finally {
        setBusy(false);
      }
    },
    [api, warehouseId, structure, loadStructure, t],
  );

  const onPreviewRenameAisle = useCallback(async () => {
    if (warehouseId === null || renameAisleFrom === null) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.layoutPreviewRenameAisle?.({
        warehouseId,
        fromAisle: renameAisleFrom,
        toAisle: renameAisleTo,
      });
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      const preview = res.data as LayoutPreviewResult;
      setPendingAction({
        kind: "renameAisle",
        title: t("layout.tree.renameTitle", { aisle: renameAisleFrom }),
        preview,
        onCommit: async () => {
          const commitRes = await api.layoutCommitRenameAisle?.({
            warehouseId,
            fromAisle: renameAisleFrom,
            toAisle: renameAisleTo,
          });
          if (!commitRes || !commitRes.ok) {
            setError(
              commitRes
                ? userFacingError(commitRes) || commitRes.error.message
                : t("layout.errors.electronRequired"),
            );
            return;
          }
          setRenameAisleFrom(null);
          setRenameAisleTo("");
          setPendingAction(null);
          await refreshAll();
          emitLayoutChanged();
        },
      });
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, warehouseId, renameAisleFrom, renameAisleTo, refreshAll, t]);

  const onPreviewDeleteAisle = useCallback(
    async (aisle: string) => {
      if (warehouseId === null) return;
      setBusy(true);
      setError(null);
      try {
        const res = await api.layoutPreviewDeleteAisle?.({
          warehouseId,
          aisle,
        });
        if (!res) throw new Error("unavailable");
        if (!res.ok) {
          setError(userFacingError(res) || res.error.message);
          return;
        }
        const preview = res.data as LayoutPreviewResult;
        setPendingAction({
          kind: "deleteAisle",
          title: t("layout.tree.deletePreview") + ` — ${aisle}`,
          preview,
          onCommit: async () => {
            const commitRes = await api.layoutCommitDeleteAisle?.({
              warehouseId,
              aisle,
            });
            if (!commitRes || !commitRes.ok) {
              setError(
                commitRes
                  ? userFacingError(commitRes) || commitRes.error.message
                  : t("layout.errors.electronRequired"),
              );
              return;
            }
            setPendingAction(null);
            await refreshAll();
            emitLayoutChanged();
          },
        });
      } catch {
        setError(t("layout.errors.electronRequired"));
      } finally {
        setBusy(false);
      }
    },
    [api, warehouseId, refreshAll, t],
  );

  const onPreviewDeleteWarehouse = useCallback(async () => {
    if (warehouseId === null) return;
    const selected = warehouses.find((w) => w.id === warehouseId);
    const code = selected?.code ?? String(warehouseId);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.layoutPreviewDeleteWarehouse?.(warehouseId);
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      const preview = res.data as LayoutPreviewResult;
      const deletingId = warehouseId;
      setPendingAction({
        kind: "deleteWarehouse",
        title: t("layout.deleteWarehouse.previewTitle", { code }),
        preview,
        onCommit: async () => {
          const commitRes = await api.layoutCommitDeleteWarehouse?.(deletingId);
          if (!commitRes || !commitRes.ok) {
            setError(
              commitRes
                ? userFacingError(commitRes) || commitRes.error.message
                : t("layout.errors.electronRequired"),
            );
            return;
          }
          setPendingAction(null);
          setSelectedAisle(null);
          setSelectedLocationIds(new Set());
          setWarehouseId(null);
          setNotice(t("layout.deleteWarehouse.deleted", { code }));
          await loadWarehouses();
          emitLayoutChanged();
        },
      });
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, warehouseId, warehouses, loadWarehouses, t]);

  const applyTemplateToGenerateForm = useCallback((tpl: ShelfTemplate) => {
    setGenLevelStart(1);
    setGenLevelEnd(tpl.levels);
    setGenPositionStart(1);
    setGenPositionEnd(tpl.positions);
    setGenStatus(tpl.default_status);
  }, []);

  const buildGenerateInput = useCallback((): GenerateLocationsInput | null => {
    if (warehouseId === null) return null;
    return {
      warehouseId,
      aisleStart: genAisleStart,
      aisleEnd: genAisleEnd || genAisleStart,
      zoneStart: genZoneStart,
      zoneEnd: genZoneEnd,
      levelStart: genLevelStart,
      levelEnd: genLevelEnd,
      positionStart: genPositionStart,
      positionEnd: genPositionEnd,
      status: genStatus,
    };
  }, [
    warehouseId,
    genAisleStart,
    genAisleEnd,
    genZoneStart,
    genZoneEnd,
    genLevelStart,
    genLevelEnd,
    genPositionStart,
    genPositionEnd,
    genStatus,
  ]);

  const onPreviewGenerate = useCallback(async () => {
    const input = buildGenerateInput();
    if (!input) {
      setError(t("layout.errors.selectWarehouseFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.layoutPreviewGenerate?.(input);
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      const preview = res.data as LayoutGeneratePreview;
      setPendingAction({
        kind: "generate",
        title: t("layout.generate.title"),
        preview,
        generateExtra: {
          plannedCount: preview.plannedCount,
          willCreate: preview.willCreate,
          willSkip: preview.willSkip,
          sampleCodes: preview.sampleCodes,
        },
        onCommit: async () => {
          const commitRes = await api.layoutCommitGenerate?.(input);
          if (!commitRes || !commitRes.ok) {
            setError(
              commitRes
                ? userFacingError(commitRes) || commitRes.error.message
                : t("layout.errors.electronRequired"),
            );
            return;
          }
          const result = commitRes.data as { created: number; skipped: number };
          setPendingAction(null);
          setNotice(
            t("layout.generate.committed", {
              created: result.created,
              skipped: result.skipped,
            }),
          );
          await refreshAll();
          emitLayoutChanged();
        },
      });
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, buildGenerateInput, refreshAll, t]);

  const toggleLocationSelected = useCallback((id: number) => {
    setSelectedLocationIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleSelectAllLocations = useCallback(() => {
    if (!structure) return;
    setSelectedLocationIds((prev) => {
      if (prev.size === structure.locations.length) return new Set();
      return new Set(structure.locations.map((l) => l.id));
    });
  }, [structure]);

  const onPreviewBatchStatus = useCallback(async () => {
    if (warehouseId === null) return;
    if (selectedLocationIds.size === 0) {
      setError(t("layout.table.selectLocationsFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const locationIds = [...selectedLocationIds];
      const res = await api.layoutPreviewStatus?.({
        warehouseId,
        locationIds,
        status: batchStatus,
      });
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      const preview = res.data as LayoutPreviewResult;
      setPendingAction({
        kind: "status",
        title: t("layout.table.previewStatus"),
        preview,
        onCommit: async () => {
          const commitRes = await api.layoutCommitStatus?.({
            warehouseId,
            locationIds,
            status: batchStatus,
          });
          if (!commitRes || !commitRes.ok) {
            setError(
              commitRes
                ? userFacingError(commitRes) || commitRes.error.message
                : t("layout.errors.electronRequired"),
            );
            return;
          }
          setPendingAction(null);
          await refreshAll();
          emitLayoutChanged();
        },
      });
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, warehouseId, selectedLocationIds, batchStatus, refreshAll, t]);

  const onPreviewDeleteLocations = useCallback(async () => {
    if (warehouseId === null) return;
    if (selectedLocationIds.size === 0) {
      setError(t("layout.table.selectLocationsFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const locationIds = [...selectedLocationIds];
      const res = await api.layoutPreviewDeleteLocations?.({
        warehouseId,
        locationIds,
      });
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      const preview = res.data as LayoutPreviewResult;
      setPendingAction({
        kind: "deleteLocations",
        title: t("layout.table.deleteSelected"),
        preview,
        onCommit: async () => {
          const commitRes = await api.layoutCommitDeleteLocations?.({
            warehouseId,
            locationIds,
          });
          if (!commitRes || !commitRes.ok) {
            setError(
              commitRes
                ? userFacingError(commitRes) || commitRes.error.message
                : t("layout.errors.electronRequired"),
            );
            return;
          }
          setPendingAction(null);
          await refreshAll();
          emitLayoutChanged();
        },
      });
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, warehouseId, selectedLocationIds, refreshAll, t]);

  const onPreviewClearAssociations = useCallback(async () => {
    if (warehouseId === null) return;
    if (selectedLocationIds.size === 0) {
      setError(t("layout.table.selectLocationsFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const locationIds = [...selectedLocationIds];
      const res = await api.layoutPreviewClearAssociations?.({
        warehouseId,
        locationIds,
      });
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      const preview = res.data as LayoutPreviewResult;
      setPendingAction({
        kind: "clearAssociations",
        title: t("layout.table.clearAssociations"),
        preview,
        onCommit: async () => {
          const commitRes = await api.layoutCommitClearAssociations?.({
            warehouseId,
            locationIds,
          });
          if (!commitRes || !commitRes.ok) {
            setError(
              commitRes
                ? userFacingError(commitRes) || commitRes.error.message
                : t("layout.errors.electronRequired"),
            );
            return;
          }
          const result = commitRes.data as LayoutClearAssociationsResult;
          setPendingAction(null);
          setSelectedLocationIds(new Set());
          setNotice(
            t("layout.table.clearAssociationsDone", {
              associations: result.associationsRemoved,
              qty: result.quantityCleared,
            }),
          );
          if (
            detailLocationId !== null &&
            locationIds.includes(detailLocationId)
          ) {
            await openLocationDetail(detailLocationId);
          }
          await refreshAll();
          emitLayoutChanged();
        },
      });
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [
    api,
    warehouseId,
    selectedLocationIds,
    detailLocationId,
    openLocationDetail,
    refreshAll,
    t,
  ]);

  const onPreviewStructureByIds = useCallback(
    async (
      kind: LocationStructureKind,
      locationIds: number[],
      expandPillarLevels?: boolean,
    ) => {
      if (warehouseId === null) return;
      if (locationIds.length === 0) {
        setError(t("layout.table.selectLocationsFirst"));
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const input: LayoutStructureByIdsInput = {
          warehouseId,
          kind,
          locationIds,
          ...(expandPillarLevels === false
            ? { expandPillarLevels: false }
            : {}),
        };
        const res = await api.layoutPreviewStructureIds?.(input);
        if (!res) throw new Error("unavailable");
        if (!res.ok) {
          setError(userFacingError(res) || res.error.message);
          return;
        }
        const preview = res.data as LayoutPreviewResult;
        setPendingAction({
          kind: "structure",
          title: t("layout.structure.previewTitle"),
          preview,
          onCommit: async () => {
            const commitRes = await api.layoutCommitStructureIds?.(input);
            if (!commitRes || !commitRes.ok) {
              setError(
                commitRes
                  ? userFacingError(commitRes) || commitRes.error.message
                  : t("layout.errors.electronRequired"),
              );
              return;
            }
            const updated =
              (commitRes.data as { updated?: number } | undefined)?.updated ??
              0;
            setPendingAction(null);
            setNotice(t("layout.structure.committed", { count: updated }));
            await refreshAll();
            emitLayoutChanged();
          },
        });
      } catch {
        setError(t("layout.errors.electronRequired"));
      } finally {
        setBusy(false);
      }
    },
    [api, warehouseId, refreshAll, t],
  );

  const onPreviewStructureSelected = useCallback(
    (kind: LocationStructureKind) => {
      void onPreviewStructureByIds(kind, [...selectedLocationIds]);
    },
    [onPreviewStructureByIds, selectedLocationIds],
  );

  const onFineTuneStructure = useCallback(
    (locationId: number, kind: LocationStructureKind) => {
      void onPreviewStructureByIds(
        kind,
        [locationId],
        kind === "pillar" ? true : false,
      );
    },
    [onPreviewStructureByIds],
  );

  const buildStructureRangeInput =
    useCallback((): LayoutStructureRangeInput | null => {
      if (warehouseId === null) return null;
      return {
        warehouseId,
        kind: structKind,
        aisleStart: structAisleStart,
        aisleEnd: structAisleEnd || structAisleStart,
        zoneStart: structZoneStart,
        zoneEnd: structZoneEnd,
        levelStart: structLevelStart,
        levelEnd: structLevelEnd,
        positionStart: structPositionStart,
        positionEnd: structPositionEnd,
      };
    }, [
      warehouseId,
      structKind,
      structAisleStart,
      structAisleEnd,
      structZoneStart,
      structZoneEnd,
      structLevelStart,
      structLevelEnd,
      structPositionStart,
      structPositionEnd,
    ]);

  const onPreviewStructureRange = useCallback(async () => {
    const input = buildStructureRangeInput();
    if (!input) {
      setError(t("layout.errors.selectWarehouseFirst"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.layoutPreviewStructureRange?.(input);
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      const preview = res.data as LayoutPreviewResult;
      setPendingAction({
        kind: "structure",
        title: t("layout.structure.previewTitle"),
        preview,
        onCommit: async () => {
          const commitRes = await api.layoutCommitStructureRange?.(input);
          if (!commitRes || !commitRes.ok) {
            setError(
              commitRes
                ? userFacingError(commitRes) || commitRes.error.message
                : t("layout.errors.electronRequired"),
            );
            return;
          }
          const updated =
            (commitRes.data as { updated?: number } | undefined)?.updated ?? 0;
          setPendingAction(null);
          setNotice(t("layout.structure.committed", { count: updated }));
          await refreshAll();
          emitLayoutChanged();
        },
      });
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, buildStructureRangeInput, refreshAll, t]);

  const onCommitPending = useCallback(async () => {
    if (!pendingAction) return;
    setBusy(true);
    setError(null);
    try {
      await pendingAction.onCommit();
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [pendingAction, t]);

  const onSaveTemplate = useCallback(async () => {
    if (!newTemplateName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.layoutSaveTemplate?.({
        name: newTemplateName,
        levels: genLevelEnd - genLevelStart + 1,
        positions: genPositionEnd - genPositionStart + 1,
        defaultStatus: genStatus,
      });
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      setNotice(t("layout.templates.saved"));
      setNewTemplateName("");
      await loadTemplates();
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [
    api,
    newTemplateName,
    genLevelStart,
    genLevelEnd,
    genPositionStart,
    genPositionEnd,
    genStatus,
    loadTemplates,
    t,
  ]);

  const onDeleteTemplate = useCallback(
    async (id: number) => {
      setBusy(true);
      setError(null);
      try {
        const res = await api.layoutDeleteTemplate?.(id);
        if (!res) throw new Error("unavailable");
        if (!res.ok) {
          setError(userFacingError(res) || res.error.message);
          return;
        }
        setNotice(t("layout.templates.deleted"));
        await loadTemplates();
      } catch {
        setError(t("layout.errors.electronRequired"));
      } finally {
        setBusy(false);
      }
    },
    [api, loadTemplates, t],
  );

  const onExportCsv = useCallback(async () => {
    if (warehouseId === null) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.layoutExportCsv?.({ warehouseId });
      if (!res) throw new Error("unavailable");
      if (!res.ok) {
        setError(userFacingError(res) || res.error.message);
        return;
      }
      const data = res.data as { cancelled: boolean };
      if (!data.cancelled) setNotice(t("layout.toolbar.exportDone"));
    } catch {
      setError(t("layout.errors.electronRequired"));
    } finally {
      setBusy(false);
    }
  }, [api, warehouseId, t]);

  const statusLabel = useCallback(
    (status: LocationStatus) => t(`layout.status.${status}`),
    [t],
  );

  const structureLabel = useCallback(
    (kind: LocationStructureKind) => t(`layout.structure.kinds.${kind}`),
    [t],
  );

  const locations: LayoutLocationRow[] = structure?.locations ?? [];

  return (
    <div className="layout-page">
      <header className="layout-toolbar">
        <label>
          {t("layout.toolbar.warehouseLabel")}
          <select
            value={warehouseId ?? ""}
            onChange={(e) =>
              setWarehouseId(e.target.value ? Number(e.target.value) : null)
            }
            disabled={busy || warehouses.length === 0}
          >
            {warehouses.length === 0 ? (
              <option value="">{t("layout.toolbar.noWarehouse")}</option>
            ) : (
              warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name}
                </option>
              ))
            )}
          </select>
        </label>
        <button type="button" disabled={busy} onClick={() => void loadStructure()}>
          {t("layout.toolbar.refresh")}
        </button>
        <button
          type="button"
          disabled={busy || warehouseId === null}
          onClick={() => void onExportCsv()}
        >
          {t("layout.toolbar.exportCsv")}
        </button>
        <button
          type="button"
          disabled={busy || warehouseId === null}
          onClick={() => void onPreviewDeleteWarehouse()}
        >
          {t("layout.deleteWarehouse.button")}
        </button>
        <div className="layout-toolbar__create">
          <span className="layout-toolbar__create-title">
            {t("layout.createWarehouse.title")}
          </span>
          <input
            value={newWarehouseCode}
            placeholder={t("layout.createWarehouse.codePlaceholder")}
            onChange={(e) => setNewWarehouseCode(e.target.value)}
          />
          <input
            value={newWarehouseName}
            placeholder={t("layout.createWarehouse.namePlaceholder")}
            onChange={(e) => setNewWarehouseName(e.target.value)}
          />
          <button
            type="button"
            disabled={busy || !newWarehouseCode.trim() || !newWarehouseName.trim()}
            onClick={() => void onCreateWarehouse()}
          >
            {t("layout.createWarehouse.submit")}
          </button>
        </div>
      </header>

      {error ? (
        <div className="layout-error" role="alert">
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="layout-notice" role="status">
          {notice}
        </div>
      ) : null}

      <div className="layout-body">
        <aside className="layout-tree" aria-label={t("layout.tree.title")}>
          <h3>{t("layout.tree.title")}</h3>
          <ul className="layout-tree__list">
            <li>
              <button
                type="button"
                className={selectedAisle === null ? "is-active" : ""}
                onClick={() => setSelectedAisle(null)}
              >
                {t("layout.tree.allAisles")}
              </button>
            </li>
            {structure && structure.aisles.length === 0 ? (
              <li className="muted">{t("layout.tree.empty")}</li>
            ) : null}
            {structure?.aisles.map((a, idx) => (
              <li key={a.aisle} className="layout-tree__item">
                <button
                  type="button"
                  className={selectedAisle === a.aisle ? "is-active" : ""}
                  onClick={() => setSelectedAisle(a.aisle)}
                >
                  {a.aisle}
                </button>
                <span className="muted">
                  {t("layout.tree.locationCount", { count: a.locationCount })}
                  {a.protectedCount > 0
                    ? ` · ${t("layout.tree.protectedCount", { count: a.protectedCount })}`
                    : ""}
                </span>
                <div className="layout-tree__actions">
                  <button
                    type="button"
                    disabled={busy || idx === 0}
                    onClick={() => void onMoveAisle(a.aisle, -1)}
                  >
                    {t("layout.tree.moveUp")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || idx === structure.aisles.length - 1}
                    onClick={() => void onMoveAisle(a.aisle, 1)}
                  >
                    {t("layout.tree.moveDown")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !a.canRename}
                    title={!a.canRename ? t("layout.tree.cannotRenameHint") : ""}
                    onClick={() => {
                      setRenameAisleFrom(a.aisle);
                      setRenameAisleTo(a.aisle);
                    }}
                  >
                    {t("layout.tree.rename")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !a.canDelete}
                    title={!a.canDelete ? t("layout.tree.cannotDeleteHint") : ""}
                    onClick={() => void onPreviewDeleteAisle(a.aisle)}
                  >
                    {t("layout.tree.delete")}
                  </button>
                </div>
              </li>
            ))}
          </ul>

          {renameAisleFrom !== null ? (
            <div className="layout-tree__rename">
              <span>{t("layout.tree.renameTitle", { aisle: renameAisleFrom })}</span>
              <input
                value={renameAisleTo}
                placeholder={t("layout.tree.renameToPlaceholder")}
                onChange={(e) => setRenameAisleTo(e.target.value)}
              />
              <button
                type="button"
                disabled={busy || !renameAisleTo.trim()}
                onClick={() => void onPreviewRenameAisle()}
              >
                {t("layout.tree.renamePreview")}
              </button>
              <button type="button" onClick={() => setRenameAisleFrom(null)}>
                {t("layout.preview.cancel")}
              </button>
            </div>
          ) : null}

          <div className="layout-tree__add">
            <input
              value={newAisleCode}
              placeholder={t("layout.tree.newAislePlaceholder")}
              onChange={(e) => setNewAisleCode(e.target.value)}
            />
            <button
              type="button"
              disabled={busy || warehouseId === null || !newAisleCode.trim()}
              onClick={() => void onCreateAisle()}
            >
              {t("layout.tree.addAisle")}
            </button>
          </div>
        </aside>

        <main className="layout-main">
          <section className="layout-table-section">
            <div className="layout-table-header">
              <h3>{t("layout.table.title")}</h3>
              <span className="muted">
                {t("layout.table.selectedCount", {
                  selected: selectedLocationIds.size,
                  total: locations.length,
                })}
              </span>
            </div>
            <div className="layout-batch-bar">
              <select
                value={batchStatus}
                onChange={(e) => setBatchStatus(e.target.value as LocationStatus)}
              >
                {STATUS_VALUES.map((s) => (
                  <option key={s} value={s}>
                    {statusLabel(s)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy || selectedLocationIds.size === 0}
                onClick={() => void onPreviewBatchStatus()}
              >
                {t("layout.table.previewStatus")}
              </button>
              <button
                type="button"
                disabled={busy || selectedLocationIds.size === 0}
                onClick={() => void onPreviewDeleteLocations()}
              >
                {t("layout.table.deleteSelected")}
              </button>
              <button
                type="button"
                disabled={busy || selectedLocationIds.size === 0}
                onClick={() => void onPreviewClearAssociations()}
                title={t("layout.table.clearAssociationsHint")}
              >
                {t("layout.table.clearAssociations")}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => onPreviewStructureSelected("pillar")}
                title={t("layout.structure.selectedPillarHint")}
              >
                {t("layout.structure.selectedPillar")}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => onPreviewStructureSelected("passage")}
                title={t("layout.structure.selectedPassageHint")}
              >
                {t("layout.structure.selectedPassage")}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => onPreviewStructureSelected("none")}
              >
                {t("layout.structure.selectedClear")}
              </button>
            </div>
            {selectedLocationIds.size === 0 ? (
              <p className="muted layout-batch-bar__hint">
                {t("layout.structure.selectThenApply")}
              </p>
            ) : null}
            <div className="layout-table-scroll">
              <table className="layout-table">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        checked={
                          locations.length > 0 &&
                          selectedLocationIds.size === locations.length
                        }
                        onChange={toggleSelectAllLocations}
                        aria-label={t("layout.table.selectAll")}
                      />
                    </th>
                    <th>{t("layout.table.colCode")}</th>
                    <th>{t("layout.table.colAisle")}</th>
                    <th>{t("layout.table.colZone")}</th>
                    <th>{t("layout.table.colLevel")}</th>
                    <th>{t("layout.table.colPosition")}</th>
                    <th>{t("layout.table.colStatus")}</th>
                    <th>{t("layout.table.colStructure")}</th>
                    <th>{t("layout.table.colQty")}</th>
                    <th>{t("layout.table.colProtected")}</th>
                  </tr>
                </thead>
                <tbody>
                  {locations.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="muted">
                        {t("layout.table.empty")}
                      </td>
                    </tr>
                  ) : (
                    locations.map((loc) => (
                      <tr
                        key={loc.id}
                        className={
                          detailLocationId === loc.id
                            ? "layout-table__row--active"
                            : undefined
                        }
                      >
                        <td>
                          <input
                            type="checkbox"
                            checked={selectedLocationIds.has(loc.id)}
                            onChange={() => toggleLocationSelected(loc.id)}
                          />
                        </td>
                        <td>
                          <button
                            type="button"
                            className="layout-location-code"
                            title={t("layout.table.viewStock")}
                            onClick={() => void openLocationDetail(loc.id)}
                          >
                            {loc.locationCode}
                          </button>
                        </td>
                        <td>{loc.aisle}</td>
                        <td>{loc.zone}</td>
                        <td>{loc.level}</td>
                        <td>{loc.position}</td>
                        <td>
                          {loc.structureKind === "pillar" ||
                          loc.structureKind === "passage"
                            ? t("warehouse.structure.unavailable")
                            : statusLabel(loc.status)}
                        </td>
                        <td>
                          <select
                            className="layout-structure-select"
                            value={loc.structureKind}
                            disabled={busy}
                            aria-label={t("layout.table.colStructure")}
                            onChange={(e) => {
                              const next = e.target
                                .value as LocationStructureKind;
                              if (next === loc.structureKind) return;
                              onFineTuneStructure(loc.id, next);
                            }}
                          >
                            {STRUCTURE_VALUES.map((kind) => (
                              <option key={kind} value={kind}>
                                {structureLabel(kind)}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>{loc.totalQuantity}</td>
                        <td>
                          {loc.isProtected
                            ? t("layout.table.protectedYes")
                            : t("layout.table.protectedNo")}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="layout-detail-section" aria-label={t("detail.title")}>
            <LocationDetailPanel
              detail={detail}
              loading={detailLoading}
              t={t}
              emptyHint={t("layout.table.clickCodeHint")}
            />
          </section>

          <section className="layout-preview-panel">
            <h3>{t("layout.preview.title")}</h3>
            {!pendingAction ? (
              <p className="muted">{t("layout.preview.empty")}</p>
            ) : (
              <div>
                <p className="layout-preview-panel__title">{pendingAction.title}</p>
                <ul className="layout-preview-summary">
                  <li>
                    {t("layout.preview.summaryCreate", {
                      count: pendingAction.preview.summary.create,
                    })}
                  </li>
                  <li>
                    {t("layout.preview.summaryUpdate", {
                      count: pendingAction.preview.summary.update,
                    })}
                  </li>
                  <li>
                    {t("layout.preview.summaryDelete", {
                      count: pendingAction.preview.summary.delete,
                    })}
                  </li>
                  <li>
                    {t("layout.preview.summarySkip", {
                      count: pendingAction.preview.summary.skip,
                    })}
                  </li>
                  <li>
                    {t("layout.preview.summaryBlock", {
                      count: pendingAction.preview.summary.block,
                    })}
                  </li>
                </ul>
                {pendingAction.generateExtra ? (
                  <ul className="layout-preview-summary">
                    <li>
                      {t("layout.generate.plannedCount", {
                        count: pendingAction.generateExtra.plannedCount,
                      })}
                    </li>
                    <li>
                      {t("layout.generate.willCreate", {
                        count: pendingAction.generateExtra.willCreate,
                      })}
                    </li>
                    <li>
                      {t("layout.generate.willSkip", {
                        count: pendingAction.generateExtra.willSkip,
                      })}
                    </li>
                    {pendingAction.generateExtra.sampleCodes.length > 0 ? (
                      <li>
                        {t("layout.generate.sampleCodes")}:{" "}
                        {pendingAction.generateExtra.sampleCodes.join(", ")}
                      </li>
                    ) : null}
                  </ul>
                ) : null}
                <ul className="layout-preview-items">
                  {pendingAction.preview.items.slice(0, 100).map((item, idx) => (
                    <li key={idx} className={`kind-${item.kind}`}>
                      {item.message}
                    </li>
                  ))}
                </ul>
                <p
                  className={
                    pendingAction.preview.canCommit
                      ? "layout-preview-can-commit"
                      : "layout-preview-cannot-commit"
                  }
                >
                  {pendingAction.preview.canCommit
                    ? t("layout.preview.canCommit")
                    : t("layout.preview.cannotCommit")}
                </p>
                <div className="layout-preview-actions">
                  <button
                    type="button"
                    disabled={busy || !pendingAction.preview.canCommit}
                    onClick={() => void onCommitPending()}
                  >
                    {t("layout.preview.confirm")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setPendingAction(null)}
                  >
                    {t("layout.preview.cancel")}
                  </button>
                </div>
              </div>
            )}
          </section>
        </main>

        <aside className="layout-forms" aria-label={t("layout.generate.title")}>
          <section className="layout-structure-form">
            <h3>{t("layout.structure.title")}</h3>
            <p className="muted layout-structure-form__hint">
              {structKind === "pillar"
                ? t("layout.structure.pillarHint")
                : structKind === "passage"
                  ? t("layout.structure.passageHint")
                  : t("layout.structure.clearHint")}
            </p>
            <label>
              {t("layout.structure.kind")}
              <select
                value={structKind}
                onChange={(e) =>
                  setStructKind(e.target.value as LocationStructureKind)
                }
              >
                {STRUCTURE_VALUES.map((kind) => (
                  <option key={kind} value={kind}>
                    {structureLabel(kind)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("layout.generate.aisleStart")}
              <input
                value={structAisleStart}
                onChange={(e) => setStructAisleStart(e.target.value)}
              />
            </label>
            <label>
              {t("layout.generate.aisleEnd")}
              <input
                value={structAisleEnd}
                onChange={(e) => setStructAisleEnd(e.target.value)}
              />
            </label>
            <label>
              {t("layout.generate.zoneStart")}
              <input
                type="number"
                min={1}
                value={structZoneStart}
                onChange={(e) => setStructZoneStart(Number(e.target.value))}
              />
            </label>
            <label>
              {t("layout.generate.zoneEnd")}
              <input
                type="number"
                min={1}
                value={structZoneEnd}
                onChange={(e) => setStructZoneEnd(Number(e.target.value))}
              />
            </label>
            {structKind !== "pillar" ? (
              <>
                <label>
                  {t("layout.generate.levelStart")}
                  <input
                    type="number"
                    min={1}
                    value={structLevelStart}
                    onChange={(e) =>
                      setStructLevelStart(Number(e.target.value))
                    }
                  />
                </label>
                <label>
                  {t("layout.generate.levelEnd")}
                  <input
                    type="number"
                    min={1}
                    value={structLevelEnd}
                    onChange={(e) => setStructLevelEnd(Number(e.target.value))}
                  />
                </label>
              </>
            ) : null}
            <label>
              {t("layout.generate.positionStart")}
              <input
                type="number"
                min={1}
                value={structPositionStart}
                onChange={(e) =>
                  setStructPositionStart(Number(e.target.value))
                }
              />
            </label>
            <label>
              {t("layout.generate.positionEnd")}
              <input
                type="number"
                min={1}
                value={structPositionEnd}
                onChange={(e) => setStructPositionEnd(Number(e.target.value))}
              />
            </label>
            <button
              type="button"
              disabled={busy || warehouseId === null || !structAisleStart.trim()}
              onClick={() => void onPreviewStructureRange()}
            >
              {t("layout.structure.preview")}
            </button>
          </section>

          <section className="layout-generate-form">
            <h3>{t("layout.generate.title")}</h3>
            <label>
              {t("layout.generate.aisleStart")}
              <input
                value={genAisleStart}
                onChange={(e) => setGenAisleStart(e.target.value)}
              />
            </label>
            <label>
              {t("layout.generate.aisleEnd")}
              <input
                value={genAisleEnd}
                onChange={(e) => setGenAisleEnd(e.target.value)}
              />
            </label>
            <label>
              {t("layout.generate.zoneStart")}
              <input
                type="number"
                min={1}
                value={genZoneStart}
                onChange={(e) => setGenZoneStart(Number(e.target.value))}
              />
            </label>
            <label>
              {t("layout.generate.zoneEnd")}
              <input
                type="number"
                min={1}
                value={genZoneEnd}
                onChange={(e) => setGenZoneEnd(Number(e.target.value))}
              />
            </label>
            <label>
              {t("layout.generate.levelStart")}
              <input
                type="number"
                min={1}
                value={genLevelStart}
                onChange={(e) => setGenLevelStart(Number(e.target.value))}
              />
            </label>
            <label>
              {t("layout.generate.levelEnd")}
              <input
                type="number"
                min={1}
                value={genLevelEnd}
                onChange={(e) => setGenLevelEnd(Number(e.target.value))}
              />
            </label>
            <label>
              {t("layout.generate.positionStart")}
              <input
                type="number"
                min={1}
                value={genPositionStart}
                onChange={(e) => setGenPositionStart(Number(e.target.value))}
              />
            </label>
            <label>
              {t("layout.generate.positionEnd")}
              <input
                type="number"
                min={1}
                value={genPositionEnd}
                onChange={(e) => setGenPositionEnd(Number(e.target.value))}
              />
            </label>
            <label>
              {t("layout.generate.status")}
              <select
                value={genStatus}
                onChange={(e) => setGenStatus(e.target.value as LocationStatus)}
              >
                {STATUS_VALUES.map((s) => (
                  <option key={s} value={s}>
                    {statusLabel(s)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={busy || warehouseId === null || !genAisleStart.trim()}
              onClick={() => void onPreviewGenerate()}
            >
              {t("layout.generate.preview")}
            </button>
          </section>

          <section className="layout-templates">
            <h3>{t("layout.templates.title")}</h3>
            {templates.length === 0 ? (
              <p className="muted">{t("layout.templates.empty")}</p>
            ) : (
              <ul className="layout-templates__list">
                {templates.map((tpl) => (
                  <li key={tpl.id}>
                    <span>
                      {tpl.name} — {t("layout.templates.levels")} {tpl.levels} ×{" "}
                      {t("layout.templates.positions")} {tpl.positions} (
                      {statusLabel(tpl.default_status)})
                    </span>
                    <div className="layout-templates__actions">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => applyTemplateToGenerateForm(tpl)}
                      >
                        {t("layout.templates.apply")}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void onDeleteTemplate(tpl.id)}
                      >
                        {t("layout.templates.delete")}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="layout-templates__save">
              <input
                value={newTemplateName}
                placeholder={t("layout.templates.namePlaceholder")}
                onChange={(e) => setNewTemplateName(e.target.value)}
              />
              <button
                type="button"
                disabled={busy || !newTemplateName.trim()}
                onClick={() => void onSaveTemplate()}
              >
                {t("layout.templates.saveCurrent")}
              </button>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
