import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatDateTime, translateCode } from "../i18n/translateCode.js";
import { formatOrderListTitle } from "./orderListLabel.js";
import { useTranslation } from "../i18n/useTranslation.js";
import type {
  OutboundOrderCoreDetail,
  OutboundOrderCorePage as OutboundOrderCoreListPage,
  OutboundOrderCoreStatus,
} from "../services/outbound/outboundOrderCoreTypes.js";
import type { ProductSearchResult } from "../services/productSearchTypes.js";
import type { WarehouseMapWarehouse } from "../services/warehouseMapTypes.js";
import type { KeysetCursor } from "../services/inventoryAudit/inventoryAuditTypes.js";
import type {
  AllocationLinePlan,
  AllocationPreviewResult,
  AllocationStrategyCode,
  OrderAllocationDetail,
} from "../services/allocation/allocationTypes.js";
import type {
  OrderRouteDetail,
  RoutePreviewResult,
  RouteStrategyCode,
} from "../services/routing/routingTypes.js";
import type { PickingTaskDetail } from "../services/picking/pickingTypes.js";
import type { MobileDeviceRow } from "../services/mobile/MobileDeviceRegistryService.js";
import type { IpcResult } from "../shared/ipc.js";
import { PickingCompleteConfirmPanel, usePickingCompleteDialog } from "./PickingCompleteConfirmPanel.js";
import { FeedbackStack } from "./FeedbackBanner.js";
import { useOperatorIdentity } from "../auth/AuthContext.js";
import { SmartPickingPlanPanel } from "./SmartPickingPlanPanel.js";
import { StagingOrdersPanel } from "./StagingOrdersPanel.js";
import { SMART_PICKING_ORDER_STATUSES } from "./smartPickingUi.js";
import {
  resolveOutboundNextAction,
  type OutboundDetailTab,
} from "./outboundWorkflow.js";
import {
  formatOutboundOrderEventLine,
  formatOutboundOrderRelationLine,
} from "./outboundOrderAuditLabels.js";
import {
  getWarehouseMapClient,
  userFacingError,
  type WarehouseMapClient,
} from "./wmsApiClient.js";
import { originalOrderNoFrom, remarkForEditor, notesPayloadForSave } from "../services/outbound/importFilename.js";

interface OutboundOrderCorePageProps {
  client?: WarehouseMapClient;
  /** Set by the shell (e.g. after promoting a staging order) to jump straight to a detail. */
  initialOrderId?: number | null;
  onInitialOrderIdConsumed?: () => void;
  onOpenPdaPicking?: (taskId: number) => void;
  onOpenShipmentConfirmation?: (outboundOrderId: number) => void;
}

interface DraftLine {
  productId: number;
  reference: string;
  name: string;
  orderedQuantity: number;
}

const STATUSES: OutboundOrderCoreStatus[] = [
  "draft",
  "ready",
  "planning",
  "allocated",
  "picking",
  "partially_picked",
  "picked",
  "shipping",
  "partially_shipped",
  "shipped",
  "completed",
  "on_hold",
  "cancelled",
  "conflict",
];

const HOLDABLE: ReadonlySet<OutboundOrderCoreStatus> = new Set([
  "draft",
  "ready",
  "planning",
  "allocated",
  "picking",
  "partially_picked",
  "picked",
  "shipping",
  "partially_shipped",
  "conflict",
]);
const CANCELLABLE: ReadonlySet<OutboundOrderCoreStatus> = new Set([
  "draft",
  "ready",
  "on_hold",
  "conflict",
]);
const HEADER_EDITABLE: ReadonlySet<OutboundOrderCoreStatus> = new Set([
  "draft",
  "ready",
  "on_hold",
  "planning",
  "allocated",
  "picking",
  "partially_picked",
  "picked",
  "shipping",
  "partially_shipped",
  "conflict",
]);

const ALLOCATION_STRATEGIES: AllocationStrategyCode[] = [
  "COMPOSITE",
  "FIFO",
  "FEFO",
  "MIN_SPLIT",
  "LOCATION_PRIORITY",
];

const ROUTING_STRATEGIES: RouteStrategyCode[] = [
  "LOCATION_SEQUENCE",
  "ZONE_AISLE",
  "NEAREST_NEIGHBOR",
  "SHORTEST_PATH",
];

const ALLOCATABLE: ReadonlySet<OutboundOrderCoreStatus> = new Set(["ready", "on_hold"]);
const ROUTABLE: ReadonlySet<OutboundOrderCoreStatus> = new Set(["allocated"]);
const REALLOCATABLE: ReadonlySet<OutboundOrderCoreStatus> = new Set([
  "ready",
  "planning",
  "allocated",
  "on_hold",
  "conflict",
]);
const RELEASABLE: ReadonlySet<OutboundOrderCoreStatus> = new Set(["allocated", "on_hold"]);
const ACTIVE_PICKING_TASK_STATUSES = new Set(["created", "assigned", "in_progress", "paused"]);

type ResultBlockId = "items" | "allocation" | "routeStops" | "stopAllocs";

const COLLAPSED_RESULT_BLOCKS: Record<ResultBlockId, boolean> = {
  items: false,
  allocation: false,
  routeStops: false,
  stopAllocs: false,
};

function ResultBlockHead({
  title,
  heading = "h3",
  open,
  onToggle,
}: {
  title: string;
  heading?: "h3" | "h4";
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const Heading = heading;
  return (
    <div className="outbound-page__section-head">
      <Heading>{title}</Heading>
      <button type="button" onClick={onToggle}>
        {open ? t("outboundCore.collapse") : t("outboundCore.more")}
      </button>
    </div>
  );
}

function ResultBlockBody({
  open,
  summary,
  children,
}: {
  open: boolean;
  summary: string;
  children: ReactNode;
}) {
  if (open) return children;
  return <p className="muted">{summary}</p>;
}

function allocationAvailableQty(line: AllocationLinePlan): number {
  return line.candidates.reduce((sum, c) => sum + Math.max(0, c.availableQuantity), 0);
}

function allocationLocationText(line: AllocationLinePlan): string {
  const selected = line.candidates.filter((c) => c.selected && c.allocatedQuantity > 0);
  if (selected.length === 0) return "—";
  return selected.map((c) => `${c.locationCode ?? "—"} × ${c.allocatedQuantity}`).join("、");
}

export function OutboundOrderCorePage({
  client,
  initialOrderId,
  onInitialOrderIdConsumed,
  onOpenPdaPicking,
  onOpenShipmentConfirmation,
}: OutboundOrderCorePageProps) {
  const { t, language } = useTranslation();
  const api = useMemo(() => client ?? getWarehouseMapClient(), [client]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const [warehouses, setWarehouses] = useState<WarehouseMapWarehouse[]>([]);
  const [list, setList] = useState<OutboundOrderCoreListPage | null>(null);
  const [filterStatus, setFilterStatus] = useState<OutboundOrderCoreStatus | "">("");
  const [filterConflictOnly, setFilterConflictOnly] = useState(false);
  const [filterWarehouseId, setFilterWarehouseId] = useState<number | "">("");
  const [filterSearch, setFilterSearch] = useState("");
  const [cursor, setCursor] = useState<KeysetCursor | null>(null);
  const [cursorStack, setCursorStack] = useState<Array<KeysetCursor | null>>([]);

  const [detail, setDetail] = useState<OutboundOrderCoreDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { actor } = useOperatorIdentity();

  const [editCustomerName, setEditCustomerName] = useState("");
  const [editCustomerCode, setEditCustomerCode] = useState("");
  const [editRequiredShipDate, setEditRequiredShipDate] = useState("");
  const [editNotes, setEditNotes] = useState("");

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [showStagingPanel, setShowStagingPanel] = useState(false);
  const [detailTab, setDetailTab] = useState<OutboundDetailTab>("info");
  const [createWarehouseId, setCreateWarehouseId] = useState<number | "">("");
  const [createCustomerName, setCreateCustomerName] = useState("");
  const [createCustomerCode, setCreateCustomerCode] = useState("");
  const [createRequiredShipDate, setCreateRequiredShipDate] = useState("");
  const [createNotes, setCreateNotes] = useState("");
  const [draftLines, setDraftLines] = useState<DraftLine[]>([]);
  const [productQuery, setProductQuery] = useState("");
  const [productHits, setProductHits] = useState<ProductSearchResult[]>([]);
  const [selectedProduct, setSelectedProduct] = useState<ProductSearchResult | null>(null);
  const [lineQty, setLineQty] = useState("1");

  const [allocationDetail, setAllocationDetail] = useState<OrderAllocationDetail | null>(null);
  const [allocationPreview, setAllocationPreview] = useState<AllocationPreviewResult | null>(null);
  const [strategyCode, setStrategyCode] = useState<AllocationStrategyCode>("COMPOSITE");
  const [allowPartial, setAllowPartial] = useState(false);
  const [routeDetail, setRouteDetail] = useState<OrderRouteDetail | null>(null);
  const [routePreview, setRoutePreview] = useState<RoutePreviewResult | null>(null);
  const [routeStrategy, setRouteStrategy] = useState<RouteStrategyCode>("LOCATION_SEQUENCE");
  const [pickingDetail, setPickingDetail] = useState<PickingTaskDetail | null>(null);
  const [connectedDevices, setConnectedDevices] = useState<MobileDeviceRow[]>([]);
  const [pickDeviceId, setPickDeviceId] = useState("");
  const [resultOpen, setResultOpen] = useState<Record<ResultBlockId, boolean>>(COLLAPSED_RESULT_BLOCKS);
  const completeDialog = usePickingCompleteDialog();

  const toggleResult = useCallback((id: ResultBlockId) => {
    setResultOpen((s) => ({ ...s, [id]: !s[id] }));
  }, []);

  const collapseResults = useCallback((...ids: ResultBlockId[]) => {
    setResultOpen((s) => {
      const next = { ...s };
      for (const id of ids) next[id] = false;
      return next;
    });
  }, []);

  const expandResults = useCallback((...ids: ResultBlockId[]) => {
    setResultOpen((s) => {
      const next = { ...s };
      for (const id of ids) next[id] = true;
      return next;
    });
  }, []);

  const showError = useCallback((result: Extract<IpcResult<unknown>, { ok: false }>) => {
    setNotice(null);
    setError(userFacingError(result) || result.error.message);
  }, []);

  const statusLabel = useCallback(
    (s: OutboundOrderCoreStatus) => t(`outboundCore.statusValues.${s}`),
    [t],
  );

  const loadList = useCallback(
    async (nextCursor: KeysetCursor | null) => {
      const res = await api.outboundCoreList?.({
        ...(filterConflictOnly
          ? { conflictOnly: true }
          : filterStatus
            ? { status: filterStatus }
            : {}),
        ...(filterWarehouseId ? { warehouseId: filterWarehouseId } : {}),
        ...(filterSearch.trim() ? { search: filterSearch.trim() } : {}),
        cursor: nextCursor,
      });
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setList(res.data);
    },
    [api, filterConflictOnly, filterStatus, filterWarehouseId, filterSearch, showError],
  );

  const loadDetail = useCallback(
    async (id: number) => {
      const res = await api.outboundCoreGet?.(id);
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setDetail(res.data);
      setEditCustomerName(res.data.order.customer_name ?? "");
      setEditCustomerCode(res.data.order.customer_code ?? "");
      setEditRequiredShipDate(res.data.order.required_ship_date ?? "");
      setEditNotes(remarkForEditor(res.data.order.notes));
      setAllocationPreview(null);
      setRoutePreview(null);
      const allocRes = await api.allocationGetDetail?.(id);
      if (alive.current && allocRes?.ok) setAllocationDetail(allocRes.data);
      else if (alive.current) setAllocationDetail(null);
      const routeRes = await api.routingGetOrderDetail?.(id);
      if (alive.current && routeRes?.ok) setRouteDetail(routeRes.data);
      else if (alive.current) setRouteDetail(null);
      const pickRes = await api.pickingTaskForOrder?.(id);
      if (alive.current && pickRes?.ok) {
        setPickingDetail(pickRes.data);
        const task = pickRes.data?.task;
        if (task) {
          const device = String(task.assigned_device_id ?? "").trim();
          if (device) setPickDeviceId(device);
        }
      } else if (alive.current) setPickingDetail(null);
    },
    [api, showError],
  );

  useEffect(() => {
    setResultOpen({
      ...COLLAPSED_RESULT_BLOCKS,
      items: detail?.order.status === "draft",
    });
    if (detail?.order.status === "ready" || detail?.order.status === "allocated") {
      setDetailTab("ops");
    } else if (detail?.order.status === "draft") {
      setDetailTab("info");
    }
  }, [detail?.order.id]);

  useEffect(() => {
    const status = pickingDetail?.task ? String(pickingDetail.task.status) : null;
    if (!status || !["in_progress", "paused"].includes(status)) {
      completeDialog.closeDialog();
    }
  }, [pickingDetail?.task?.id, pickingDetail?.task?.status, completeDialog]);

  useEffect(() => {
    if (!detail?.order.id || !pickingDetail?.task) return;
    const status = String(pickingDetail.task.status);
    if (!["in_progress", "paused", "assigned"].includes(status)) return;

    const orderId = detail.order.id;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void (async () => {
        const pickRes = await api.pickingTaskForOrder?.(orderId);
        if (!alive.current || cancelled || !pickRes?.ok || !pickRes.data?.task) return;
        const nextStatus = String(pickRes.data.task.status);
        if (nextStatus === status) return;
        setPickingDetail(pickRes.data);
        if (["completed", "completed_with_shortage"].includes(nextStatus)) {
          completeDialog.closeDialog();
          await loadDetail(orderId);
        }
      })();
    }, 3000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    api,
    detail?.order.id,
    loadDetail,
    pickingDetail?.task,
    completeDialog,
  ]);

  useEffect(() => {
    void (async () => {
      const res = await api.listWarehouses();
      if (alive.current && res.ok) setWarehouses(res.data);
    })();
  }, [api]);

  const loadConnectedDevices = useCallback(async () => {
    const res = await api.mobileListDevices?.();
    if (!alive.current || !res) return;
    if (!res.ok) {
      showError(res);
      return;
    }
    setConnectedDevices(res.data);
  }, [api, showError]);

  useEffect(() => {
    void loadConnectedDevices();
  }, [loadConnectedDevices]);

  const assignableDevices = useMemo(() => {
    const allowed = connectedDevices.filter((d) => {
      const status = String(d.status).toUpperCase();
      if (Number(d.allow_use) !== 1) return false;
      if (status === "DISABLED" || status === "BLOCKED") return false;
      return Boolean(d.last_seen_at);
    });
    const assigned = pickDeviceId.trim();
    if (assigned && !allowed.some((d) => d.device_id === assigned)) {
      const extra = connectedDevices.find((d) => d.device_id === assigned);
      if (extra) return [extra, ...allowed];
    }
    return allowed;
  }, [connectedDevices, pickDeviceId]);

  const selectedDevice = useMemo(
    () => assignableDevices.find((d) => d.device_id === pickDeviceId) ?? null,
    [assignableDevices, pickDeviceId],
  );

  useEffect(() => {
    setCursor(null);
    setCursorStack([]);
    void loadList(null);
  }, [loadList]);

  useEffect(() => {
    if (initialOrderId != null) {
      void loadDetail(initialOrderId);
      onInitialOrderIdConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialOrderId]);

  const listNext = useCallback(() => {
    if (!list?.nextCursor) return;
    setCursorStack((stack) => [...stack, cursor]);
    setCursor(list.nextCursor);
    void loadList(list.nextCursor);
  }, [list, cursor, loadList]);

  const listBack = useCallback(() => {
    setCursorStack((stack) => {
      if (stack.length === 0) return stack;
      const prev = stack[stack.length - 1] ?? null;
      setCursor(prev);
      void loadList(prev);
      return stack.slice(0, -1);
    });
  }, [loadList]);

  const onSearchProduct = async () => {
    const q = productQuery.trim();
    if (!q) return;
    const res = await api.searchProducts(q);
    if (!alive.current) return;
    if (!res.ok) {
      showError(res);
      return;
    }
    setProductHits(res.data);
    if (res.data[0]) setSelectedProduct(res.data[0]);
  };

  const onAddDraftLine = () => {
    const qty = Number(lineQty);
    if (!selectedProduct || !Number.isFinite(qty) || qty <= 0) return;
    setDraftLines((lines) => [
      ...lines,
      {
        productId: selectedProduct.productId,
        reference: selectedProduct.reference,
        name: selectedProduct.name,
        orderedQuantity: Math.floor(qty),
      },
    ]);
    setLineQty("1");
  };

  const onRemoveDraftLine = (index: number) => {
    setDraftLines((lines) => lines.filter((_, i) => i !== index));
  };

  const resetCreateForm = () => {
    setCreateWarehouseId("");
    setCreateCustomerName("");
    setCreateCustomerCode("");
    setCreateRequiredShipDate("");
    setCreateNotes("");
    setDraftLines([]);
    setProductQuery("");
    setProductHits([]);
    setSelectedProduct(null);
  };

  const onSubmitCreate = async () => {
    if (!createWarehouseId || draftLines.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.outboundCoreCreateManual?.({
        warehouseId: createWarehouseId,
        customerName: createCustomerName.trim() || null,
        customerCode: createCustomerCode.trim() || null,
        requiredShipDate: createRequiredShipDate || null,
        notes: createNotes.trim() || null,
        lines: draftLines.map((l) => ({ productId: l.productId, orderedQuantity: l.orderedQuantity })),
        createdBy: actor.trim() || null,
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("outboundCore.createSuccess", { orderNo: res.data.order.order_no }));
      setShowCreateForm(false);
      resetCreateForm();
      await loadList(cursor);
      setDetail(res.data);
      setEditCustomerName(res.data.order.customer_name ?? "");
      setEditCustomerCode(res.data.order.customer_code ?? "");
      setEditRequiredShipDate(res.data.order.required_ship_date ?? "");
      setEditNotes(remarkForEditor(res.data.order.notes));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onSaveHeader = async () => {
    if (!detail || !headerEditable) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.outboundCoreUpdate?.({
        id: detail.order.id,
        customerName: editCustomerName.trim() || null,
        customerCode: editCustomerCode.trim() || null,
        requiredShipDate: editRequiredShipDate || null,
        notes: notesPayloadForSave(detail.order.notes, editNotes),
        updatedBy: actor.trim() || null,
      });
      if (!res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setDetail(res.data);
      setEditNotes(remarkForEditor(res.data.order.notes));
      setNotice(t("outboundCore.headerSaved"));
      await loadList(cursor);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onSetReady = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.outboundCoreSetReady?.({
        id: detail.order.id,
        actor: actor.trim() || null,
      });
      if (!res) return;
      if (!res.ok) showError(res);
      else {
        setDetail(res.data);
        collapseResults("items");
        await loadList(cursor);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onHold = async () => {
    if (!detail) return;
    const reason = window.prompt(t("outboundCore.holdReasonPrompt")) ?? undefined;
    setBusy(true);
    setError(null);
    try {
      const res = await api.outboundCoreHold?.({
        id: detail.order.id,
        actor: actor.trim() || null,
        reason: reason?.trim() || null,
      });
      if (!res) return;
      if (!res.ok) showError(res);
      else {
        setDetail(res.data);
        await loadList(cursor);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onRelease = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.outboundCoreRelease?.({
        id: detail.order.id,
        actor: actor.trim() || null,
      });
      if (!res) return;
      if (!res.ok) showError(res);
      else {
        setDetail(res.data);
        await loadList(cursor);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onCancel = async () => {
    if (!detail) return;
    if (!window.confirm(t("outboundCore.confirmCancel"))) return;
    const reason = window.prompt(t("outboundCore.cancelReasonPrompt")) ?? undefined;
    setBusy(true);
    setError(null);
    try {
      const res = await api.outboundCoreCancel?.({
        id: detail.order.id,
        actor: actor.trim() || null,
        reason: reason?.trim() || null,
      });
      if (!res) return;
      if (!res.ok) showError(res);
      else {
        setDetail(res.data);
        await loadList(cursor);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onAllocationPreview = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.allocationPreview?.({
        orderId: detail.order.id,
        strategyCode,
        allowPartial,
      });
      if (!res) return;
      if (!res.ok) showError(res);
      else {
        setAllocationPreview(res.data);
        expandResults("allocation");
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onAllocationCommit = async () => {
    if (!detail) return;
    if (!window.confirm(t("outboundCore.allocation.confirmCommit"))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.allocationCommit?.({
        orderId: detail.order.id,
        strategyCode,
        allowPartial,
        expectedOrderUpdatedAt: detail.order.updated_at,
        actor: actor.trim() || null,
      });
      if (!res) return;
      if (!res.ok) showError(res);
      else {
        setNotice(t("outboundCore.allocation.commitOk", { runNo: res.data.runNo }));
        setAllocationPreview(null);
        collapseResults("allocation");
        await loadDetail(detail.order.id);
        await loadList(cursor);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onAllocationRelease = async () => {
    if (!detail) return;
    if (!window.confirm(t("outboundCore.allocation.confirmRelease"))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.allocationRelease?.({
        orderId: detail.order.id,
        actor: actor.trim() || null,
        reason: "manual release",
      });
      if (!res) return;
      if (!res.ok) showError(res);
      else {
        setNotice(
          t("outboundCore.allocation.releaseOk", {
            count: res.data.releasedReservations,
            qty: res.data.releasedQuantity,
          }),
        );
        setAllocationPreview(null);
        await loadDetail(detail.order.id);
        await loadList(cursor);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onAllocationRecalculate = async () => {
    if (!detail) return;
    if (!window.confirm(t("outboundCore.allocation.confirmRecalculate"))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.allocationRecalculate?.({
        orderId: detail.order.id,
        actor: actor.trim() || null,
        reason: "recalculate",
      });
      if (!res) return;
      if (!res.ok) showError(res);
      else {
        setNotice(t("outboundCore.allocation.recalculateOk", { runNo: res.data.runNo }));
        setAllocationPreview(null);
        collapseResults("allocation");
        await loadDetail(detail.order.id);
        await loadList(cursor);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const headerEditable = detail ? HEADER_EDITABLE.has(detail.order.status) : false;
  const showSmartPicking =
    detail != null && SMART_PICKING_ORDER_STATUSES.has(detail.order.status);
  const holdable = detail ? HOLDABLE.has(detail.order.status) : false;
  const cancellable = detail ? CANCELLABLE.has(detail.order.status) : false;
  const allocatable = detail ? ALLOCATABLE.has(detail.order.status) : false;
  const routable = detail ? ROUTABLE.has(detail.order.status) : false;
  const reallocateable = detail ? REALLOCATABLE.has(detail.order.status) : false;
  const releasable = detail ? RELEASABLE.has(detail.order.status) : false;
  const activePickingTask = useMemo(() => {
    const task = pickingDetail?.task;
    if (!task) return null;
    const status = String(task.status);
    return ACTIVE_PICKING_TASK_STATUSES.has(status) ? task : null;
  }, [pickingDetail]);
  const routeReady = routeDetail?.active_route?.status === "ready";
  const routeLockedByPicking = activePickingTask != null;
  const canPreviewRoute = routable && !routeLockedByPicking;
  const canCommitRoute = routable && !routeReady && !routeLockedByPicking;
  const canRecalculateRoute = routable && !!routeDetail?.active_route && !routeLockedByPicking;
  const routingHint = routeLockedByPicking
    ? t("outboundCore.routing.pdaTaskBlocksRoute", {
        taskNo: String(activePickingTask?.task_no ?? ""),
      })
    : routeReady
      ? t("outboundCore.routing.routeReadyHint")
      : `${t("outboundCore.routing.noInventoryChange")} · ${t("outboundCore.routing.noPdaYet")}`;

  const onRoutingPreview = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.routingPreview?.({
        orderId: detail.order.id,
        strategyCode: routeStrategy,
      });
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setRoutePreview(res.data);
      setNotice(t("outboundCore.routing.previewOk", { stops: res.data.stopCount }));
      expandResults("routeStops");
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onRoutingCommit = async () => {
    if (!detail) return;
    if (!window.confirm(t("outboundCore.routing.confirmCommit"))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.routingCommit?.({
        orderId: detail.order.id,
        strategyCode: routeStrategy,
        previewToken: routePreview?.previewToken ?? null,
        actor: actor.trim() || null,
      });
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("outboundCore.routing.commitOk", { routeNo: res.data.routeNo }));
      setRoutePreview(null);
      collapseResults("routeStops", "stopAllocs");
      await loadDetail(detail.order.id);
      await loadList(cursor);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onRoutingRecalculate = async () => {
    if (!detail) return;
    if (!window.confirm(t("outboundCore.routing.confirmRecalculate"))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.routingRecalculate?.({
        orderId: detail.order.id,
        actor: actor.trim() || null,
        reason: "manual_recalculate",
      });
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("outboundCore.routing.recalculateOk", { routeNo: res.data.routeNo }));
      setRoutePreview(null);
      collapseResults("routeStops", "stopAllocs");
      await loadDetail(detail.order.id);
      await loadList(cursor);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onPickingCreate = async () => {
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.pickingTaskCreate?.({
        outboundOrderId: detail.order.id,
        actor: actor.trim() || null,
      });
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("outboundCore.picking.createOk", { taskNo: res.data.taskNo }));
      await loadDetail(detail.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  /** B: chain allocate → route → create task with one preview confirm.
   * One-click always allows partial allocation so shortage does not pause the order;
   * no need to edit allocation lines first. */
  const onPrepareForPicking = async () => {
    if (!detail) return;
    const orderId = detail.order.id;
    const actorName = actor.trim() || null;
    /** Force partial so shortage still yields allocated + route + task. */
    const prepareAllowPartial = true;
    setBusy(true);
    setError(null);
    setDetailTab("ops");
    try {
      const needsAlloc = detail.order.status === "ready";
      let previewSummary = "";
      let shortageQty = 0;
      if (needsAlloc) {
        const previewRes = await api.allocationPreview?.({
          orderId,
          strategyCode,
          allowPartial: prepareAllowPartial,
        });
        if (!alive.current || !previewRes) return;
        if (!previewRes.ok) {
          showError(previewRes);
          return;
        }
        setAllocationPreview(previewRes.data);
        shortageQty = previewRes.data.totals.shortQuantity;
        if (previewRes.data.totals.plannedQuantity <= 0) {
          setError(t("outboundCore.workflow.prepareNoStock"));
          return;
        }
        previewSummary =
          shortageQty > 0
            ? t("outboundCore.workflow.prepareConfirmShortage", {
                requested: previewRes.data.totals.requestedQuantity,
                planned: previewRes.data.totals.plannedQuantity,
                short: shortageQty,
                strategy: strategyCode,
                route: routeStrategy,
              })
            : t("outboundCore.workflow.prepareConfirm", {
                requested: previewRes.data.totals.requestedQuantity,
                planned: previewRes.data.totals.plannedQuantity,
                short: shortageQty,
                strategy: strategyCode,
                route: routeStrategy,
              });
      } else {
        previewSummary = t("outboundCore.workflow.finishRouteConfirm", {
          route: routeStrategy,
        });
      }
      if (!window.confirm(previewSummary)) return;

      if (needsAlloc) {
        const commitRes = await api.allocationCommit?.({
          orderId,
          strategyCode,
          allowPartial: prepareAllowPartial,
          expectedOrderUpdatedAt: detail.order.updated_at,
          actor: actorName,
        });
        if (!alive.current || !commitRes) return;
        if (!commitRes.ok) {
          showError(commitRes);
          return;
        }
        setAllocationPreview(null);
        shortageQty = commitRes.data.totals.shortageQuantity;
        if (commitRes.data.orderStatus === "on_hold" || commitRes.data.outcome === "shortage") {
          setNotice(
            t("outboundCore.workflow.prepareShortage", {
              runNo: commitRes.data.runNo,
              short: shortageQty,
            }),
          );
          await loadDetail(orderId);
          await loadList(cursor);
          return;
        }
      }

      const routeRes = await api.routingCommit?.({
        orderId,
        strategyCode: routeStrategy,
        previewToken: null,
        actor: actorName,
      });
      if (!alive.current || !routeRes) return;
      if (!routeRes.ok) {
        showError(routeRes);
        await loadDetail(orderId);
        return;
      }

      const pickRes = await api.pickingTaskCreate?.({
        outboundOrderId: orderId,
        actor: actorName,
      });
      if (!alive.current || !pickRes) return;
      if (!pickRes.ok) {
        showError(pickRes);
        await loadDetail(orderId);
        return;
      }

      setRoutePreview(null);
      setNotice(
        shortageQty > 0
          ? t("outboundCore.workflow.prepareOkPartial", {
              routeNo: routeRes.data.routeNo,
              taskNo: pickRes.data.taskNo,
              short: shortageQty,
            })
          : t("outboundCore.workflow.prepareOk", {
              routeNo: routeRes.data.routeNo,
              taskNo: pickRes.data.taskNo,
            }),
      );
      await loadDetail(orderId);
      await loadList(cursor);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const nextAction = detail
    ? resolveOutboundNextAction({
        status: detail.order.status,
        routeReady,
        hasPickingTask: pickingDetail?.task != null,
        pickingTaskActive: activePickingTask != null,
      })
    : null;

  const runNextAction = async () => {
    if (!detail || !nextAction) return;
    switch (nextAction.kind) {
      case "set_ready":
        await onSetReady();
        return;
      case "prepare_picking":
      case "finish_route_and_task":
        await onPrepareForPicking();
        return;
      case "create_task":
        await onPickingCreate();
        return;
      case "assign_or_start":
        setDetailTab("ops");
        setNotice(t("outboundCore.workflow.assignOrStartHint"));
        return;
      case "open_shipment":
        onOpenShipmentConfirmation?.(detail.order.id);
        return;
      case "release_hold":
        await onRelease();
        return;
      default:
        return;
    }
  };

  const onPickingAssign = async () => {
    if (!pickingDetail) return;
    const device = selectedDevice;
    const deviceId = (device?.device_id ?? pickDeviceId).trim();
    if (!deviceId) {
      setError(t("outboundCore.picking.deviceRequired"));
      return;
    }
    const operatorName = (device?.device_name ?? deviceId).trim();
    const operatorId = deviceId;
    const taskId = Number(pickingDetail.task.id);
    const status = String(pickingDetail.task.status);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      // Step 1: if still running, pause first so reassignment is allowed.
      if (status === "in_progress") {
        const pauseRes = await api.pickingTaskPause?.({
          taskId,
          reason: "supervisor_request",
          actor: actor.trim() || null,
        });
        if (!alive.current || !pauseRes) return;
        if (!pauseRes.ok) {
          showError(pauseRes);
          return;
        }
      }

      const assignRes = await api.pickingTaskAssign?.({
        taskId,
        operatorId,
        operatorName,
        deviceId,
        actor: actor.trim() || null,
      });
      if (!alive.current || !assignRes) return;
      if (!assignRes.ok) {
        showError(assignRes);
        return;
      }
      setNotice(t("outboundCore.picking.assignOk", { operator: operatorName, device: deviceId }));
      await loadDetail(detail!.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onPickingStart = async () => {
    if (!pickingDetail) return;
    const taskId = Number(pickingDetail.task.id);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      // Step 3: start (created/assigned/paused → in_progress).
      const startRes = await api.pickingTaskStart?.({
        taskId,
        actor: actor.trim() || null,
      });
      if (!alive.current || !startRes) return;
      if (!startRes.ok) {
        showError(startRes);
        return;
      }
      setNotice(t("outboundCore.picking.startOk"));
      await loadDetail(detail!.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onPickingPause = async () => {
    if (!pickingDetail) return;
    const taskId = Number(pickingDetail.task.id);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.pickingTaskPause?.({
        taskId,
        reason: "supervisor_request",
        actor: actor.trim() || null,
      });
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("outboundCore.picking.pauseOk"));
      await loadDetail(detail!.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onPickingResume = async () => {
    if (!pickingDetail) return;
    const taskId = Number(pickingDetail.task.id);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.pickingTaskResume?.({
        taskId,
        actor: actor.trim() || null,
      });
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      setNotice(t("outboundCore.picking.resumeOk"));
      await loadDetail(detail!.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onPickingComplete = async () => {
    if (!pickingDetail || !detail) return;
    const taskId = Number(pickingDetail.task.id);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const fresh = await api.pickingTaskDetail?.(taskId);
      if (!alive.current || !fresh) return;
      if (!fresh.ok) {
        showError(fresh);
        return;
      }
      setPickingDetail(fresh.data);
      const status = String(fresh.data.task.status);
      if (!["in_progress", "paused"].includes(status)) {
        completeDialog.closeDialog();
        showError({
          ok: false,
          error: {
            code: "VALIDATION_ERROR",
            message:
              status === "assigned" || status === "created"
                ? "TASK_NOT_STARTED"
                : status === "stale" || status === "conflict"
                  ? "TASK_STALE"
                  : status === "completed" || status === "completed_with_shortage"
                    ? "TASK_ALREADY_COMPLETED"
                    : "TASK_NOT_COMPLETABLE",
          },
        });
        return;
      }
      const res = await api.pickingTaskComplete?.({
        taskId,
        actor: actor.trim() || null,
        deviceId: String(fresh.data.task.assigned_device_id ?? "").trim() || null,
        recordRemainingAsShortage: true,
      });
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      completeDialog.closeDialog();
      const shortageCount = res.data.shortageItems?.length ?? 0;
      setNotice(
        t("outboundCore.picking.completeOk", {
          status: translateCode(t, "common.status", res.data.status),
          shortage: shortageCount > 0 ? t("outboundCore.picking.shortageRecorded", { count: shortageCount }) : "",
        }),
      );
      await loadDetail(detail!.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const onPickingReopen = async () => {
    if (!pickingDetail || !detail) return;
    if (!window.confirm(t("outboundCore.picking.reopenConfirm"))) return;
    const taskId = Number(pickingDetail.task.id);
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.pickingTaskReopen?.({
        taskId,
        actor: actor.trim() || null,
        reason: "host_verification",
      });
      if (!alive.current || !res) return;
      if (!res.ok) {
        showError(res);
        return;
      }
      completeDialog.closeDialog();
      setNotice(t("outboundCore.picking.reopenOk"));
      await loadDetail(detail.order.id);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <div className="outbound-page">
      <header className="outbound-page__toolbar">
        <h2>{t("outboundCore.title")}</h2>
        <div className="outbound-page__actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              resetCreateForm();
              setShowCreateForm((v) => !v);
            }}
          >
            {t("outboundCore.newManualOrder")}
          </button>
          <button type="button" disabled={busy} onClick={() => setShowStagingPanel((v) => !v)}>
            {showStagingPanel ? t("common.close") : t("outboundCore.stagingOrders")}
          </button>
          <button
            type="button"
            className={filterConflictOnly ? "is-active" : undefined}
            disabled={busy}
            onClick={() => setFilterConflictOnly((v) => !v)}
          >
            {t("outboundCore.conflictsOnly")}
          </button>
          <button type="button" disabled={busy} onClick={() => void loadList(cursor)}>
            {t("outboundCore.refresh")}
          </button>
        </div>
      </header>

      <FeedbackStack error={error} notice={notice} />

      <div className="erp-sync-filters">
        <label>
          {t("outboundCore.filterStatus")}
          <select
            value={filterStatus}
            disabled={filterConflictOnly}
            onChange={(e) => setFilterStatus(e.target.value as OutboundOrderCoreStatus | "")}
          >
            <option value="">{t("inventoryAudit.erpSync.allStatuses")}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("outboundCore.filterWarehouse")}
          <select
            value={filterWarehouseId}
            onChange={(e) => setFilterWarehouseId(e.target.value ? Number(e.target.value) : "")}
          >
            <option value="">{t("inventoryAudit.erpSync.allWarehouses")}</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} — {w.name}
              </option>
            ))}
          </select>
        </label>
        <label className="erp-sync-search">
          {t("inventoryAudit.erpSync.search")}
          <input value={filterSearch} onChange={(e) => setFilterSearch(e.target.value)} />
        </label>
        <div className="outbound-page__actor muted">
          {t("outboundCore.actorLabel")}: {actor || "—"}
        </div>
      </div>

      {showStagingPanel ? (
        <StagingOrdersPanel
          open
          onClose={() => setShowStagingPanel(false)}
          client={api}
          onPromoted={({ orderId, orderNo }) => {
            setShowStagingPanel(false);
            setNotice(t("inventoryAudit.erpSync.promoteSuccess", { orderNo }));
            void (async () => {
              await loadList(null);
              await loadDetail(orderId);
            })();
          }}
        />
      ) : (
        <>
      {showCreateForm ? (
        <section className="outbound-page__add">
          <h3>{t("outboundCore.newManualOrder")}</h3>
          <label>
            {t("outbound.warehouse")}
            <select
              value={createWarehouseId}
              onChange={(e) => setCreateWarehouseId(e.target.value ? Number(e.target.value) : "")}
            >
              <option value="">{t("outboundCore.selectWarehouse")}</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.code} — {w.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("outboundCore.customerName")}
            <input value={createCustomerName} onChange={(e) => setCreateCustomerName(e.target.value)} />
          </label>
          <label>
            {t("outboundCore.customerCode")}
            <input value={createCustomerCode} onChange={(e) => setCreateCustomerCode(e.target.value)} />
          </label>
          <label>
            {t("outboundCore.requiredShipDate")}
            <input
              type="date"
              value={createRequiredShipDate}
              onChange={(e) => setCreateRequiredShipDate(e.target.value)}
            />
          </label>
          <label>
            {t("outbound.remark")}
            <input value={createNotes} onChange={(e) => setCreateNotes(e.target.value)} />
          </label>

          <label>
            {t("outbound.productSearch")}
            <div className="outbound-page__row">
              <input
                value={productQuery}
                onChange={(e) => setProductQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void onSearchProduct();
                }}
              />
              <button type="button" onClick={() => void onSearchProduct()}>
                {t("outbound.search")}
              </button>
            </div>
          </label>
          {productHits.length > 0 ? (
            <select
              value={selectedProduct?.productId ?? ""}
              onChange={(e) => {
                const id = Number(e.target.value);
                setSelectedProduct(productHits.find((p) => p.productId === id) ?? null);
              }}
            >
              {productHits.map((p) => (
                <option key={p.productId} value={p.productId}>
                  {p.reference} — {p.name}
                </option>
              ))}
            </select>
          ) : null}
          <label>
            {t("outbound.qty")}
            <input value={lineQty} onChange={(e) => setLineQty(e.target.value)} />
          </label>
          <button type="button" disabled={!selectedProduct} onClick={onAddDraftLine}>
            {t("outboundCore.addLine")}
          </button>

          {draftLines.length > 0 ? (
            <table className="import-page__table">
              <thead>
                <tr>
                  <th>{t("outbound.productSearch")}</th>
                  <th>{t("outbound.qty")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {draftLines.map((line, index) => (
                  <tr key={`${line.productId}-${index}`}>
                    <td>
                      {line.reference} — {line.name}
                    </td>
                    <td>{line.orderedQuantity}</td>
                    <td>
                      <button type="button" onClick={() => onRemoveDraftLine(index)}>
                        {t("outbound.remove")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}

          <button
            type="button"
            disabled={busy || !createWarehouseId || draftLines.length === 0}
            onClick={() => void onSubmitCreate()}
          >
            {t("outboundCore.submitCreate")}
          </button>
        </section>
      ) : null}

      <div className="outbound-page__body">
        <aside className="outbound-page__list" aria-label={t("outboundCore.orders")}>
          <h3>{t("outboundCore.orders")}</h3>
          {!list || list.rows.length === 0 ? (
            <p>{t("outbound.emptyList")}</p>
          ) : (
            <ul>
              {list.rows.map((o) => {
                const title = formatOrderListTitle(
                  o.customer_name,
                  o.required_ship_date ?? o.order_date,
                  o.order_no,
                  language,
                );
                return (
                <li key={o.id}>
                  <button
                    type="button"
                    className={detail?.order.id === o.id ? "is-active" : undefined}
                    onClick={() => void loadDetail(o.id)}
                  >
                    <strong>{title}</strong>
                    {title !== o.order_no ? <span className="muted">{o.order_no}</span> : null}
                    <span>{statusLabel(o.status)}</span>
                  </button>
                </li>
                );
              })}
            </ul>
          )}
          <div className="erp-sync-pager">
            <button type="button" disabled={cursorStack.length === 0} onClick={listBack}>
              {t("inventoryAudit.erpSync.back")}
            </button>
            <button type="button" disabled={!list?.hasMore} onClick={listNext}>
              {t("inventoryAudit.erpSync.next")}
            </button>
          </div>
        </aside>

        <main className="outbound-page__detail">
          {!detail ? (
            <p>{t("outbound.selectOrder")}</p>
          ) : (
            <>
              <section className="outbound-workflow-strip" aria-label={t("outboundCore.workflow.stripAria")}>
                <div className="outbound-workflow-strip__status">
                  <strong>{statusLabel(detail.order.status)}</strong>
                  <span className="muted">
                    {detail.order.order_no}
                    {originalOrderNoFrom(detail.order)
                      ? ` · ${t("outboundCore.originalOrderNo")} ${originalOrderNoFrom(detail.order)}`
                      : ""}
                  </span>
                  {nextAction ? (
                    <p className="outbound-workflow-strip__hint muted">
                      {t(`outboundCore.${nextAction.hintKey}`)}
                    </p>
                  ) : null}
                </div>
                <div className="outbound-workflow-strip__actions">
                  {nextAction && nextAction.kind !== "none" ? (
                    <button
                      type="button"
                      className="outbound-workflow-strip__primary"
                      disabled={busy}
                      onClick={() => void runNextAction()}
                    >
                      {t(`outboundCore.${nextAction.labelKey}`)}
                    </button>
                  ) : null}
                  {onOpenShipmentConfirmation &&
                  ["allocated", "picking", "partially_picked", "picked", "shipping", "partially_shipped"].includes(
                    detail.order.status,
                  ) ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onOpenShipmentConfirmation(detail.order.id)}
                    >
                      {t("outboundCore.workflow.openShipment")}
                    </button>
                  ) : null}
                </div>
              </section>

              <div className="outbound-detail-tabs" role="tablist" aria-label={t("outboundCore.workflow.tabsAria")}>
                {(
                  [
                    ["info", "workflow.tabInfo"],
                    ["ops", "workflow.tabOps"],
                    ["history", "workflow.tabHistory"],
                  ] as const
                ).map(([id, labelKey]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={detailTab === id}
                    className={detailTab === id ? "is-active" : undefined}
                    onClick={() => setDetailTab(id)}
                  >
                    {t(`outboundCore.${labelKey}`)}
                  </button>
                ))}
              </div>

              {detailTab === "info" ? (
                <>
              <section className="outbound-page__meta">
                <p>
                  {t("outbound.orderNo")}: <code>{detail.order.order_no}</code>
                </p>
                <p>
                  {t("outbound.status")}: {statusLabel(detail.order.status)}
                </p>
                <p>{t("outboundCore.orderType")}: {t(`outboundCore.orderTypeValues.${detail.order.order_type}`)}</p>
                <label>
                  {t("outboundCore.originalOrderNo")}
                  <input value={originalOrderNoFrom(detail.order)} readOnly />
                </label>
                {detail.order.on_hold_reason ? (
                  <p>
                    {t("outboundCore.onHoldReason")}: {detail.order.on_hold_reason}
                  </p>
                ) : null}
                {detail.order.cancelled_reason ? (
                  <p>
                    {t("outboundCore.cancelledReason")}: {detail.order.cancelled_reason}
                  </p>
                ) : null}

                <label>
                  {t("outboundCore.customerName")}
                  <input
                    value={editCustomerName}
                    disabled={!headerEditable || busy}
                    onChange={(e) => setEditCustomerName(e.target.value)}
                  />
                </label>
                <label>
                  {t("outboundCore.customerCode")}
                  <input
                    value={editCustomerCode}
                    disabled={!headerEditable || busy}
                    onChange={(e) => setEditCustomerCode(e.target.value)}
                  />
                </label>
                <label>
                  {t("outboundCore.requiredShipDate")}
                  <input
                    type="date"
                    value={editRequiredShipDate}
                    disabled={!headerEditable || busy}
                    onChange={(e) => setEditRequiredShipDate(e.target.value)}
                  />
                </label>
                <label>
                  {t("outbound.remark")}
                  <input
                    value={editNotes}
                    disabled={!headerEditable || busy}
                    onChange={(e) => setEditNotes(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  disabled={!headerEditable || busy}
                  onClick={() => void onSaveHeader()}
                >
                  {t("outboundCore.saveHeader")}
                </button>
                {!headerEditable ? (
                  <p className="muted">{t("outboundCore.headerNotEditable")}</p>
                ) : null}
              </section>

              <div className="outbound-page__actions">
                <button
                  type="button"
                  disabled={busy || detail.order.status !== "draft"}
                  onClick={() => void onSetReady()}
                  title={
                    detail.order.status !== "draft" ? t("outboundCore.setReadyOnlyDraft") : undefined
                  }
                >
                  {t("outboundCore.setReady")}
                </button>
                <button
                  type="button"
                  disabled={busy || !holdable}
                  onClick={() => void onHold()}
                  title={!holdable ? t("outboundCore.holdUnavailable") : t("outboundCore.holdHint")}
                >
                  {t("outboundCore.hold")}
                </button>
                <button
                  type="button"
                  disabled={busy || detail.order.status !== "on_hold"}
                  onClick={() => void onRelease()}
                >
                  {t("outboundCore.release")}
                </button>
                <button
                  type="button"
                  disabled={busy || !cancellable}
                  onClick={() => void onCancel()}
                  title={!cancellable ? t("outboundCore.cancelUnavailable") : undefined}
                >
                  {t("outbound.cancel")}
                </button>
              </div>

              <section className="outbound-page__items">
                <ResultBlockHead
                  title={t("outbound.items")}
                  open={resultOpen.items}
                  onToggle={() => toggleResult("items")}
                />
                <ResultBlockBody
                  open={resultOpen.items}
                  summary={t("outboundCore.itemsCollapsed", { count: detail.items.length })}
                >
                  <table className="import-page__table">
                    <thead>
                      <tr>
                        <th>{t("outbound.productSearch")}</th>
                        <th>{t("outboundCore.orderedQty")}</th>
                        <th>{t("outboundCore.qtyAllocated")}</th>
                        <th>{t("outboundCore.qtyPicked")}</th>
                        <th>{t("outboundCore.qtyShipped")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.items.map((item) => (
                        <tr key={item.id}>
                          <td>
                            {item.product_reference} — {item.product_name}
                          </td>
                          <td>{item.ordered_quantity}</td>
                          <td>{item.allocated_quantity}</td>
                          <td>{item.picked_quantity}</td>
                          <td>{item.shipped_quantity}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ResultBlockBody>
              </section>
                </>
              ) : null}

              {detailTab === "ops" ? (
                <>
              <section className="outbound-page__items">
                {allocationPreview || (allocationDetail && allocationDetail.allocations.length > 0) ? (
                  <ResultBlockHead
                    title={t("outboundCore.allocation.title")}
                    open={resultOpen.allocation}
                    onToggle={() => toggleResult("allocation")}
                  />
                ) : (
                  <h3>{t("outboundCore.allocation.title")}</h3>
                )}
                <div className="erp-sync-filters">
                  <label>
                    {t("outboundCore.allocation.strategy")}
                    <select
                      value={strategyCode}
                      disabled={busy}
                      onChange={(e) => setStrategyCode(e.target.value as AllocationStrategyCode)}
                    >
                      {ALLOCATION_STRATEGIES.map((s) => (
                        <option key={s} value={s}>
                          {t(`outboundCore.allocation.strategies.${s}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={allowPartial}
                      disabled={busy}
                      onChange={(e) => setAllowPartial(e.target.checked)}
                    />{" "}
                    {t("outboundCore.allocation.allowPartial")}
                  </label>
                </div>
                <div className="outbound-page__actions">
                  <button type="button" disabled={busy || !detail} onClick={() => void onAllocationPreview()}>
                    {t("outboundCore.allocation.preview")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !allocatable}
                    onClick={() => void onAllocationCommit()}
                  >
                    {t("outboundCore.allocation.commit")}
                  </button>
                  <button type="button" disabled={busy || !releasable} onClick={() => void onAllocationRelease()}>
                    {t("outboundCore.allocation.release")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !reallocateable}
                    onClick={() => void onAllocationRecalculate()}
                  >
                    {t("outboundCore.allocation.recalculate")}
                  </button>
                </div>

                {allocationPreview ? (
                  <div className="import-page__notice">
                    <p>
                      {t("outboundCore.allocation.previewSummary", {
                        requested: allocationPreview.totals.requestedQuantity,
                        planned: allocationPreview.totals.plannedQuantity,
                        short: allocationPreview.totals.shortQuantity,
                      })}
                    </p>
                    {allocationPreview.totals.shortQuantity > 0 ? (
                      <p className="outbound-allocation-shortage-hint">
                        {t("outboundCore.allocation.shortageLinesHint", {
                          count: allocationPreview.lines.filter((l) => l.shortQuantity > 0).length,
                          short: allocationPreview.totals.shortQuantity,
                        })}
                      </p>
                    ) : null}
                    {resultOpen.allocation ? (
                      <div className="outbound-allocation-preview-table">
                        <table className="import-page__table">
                          <thead>
                            <tr>
                              <th>{t("common.sku")}</th>
                              <th>{t("outboundCore.allocation.productName")}</th>
                              <th>{t("outboundCore.allocation.pickLocation")}</th>
                              <th>{t("outboundCore.allocation.requested")}</th>
                              <th>{t("outboundCore.allocation.available")}</th>
                              <th>{t("outboundCore.allocation.planned")}</th>
                              <th>{t("outboundCore.allocation.short")}</th>
                              <th>{t("outboundCore.allocation.reason")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {[...allocationPreview.lines]
                              .sort((a, b) => {
                                if (a.shortQuantity !== b.shortQuantity) {
                                  return b.shortQuantity - a.shortQuantity;
                                }
                                return a.orderLineId - b.orderLineId;
                              })
                              .map((line) => {
                                const item = detail.items.find((it) => it.id === line.orderLineId);
                                const available = allocationAvailableQty(line);
                                const reason =
                                  line.shortQuantity <= 0
                                    ? "—"
                                    : available <= 0
                                      ? t("outboundCore.allocation.shortBecauseNone")
                                      : t("outboundCore.allocation.shortBecauseAvailable", {
                                          available,
                                          planned: line.plannedQuantity,
                                          requested: line.requestedQuantity,
                                        });
                                return (
                                  <tr
                                    key={line.orderLineId}
                                    className={line.shortQuantity > 0 ? "is-short" : undefined}
                                  >
                                    <td>{item?.product_reference ?? "—"}</td>
                                    <td>{item?.product_name ?? "—"}</td>
                                    <td>{allocationLocationText(line)}</td>
                                    <td>{line.requestedQuantity}</td>
                                    <td>{available}</td>
                                    <td>{line.plannedQuantity}</td>
                                    <td>{line.shortQuantity}</td>
                                    <td>{reason}</td>
                                  </tr>
                                );
                              })}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {allocationDetail && allocationDetail.allocations.length > 0 ? (
                  <ResultBlockBody
                    open={resultOpen.allocation}
                    summary={t("outboundCore.allocationCollapsed", {
                      count: allocationDetail.allocations.length,
                    })}
                  >
                      <table className="import-page__table">
                        <thead>
                          <tr>
                            <th>{t("outboundCore.allocation.allocationNo")}</th>
                            <th>{t("outbound.location")}</th>
                            <th>{t("outbound.qty")}</th>
                            <th>{t("outboundCore.allocation.status")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {allocationDetail.allocations.map((a) => (
                            <tr key={a.id}>
                              <td>{a.allocation_no}</td>
                              <td>{a.location_code}</td>
                              <td>{a.quantity}</td>
                              <td>{translateCode(t, "common.status", a.status)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      {allocationDetail.runs.length > 0 ? (
                        <>
                          <h4>{t("outboundCore.allocation.runs")}</h4>
                          <ul className="erp-sync-events">
                            {allocationDetail.runs.map((run) => (
                              <li key={run.id}>
                                {run.run_no} —{" "}
                                {translateCode(
                                  t,
                                  "outboundCore.allocation.strategies",
                                  run.strategy_code,
                                )}{" "}
                                — {translateCode(t, "common.status", run.status)} (
                                {run.allocated_quantity_total}/{run.requested_quantity_total})
                              </li>
                            ))}
                          </ul>
                        </>
                      ) : null}
                    </ResultBlockBody>
                ) : (
                  <p>{t("outboundCore.allocation.noAllocations")}</p>
                )}
              </section>

              {showSmartPicking ? (
                <SmartPickingPlanPanel
                  orderId={detail.order.id}
                  warehouseId={detail.order.warehouse_id}
                  client={api}
                  disabled={busy}
                  onCommitted={() => void loadDetail(detail.order.id)}
                />
              ) : null}

              <section className="outbound-page__items">
                <h3>{t("outboundCore.routing.title")}</h3>
                <p className="muted">{routingHint}</p>
                <div className="erp-sync-filters">
                  <label>
                    {t("outboundCore.routing.strategy")}
                    <select
                      value={routeStrategy}
                      disabled={busy}
                      onChange={(e) => setRouteStrategy(e.target.value as RouteStrategyCode)}
                    >
                      {ROUTING_STRATEGIES.map((s) => (
                        <option key={s} value={s}>
                          {t(`outboundCore.routing.strategies.${s}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="outbound-page__actions">
                  <button
                    type="button"
                    disabled={busy || !canPreviewRoute}
                    title={routeLockedByPicking ? t("outboundCore.routing.pdaTaskBlocksRouteTitle") : undefined}
                    onClick={() => void onRoutingPreview()}
                  >
                    {t("outboundCore.routing.preview")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !canCommitRoute}
                    title={
                      routeReady
                        ? t("outboundCore.routing.routeAlreadyReadyTitle")
                        : routeLockedByPicking
                          ? t("outboundCore.routing.pdaTaskBlocksRouteTitle")
                          : undefined
                    }
                    onClick={() => void onRoutingCommit()}
                  >
                    {t("outboundCore.routing.commit")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !canRecalculateRoute}
                    title={routeLockedByPicking ? t("outboundCore.routing.pdaTaskBlocksRouteTitle") : undefined}
                    onClick={() => void onRoutingRecalculate()}
                  >
                    {t("outboundCore.routing.recalculate")}
                  </button>
                </div>
                {routeDetail ? (
                  <p>
                    {t("outboundCore.routing.status")}:{" "}
                    {translateCode(
                      t,
                      "outboundCore.routing.statusValues",
                      routeDetail.routing_status,
                    )}
                    {routeDetail.active_route
                      ? ` · ${String(routeDetail.active_route.route_no)} · ${translateCode(
                          t,
                          "outboundCore.routing.strategies",
                          routeDetail.active_route.strategy_code,
                        )}`
                      : ` · ${t("outboundCore.routing.noRoute")}`}
                  </p>
                ) : null}
                {routePreview ? (
                  <div>
                    <p>
                      {routePreview.heuristic ? t("outboundCore.routing.heuristic") : t("outboundCore.routing.realMap")}
                      {" · "}
                      {t("outboundCore.routing.estimatedCost")}: {routePreview.estimatedCost ?? "-"}
                      {" · "}
                      {t("outboundCore.routing.mapVersion")}: {routePreview.mapVersion.slice(0, 8)}…
                    </p>
                    <ResultBlockHead
                      title={t("outboundCore.routing.stopList")}
                      heading="h4"
                      open={resultOpen.routeStops}
                      onToggle={() => toggleResult("routeStops")}
                    />
                    <ResultBlockBody
                      open={resultOpen.routeStops}
                      summary={t("outboundCore.routeStopsCollapsed", { count: routePreview.stops.length })}
                    >
                      <ol>
                        {routePreview.stops.map((stop) => (
                          <li key={stop.sequenceNo}>
                            {stop.sequenceNo}. {stop.stopType}
                            {stop.locationCode ? ` → ${stop.locationCode}` : ""}
                            {stop.allocationCount > 0
                              ? ` (${stop.allocationCount} alloc / qty ${stop.totalQuantity})`
                              : ""}
                          </li>
                        ))}
                      </ol>
                      {routePreview.warnings.length > 0 ? (
                        <ul className="erp-sync-events">
                          {routePreview.warnings.map((w, i) => (
                            <li key={`${w.code}-${i}`}>
                              {w.code}: {w.message}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </ResultBlockBody>
                  </div>
                ) : routeDetail && routeDetail.stops.length > 0 ? (
                  <>
                    <ResultBlockHead
                      title={t("outboundCore.routing.stopList")}
                      heading="h4"
                      open={resultOpen.routeStops}
                      onToggle={() => toggleResult("routeStops")}
                    />
                    <ResultBlockBody
                      open={resultOpen.routeStops}
                      summary={t("outboundCore.routeStopsCollapsed", { count: routeDetail.stops.length })}
                    >
                      <ol>
                        {routeDetail.stops.map((stop) => (
                          <li key={String(stop.id)}>
                            {String(stop.sequence_no)}. {String(stop.stop_type)}
                            {stop.location_code_snapshot ? ` → ${String(stop.location_code_snapshot)}` : ""}
                            {Number(stop.allocation_count) > 0
                              ? ` (${String(stop.allocation_count)} / qty ${String(stop.total_quantity)})`
                              : ""}
                          </li>
                        ))}
                      </ol>
                    </ResultBlockBody>
                    <ResultBlockHead
                      title={t("outboundCore.routing.stopAllocations")}
                      heading="h4"
                      open={resultOpen.stopAllocs}
                      onToggle={() => toggleResult("stopAllocs")}
                    />
                    <ResultBlockBody
                      open={resultOpen.stopAllocs}
                      summary={t("outboundCore.stopAllocationsCollapsed", {
                        count: routeDetail.stop_allocations.length,
                      })}
                    >
                      <ul className="erp-sync-events">
                        {routeDetail.stop_allocations.map((sa) => (
                          <li key={String(sa.id)}>
                            alloc#{String(sa.allocation_id)} · {String(sa.product_reference ?? sa.product_id)} · batch{" "}
                            {String(sa.batch_no ?? "-")} · qty {String(sa.quantity)} · line#
                            {String(sa.outbound_order_line_id)}
                          </li>
                        ))}
                      </ul>
                    </ResultBlockBody>
                  </>
                ) : null}
              </section>

              <section className="outbound-page__items">
                <h3>{t("outboundCore.picking.title")}</h3>
                <p className="muted">{t("outboundCore.picking.note")}</p>
                <p className="muted">{t("outboundCore.picking.stepsHint")}</p>
                <div className="outbound-page__actions">
                  <button
                    type="button"
                    disabled={busy || detail.order.status !== "allocated" || !!pickingDetail}
                    onClick={() => void onPickingCreate()}
                  >
                    {t("outboundCore.picking.create")}
                  </button>
                </div>
                {pickingDetail ? (
                  <>
                    {["completed", "completed_with_shortage"].includes(String(pickingDetail.task.status)) ? (
                      <div className="picking-host-completed-banner">
                        <p className="picking-host-completed-banner__title">
                          {t("outboundCore.picking.pdaCompletedTitle")}
                        </p>
                        <p className="muted">{t("outboundCore.picking.pdaCompletedHint")}</p>
                        <div className="outbound-page__actions">
                          <button type="button" disabled={busy} onClick={() => void onPickingReopen()}>
                            {t("outboundCore.picking.reopenForVerification")}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => onOpenPdaPicking?.(Number(pickingDetail.task.id))}
                          >
                            {t("outboundCore.picking.openPda")}
                          </button>
                        </div>
                      </div>
                    ) : null}
                    <div className="outbound-page__picking-assign">
                      <label>
                        {t("outboundCore.picking.connectedDevice")}
                        <select
                          value={pickDeviceId}
                          disabled={busy}
                          onChange={(e) => setPickDeviceId(e.target.value)}
                        >
                          <option value="">{t("outboundCore.picking.selectDevice")}</option>
                          {assignableDevices.map((d) => {
                            const id = d.device_id.trim();
                            const name = d.device_name?.trim() ?? "";
                            const label = name && name !== id ? `${id} · ${name}` : id;
                            return (
                            <option key={d.device_id} value={d.device_id}>
                              {label}
                              {d.last_seen_at
                                ? ` · ${t("outboundCore.picking.lastSeen")} ${formatDateTime(d.last_seen_at, language) || d.last_seen_at}`
                                : ""}
                            </option>
                            );
                          })}
                        </select>
                      </label>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void loadConnectedDevices()}
                      >
                        {t("outboundCore.picking.refreshDevices")}
                      </button>
                    </div>
                    {assignableDevices.length === 0 ? (
                      <p className="muted">{t("outboundCore.picking.noConnectedDevices")}</p>
                    ) : null}
                    <ol className="outbound-page__picking-steps">
                      <li>
                        <button
                          type="button"
                          disabled={busy || String(pickingDetail.task.status) !== "in_progress"}
                          onClick={() => void onPickingPause()}
                        >
                          1. {t("outboundCore.picking.pause")}
                        </button>
                        <span className="muted">{t("outboundCore.picking.step1Hint")}</span>
                      </li>
                      <li>
                        <button
                          type="button"
                          disabled={
                            busy ||
                            !pickDeviceId ||
                            assignableDevices.length === 0 ||
                            ["completed", "completed_with_shortage", "cancelled"].includes(
                              String(pickingDetail.task.status),
                            )
                          }
                          onClick={() => void onPickingAssign()}
                        >
                          2. {t("outboundCore.picking.assign")}
                        </button>
                        <span className="muted">{t("outboundCore.picking.step2Hint")}</span>
                      </li>
                      <li>
                        <button
                          type="button"
                          disabled={
                            busy ||
                            !["created", "assigned", "paused"].includes(String(pickingDetail.task.status))
                          }
                          onClick={() => void onPickingStart()}
                        >
                          3. {t("outboundCore.picking.start")}
                        </button>
                        <span className="muted">{t("outboundCore.picking.step3Hint")}</span>
                      </li>
                    </ol>
                    <div className="outbound-page__actions">
                      {String(pickingDetail.task.status) === "paused" ? (
                        <button type="button" disabled={busy} onClick={() => void onPickingResume()}>
                          {t("outboundCore.picking.resume")}
                        </button>
                      ) : null}
                      {!completeDialog.open &&
                      ["in_progress", "paused"].includes(String(pickingDetail.task.status)) ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={completeDialog.openDialog}
                        >
                          {t("outboundCore.picking.complete")}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onOpenPdaPicking?.(Number(pickingDetail.task.id))}
                      >
                        {t("outboundCore.picking.openPda")}
                      </button>
                    </div>
                    {completeDialog.open ? (
                      <PickingCompleteConfirmPanel
                        detail={pickingDetail}
                        busy={busy}
                        variant="host"
                        onCancel={completeDialog.closeDialog}
                        onConfirm={() => void onPickingComplete()}
                      />
                    ) : null}
                    <p className="muted">{t("outboundCore.picking.completeHint")}</p>
                    <p>
                      {t("outboundCore.picking.taskNo")}: {String(pickingDetail.task.task_no)} ·{" "}
                      {t("outboundCore.picking.status")}:{" "}
                      {translateCode(t, "common.status", pickingDetail.task.status)} ·{" "}
                      {t("outboundCore.picking.operator")}:{" "}
                      {String(pickingDetail.task.assigned_operator_name ?? "-")} ·{" "}
                      {t("outboundCore.picking.device")}:{" "}
                      {String(pickingDetail.task.assigned_device_id ?? "-")}
                    </p>
                  </>
                ) : (
                  <p>{t("outboundCore.picking.noTask")}</p>
                )}
              </section>
                </>
              ) : null}

              {detailTab === "history" ? (
                <>
              <section className="outbound-page__items">
                <h3>{t("outboundCore.events")}</h3>
                <ul className="erp-sync-events">
                  {detail.events.map((ev) => (
                    <li key={ev.id}>{formatOutboundOrderEventLine(ev, t)}</li>
                  ))}
                </ul>
              </section>

              {detail.relations.length > 0 ? (
                <section className="outbound-page__items">
                  <h3>{t("outboundCore.relations")}</h3>
                  <ul className="erp-sync-events">
                    {detail.relations.map((rel) => (
                      <li key={rel.id}>{formatOutboundOrderRelationLine(rel, t)}</li>
                    ))}
                  </ul>
                </section>
              ) : null}
                </>
              ) : null}
            </>
          )}
        </main>
      </div>
        </>
      )}
    </div>
  );
}
