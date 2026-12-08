/**
 * Preload — whitelist only. No Node or SQL exposure to the renderer.
 */
import { app, contextBridge, ipcRenderer } from "electron";
import { IpcChannels, type IpcResult } from "../src/shared/ipc.js";
import type { WarehouseMapWarehouse } from "../src/services/warehouseMapTypes.js";
import type {
  WarehouseMapLocationDetail,
  WarehouseMapZoneView,
} from "../src/services/warehouseMapTypes.js";
import type { ProductSearchResult } from "../src/services/productSearchTypes.js";
import type { Product } from "../src/db/types.js";
import type {
  AuditExportCsvResult,
  RunWarehouseAuditInput,
  WarehouseAuditResult,
} from "../src/services/audit/auditTypes.js";
import type {
  ProductFieldMapping,
  ProductImportCommitResult,
  ProductImportMode,
  ProductImportParseResult,
  ProductImportPreviewResult,
} from "../src/services/productImport/importTypes.js";
import type {
  InventoryFieldMapping,
  InventoryImportCommitResult,
  InventoryImportMode,
  InventoryImportParseResult,
  InventoryImportPreviewPage,
  InventoryImportRowFilter,
} from "../src/services/inventoryImport/inventoryImportTypes.js";
import type { InventoryChangedPayload } from "../src/shared/inventoryChanged.js";
import type {
  InboundOrderStatus,
} from "../src/services/inbound/inboundTypes.js";
import type {
  TransferOrderStatus,
} from "../src/services/transfer/transferTypes.js";
import type {
  OutboundOrderStatus,
} from "../src/services/outbound/outboundTypes.js";
import type {
  CreateManualOutboundOrderInput,
  OutboundOrderCoreFilter,
  UpdateOutboundOrderCoreInput,
} from "../src/services/outbound/outboundOrderCoreTypes.js";
import type {
  AllocationStrategyCode,
  CommitAllocationInput,
  ManualAllocationOverride,
  ReallocateInput,
  ReleaseAllocationInput,
} from "../src/services/allocation/allocationTypes.js";
import type {
  CommitRouteInput,
  RouteStrategyCode,
} from "../src/services/routing/routingTypes.js";
import type { PauseReasonCode } from "../src/services/picking/pickingTypes.js";
import type {
  StocktakeItemFilter,
  StocktakeOrderStatus,
  StocktakeScopeType,
} from "../src/services/stocktake/stocktakeTypes.js";
import type {
  LabelExportResult,
  LabelJobEstimate,
  LabelJobRequest,
  LabelPreviewResult,
  LabelPrintResult,
  SystemPrinterInfo,
} from "../src/services/printing/labelTypes.js";
import type {
  ArrangeOptions,
  BatchEditableBlock,
  BatchEditResult,
  CreateBackupResult,
  DiffRef,
  ExportTemplate,
  ExportTemplateDraft,
  FloorMapBlock,
  FloorMapBlockEditInput,
  FloorMapCell,
  FloorMapDiffResult,
  FloorMapDiffSummary,
  FloorMapDraftSavePayload,
  FloorMapEditOptions,
  FloorMapExportPdfOptions,
  FloorMapExportPngOptions,
  FloorMapGuide,
  FloorMapGuideDraft,
  FloorMapLayerStocktakeData,
  FloorMapLayout,
  FloorMapLayoutDraft,
  FloorMapOverviewData,
  FloorMapSearchResult,
  FloorMapStatistics,
  FloorMapViewState,
  GenerateFloorMapOptions,
  LayoutValidationIssue,
  PublishDraftResult,
  PublishHighRiskFlags,
  RestoreBackupResult,
  WarehouseMapBackground,
  WarehouseMapLayoutVersion,
} from "../src/services/warehouseFloorMap/types.js";
import type {
  ExportLayoutOptions,
  ExportLayoutPngBytesResult,
  ExportLayoutResult,
} from "../src/services/warehouseFloorMap/WarehouseMapExportService.js";
import type { AppBuildInfo } from "../src/shared/appBuildInfo.js";

type CancellableResult<T extends object = Record<string, never>> =
  | { cancelled: true }
  | ({ cancelled: false } & T);

const api = {
  listWarehouses: (): Promise<IpcResult<WarehouseMapWarehouse[]>> =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_LIST),
  listAisles: (warehouseId: number): Promise<IpcResult<string[]>> =>
    ipcRenderer.invoke(IpcChannels.MAP_AISLES, warehouseId),
  listZones: (
    warehouseId: number,
    aisle: string,
  ): Promise<IpcResult<number[]>> =>
    ipcRenderer.invoke(IpcChannels.MAP_ZONES, warehouseId, aisle),
  getZoneView: (
    warehouseId: number,
    aisle: string,
    zone: number,
  ): Promise<IpcResult<WarehouseMapZoneView>> =>
    ipcRenderer.invoke(IpcChannels.MAP_ZONE_VIEW, warehouseId, aisle, zone),
  getLocationDetail: (
    locationId: number,
  ): Promise<IpcResult<WarehouseMapLocationDetail>> =>
    ipcRenderer.invoke(IpcChannels.MAP_LOCATION_DETAIL, locationId),
  searchProducts: (query: string): Promise<IpcResult<ProductSearchResult[]>> =>
    ipcRenderer.invoke(IpcChannels.PRODUCT_SEARCH, query),
  findProductByBarcode: (
    barcode: string,
  ): Promise<IpcResult<ProductSearchResult | null>> =>
    ipcRenderer.invoke(IpcChannels.PRODUCT_FIND_BY_BARCODE, barcode),
  listProducts: (): Promise<IpcResult<Product[]>> =>
    ipcRenderer.invoke(IpcChannels.PRODUCTS_LIST),
  createProduct: (input: {
    reference: string;
    name: string;
    barcode?: string | null;
  }): Promise<IpcResult<Product>> =>
    ipcRenderer.invoke(IpcChannels.PRODUCTS_CREATE, input),
  updateProduct: (
    id: number,
    input: {
      reference?: string;
      name?: string;
      barcode?: string | null;
    },
  ): Promise<IpcResult<Product>> =>
    ipcRenderer.invoke(IpcChannels.PRODUCTS_UPDATE, id, input),
  deleteProduct: (
    id: number,
  ): Promise<
    IpcResult<{
      deleted: boolean;
      reference: string;
      productLocationsRemoved: number;
    }>
  > => ipcRenderer.invoke(IpcChannels.PRODUCTS_DELETE, id),
  archiveProduct: (
    id: number,
    input?: { archivedBy?: string | null; reason?: string | null },
  ): Promise<IpcResult<Product>> =>
    ipcRenderer.invoke(IpcChannels.PRODUCTS_ARCHIVE, id, input ?? {}),
  runWarehouseAudit: (
    input?: RunWarehouseAuditInput,
  ): Promise<IpcResult<WarehouseAuditResult>> =>
    ipcRenderer.invoke(IpcChannels.AUDIT_RUN, input ?? {}),
  exportWarehouseAuditCsv: (
    result: WarehouseAuditResult,
    language?: string,
  ): Promise<IpcResult<AuditExportCsvResult>> =>
    ipcRenderer.invoke(IpcChannels.AUDIT_EXPORT_CSV, result, language),
  estimateLabels: (
    request: LabelJobRequest,
  ): Promise<IpcResult<LabelJobEstimate>> =>
    ipcRenderer.invoke(IpcChannels.LABELS_ESTIMATE, request),
  previewLabels: (
    request: LabelJobRequest,
    index?: number,
  ): Promise<IpcResult<LabelPreviewResult>> =>
    ipcRenderer.invoke(IpcChannels.LABELS_PREVIEW, request, index ?? 0),
  exportLabelsPdf: (
    request: LabelJobRequest,
  ): Promise<IpcResult<LabelExportResult>> =>
    ipcRenderer.invoke(IpcChannels.LABELS_EXPORT_PDF, request),
  printLabels: (
    request: LabelJobRequest,
  ): Promise<IpcResult<LabelPrintResult>> =>
    ipcRenderer.invoke(IpcChannels.LABELS_PRINT, request),
  listPrinters: (): Promise<IpcResult<SystemPrinterInfo[]>> =>
    ipcRenderer.invoke(IpcChannels.LABELS_PRINTERS),
  plLabelsFilterOptions: () =>
    ipcRenderer.invoke(IpcChannels.PRODUCT_LOCATION_LABELS_FILTER_OPTIONS),
  plLabelsTemplates: () =>
    ipcRenderer.invoke(IpcChannels.PRODUCT_LOCATION_LABELS_TEMPLATES),
  plLabelsItemsPage: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.PRODUCT_LOCATION_LABELS_ITEMS_PAGE, input),
  plLabelsResolveSelection: (selection: unknown) =>
    ipcRenderer.invoke(
      IpcChannels.PRODUCT_LOCATION_LABELS_RESOLVE_SELECTION,
      selection,
    ),
  plLabelsPreview: (request: unknown, index?: number) =>
    ipcRenderer.invoke(
      IpcChannels.PRODUCT_LOCATION_LABELS_PREVIEW,
      request,
      index ?? 0,
    ),
  plLabelsExportPdf: (request: unknown) =>
    ipcRenderer.invoke(IpcChannels.PRODUCT_LOCATION_LABELS_EXPORT_PDF, request),
  plLabelsPrint: (request: unknown) =>
    ipcRenderer.invoke(IpcChannels.PRODUCT_LOCATION_LABELS_PRINT, request),
  plLabelsJobsPage: (input?: unknown) =>
    ipcRenderer.invoke(IpcChannels.PRODUCT_LOCATION_LABELS_JOBS_PAGE, input ?? {}),
  pickProductImportFile: (): Promise<
    IpcResult<
      | { cancelled: true }
      | { cancelled: false; filePath: string; fileName: string }
    >
  > => ipcRenderer.invoke(IpcChannels.PRODUCTS_IMPORT_PICK),
  parseProductImportFile: (
    filePath: string,
  ): Promise<IpcResult<ProductImportParseResult>> =>
    ipcRenderer.invoke(IpcChannels.PRODUCTS_IMPORT_PARSE, filePath),
  previewProductImport: (payload: {
    importId: string;
    mapping: ProductFieldMapping;
    mode: ProductImportMode;
  }): Promise<IpcResult<ProductImportPreviewResult>> =>
    ipcRenderer.invoke(IpcChannels.PRODUCTS_IMPORT_PREVIEW, payload),
  commitProductImport: (payload: {
    importId: string;
    mapping: ProductFieldMapping;
    mode: ProductImportMode;
  }): Promise<IpcResult<ProductImportCommitResult>> =>
    ipcRenderer.invoke(IpcChannels.PRODUCTS_IMPORT_COMMIT, payload),
  exportProductImportErrors: (payload: {
    errorRows: ProductImportCommitResult["errorRows"];
    language?: string;
  }): Promise<
    IpcResult<{ cancelled: true } | { cancelled: false; bytesWritten: number }>
  > => ipcRenderer.invoke(IpcChannels.PRODUCTS_IMPORT_EXPORT_ERRORS, payload),

  pickInventoryImportFile: (): Promise<
    IpcResult<
      | { cancelled: true }
      | { cancelled: false; filePath: string; fileName: string }
    >
  > => ipcRenderer.invoke(IpcChannels.INVENTORY_IMPORT_PICK),
  parseInventoryImportFile: (
    filePath: string,
  ): Promise<IpcResult<InventoryImportParseResult>> =>
    ipcRenderer.invoke(IpcChannels.INVENTORY_IMPORT_PARSE, filePath),
  previewInventoryImport: (payload: {
    importId: string;
    mapping: InventoryFieldMapping;
    mode: InventoryImportMode;
    warehouseCode: string;
    page?: number;
    pageSize?: number;
    statusFilter?: InventoryImportRowFilter;
  }): Promise<IpcResult<InventoryImportPreviewPage>> =>
    ipcRenderer.invoke(IpcChannels.INVENTORY_IMPORT_PREVIEW, payload),
  commitInventoryImport: (payload: {
    importId: string;
  }): Promise<IpcResult<InventoryImportCommitResult>> =>
    ipcRenderer.invoke(IpcChannels.INVENTORY_IMPORT_COMMIT, payload),
  exportInventoryImportErrors: (payload: {
    importId: string;
    language?: string;
  }): Promise<
    IpcResult<{ cancelled: true } | { cancelled: false; bytesWritten: number }>
  > => ipcRenderer.invoke(IpcChannels.INVENTORY_IMPORT_EXPORT_ERRORS, payload),
  downloadInventoryImportTemplate: (
    language?: string,
  ): Promise<
    IpcResult<{ cancelled: true } | { cancelled: false; bytesWritten: number }>
  > =>
    ipcRenderer.invoke(
      IpcChannels.INVENTORY_IMPORT_DOWNLOAD_TEMPLATE,
      language,
    ),
  cancelInventoryImport: (
    importId: string,
  ): Promise<IpcResult<{ cancelled: true }>> =>
    ipcRenderer.invoke(IpcChannels.INVENTORY_IMPORT_CANCEL, importId),
  onInventoryChanged: (
    listener: (payload: InventoryChangedPayload) => void,
  ): (() => void) => {
    const channel = IpcChannels.INVENTORY_CHANGED;
    const wrapped = (_event: Electron.IpcRendererEvent, payload: InventoryChangedPayload) => {
      listener(payload);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
  onPutawayBatchRecommendProgress: (
    listener: (payload: { done: number; total: number }) => void,
  ): (() => void) => {
    const channel = IpcChannels.PUTAWAY_BATCH_RECOMMEND_PROGRESS;
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      payload: { done: number; total: number },
    ) => {
      listener(payload);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
  onPutawayBatchRecommendDone: (
    listener: (payload: IpcResult<Record<string, unknown>>) => void,
  ): (() => void) => {
    const channel = IpcChannels.PUTAWAY_BATCH_RECOMMEND_DONE;
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      payload: IpcResult<Record<string, unknown>>,
    ) => {
      listener(payload);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
  onAuditAnomalyScanProgress: (
    listener: (payload: { scanned: number; anomalies: number; status: string }) => void,
  ): (() => void) => {
    const channel = IpcChannels.AUDIT_ANOMALY_SCAN_PROGRESS;
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      payload: { scanned: number; anomalies: number; status: string },
    ) => {
      listener(payload);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
  inventoryAuditTransactionsPage: (input?: unknown) =>
    ipcRenderer.invoke(
      IpcChannels.INVENTORY_AUDIT_TRANSACTIONS_PAGE,
      input ?? {},
    ),
  inventoryAuditTransactionDetail: (id: number) =>
    ipcRenderer.invoke(IpcChannels.INVENTORY_AUDIT_TRANSACTION_DETAIL, id),
  inventoryAuditEventsPage: (input?: unknown) =>
    ipcRenderer.invoke(IpcChannels.INVENTORY_AUDIT_EVENTS_PAGE, input ?? {}),
  inventoryAuditEventDetail: (key: string) =>
    ipcRenderer.invoke(IpcChannels.INVENTORY_AUDIT_EVENT_DETAIL, key),
  inventoryAuditTimeline: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.INVENTORY_AUDIT_TIMELINE, input),
  inventoryAuditFilterOptions: () =>
    ipcRenderer.invoke(IpcChannels.INVENTORY_AUDIT_FILTER_OPTIONS),
  inventoryAuditExportTransactions: (input?: unknown) =>
    ipcRenderer.invoke(
      IpcChannels.INVENTORY_AUDIT_EXPORT_TRANSACTIONS,
      input ?? {},
    ),
  inventoryAuditRelationshipSummary: (input: unknown) =>
    ipcRenderer.invoke(
      IpcChannels.INVENTORY_AUDIT_RELATIONSHIP_SUMMARY,
      input,
    ),

  // Stage 18.2: correction / reverse.
  inventoryCorrectionPreview: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.INVENTORY_CORRECTION_PREVIEW, input),
  inventoryCorrectionCreate: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.INVENTORY_CORRECTION_CREATE, input),

  // Stage 18.2: integration (ERP) traceability + mock sync fixture.
  integrationSourcesList: () =>
    ipcRenderer.invoke(IpcChannels.INTEGRATION_SOURCES_LIST),
  integrationJobsList: (filter?: unknown) =>
    ipcRenderer.invoke(IpcChannels.INTEGRATION_JOBS_LIST, filter ?? {}),
  integrationJobGet: (jobId: number) =>
    ipcRenderer.invoke(IpcChannels.INTEGRATION_JOB_GET, jobId),
  integrationJobEvents: (jobId: number) =>
    ipcRenderer.invoke(IpcChannels.INTEGRATION_JOB_EVENTS, jobId),
  integrationLinksList: (filter?: unknown) =>
    ipcRenderer.invoke(IpcChannels.INTEGRATION_LINKS_LIST, filter ?? {}),
  integrationWritebacksList: (filter?: unknown) =>
    ipcRenderer.invoke(IpcChannels.INTEGRATION_WRITEBACKS_LIST, filter ?? {}),
  integrationMockSalesOrderSync: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.INTEGRATION_MOCK_SALES_ORDER_SYNC, input),
  integrationMockWritebackRun: (
    writebackId: number,
    outcome?: "success" | "failed",
    errorMessage?: string,
  ) =>
    ipcRenderer.invoke(
      IpcChannels.INTEGRATION_MOCK_WRITEBACK_RUN,
      writebackId,
      outcome,
      errorMessage,
    ),
  integrationMockSetFixtureStatus: (externalRef: string, fixtureStatus: string) =>
    ipcRenderer.invoke(
      IpcChannels.INTEGRATION_MOCK_SET_FIXTURE_STATUS,
      externalRef,
      fixtureStatus,
    ),

  // Stage 19.0: ERP folder-CSV integration execution foundation.
  erpSyncSourceConfigure: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_SOURCE_CONFIGURE, input),
  erpSyncStatus: (sourceCode: string) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_STATUS, sourceCode),
  erpSyncStart: (sourceCode: string) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_START, sourceCode),
  erpSyncStop: (sourceCode: string) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_STOP, sourceCode),
  erpSyncScanNow: (sourceCode: string) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_SCAN_NOW, sourceCode),
  erpSyncFilesList: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_FILES_LIST, input),
  erpSyncFileGet: (ingestFileId: number) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_FILE_GET, ingestFileId),
  erpSyncFileForceImport: (input: { ingestFileId: number; actor: string; reason?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_FILE_FORCE_IMPORT, input),
  erpSyncFileDismissDuplicate: (input: {
    ingestFileId: number;
    actor: string;
    reason?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.ERP_SYNC_FILE_DISMISS_DUPLICATE, input),
  erpSyncFolderOpen: (sourceCode: string, direction: "inbound" | "outbound", subdir: string) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_FOLDER_OPEN, { sourceCode, direction, subdir }),
  erpSyncPickFolder: () => ipcRenderer.invoke(IpcChannels.ERP_SYNC_PICK_FOLDER),
  erpSyncArchiveFolderOpen: (sourceCode: string, direction: "inbound" | "outbound") =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_ARCHIVE_FOLDER_OPEN, { sourceCode, direction }),
  erpSyncResultFileOpen: (ingestFileId: number) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_RESULT_FILE_OPEN, ingestFileId),
  erpSyncStagingOrdersList: (input?: unknown) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_STAGING_ORDERS_LIST, input ?? {}),
  erpSyncStagingOrderDetail: (orderId: number) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_STAGING_ORDER_DETAIL, orderId),
  erpSyncStagingOrderManualReview: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_STAGING_ORDER_MANUAL_REVIEW, input),
  erpSyncStagingOrderCancelLine: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_STAGING_ORDER_CANCEL_LINE, input),
  erpSyncStagingOrderPromotionPreview: (stagingOrderId: number) =>
    ipcRenderer.invoke(IpcChannels.ERP_SYNC_STAGING_ORDER_PROMOTION_PREVIEW, stagingOrderId),
  erpSyncStagingOrderPromote: (input: {
    stagingOrderId: number;
    actor: string;
    expectedUpdatedAt?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.ERP_SYNC_STAGING_ORDER_PROMOTE, input),

  // Stage 18.2: inventory audit anomaly scanning.
  auditAnomalyScanStart: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.AUDIT_ANOMALY_SCAN_START, input),
  auditAnomalyScanCancel: (scanRunId: number) =>
    ipcRenderer.invoke(IpcChannels.AUDIT_ANOMALY_SCAN_CANCEL, scanRunId),
  auditAnomalyScanGet: (scanRunId: number) =>
    ipcRenderer.invoke(IpcChannels.AUDIT_ANOMALY_SCAN_GET, scanRunId),
  auditAnomalyScanList: (limit?: number) =>
    ipcRenderer.invoke(IpcChannels.AUDIT_ANOMALY_SCAN_LIST, limit),
  auditAnomalyList: (input?: unknown) =>
    ipcRenderer.invoke(IpcChannels.AUDIT_ANOMALY_LIST, input ?? {}),
  auditAnomalyGet: (anomalyId: number) =>
    ipcRenderer.invoke(IpcChannels.AUDIT_ANOMALY_GET, anomalyId),
  auditAnomalyUpdateStatus: (
    anomalyId: number,
    status: string,
    resolutionNote?: string | null,
  ) =>
    ipcRenderer.invoke(
      IpcChannels.AUDIT_ANOMALY_UPDATE_STATUS,
      anomalyId,
      status,
      resolutionNote ?? null,
    ),

  inboundList: (status?: InboundOrderStatus | "all") =>
    ipcRenderer.invoke(IpcChannels.INBOUND_LIST, status ?? "all"),
  inboundGet: (id: number) => ipcRenderer.invoke(IpcChannels.INBOUND_GET, id),
  inboundCreate: (input?: { remark?: string | null; createdBy?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.INBOUND_CREATE, input ?? {}),
  inboundUpdate: (input: { id: number; remark?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.INBOUND_UPDATE, input),
  inboundDeleteDraft: (id: number) =>
    ipcRenderer.invoke(IpcChannels.INBOUND_DELETE_DRAFT, id),
  inboundStartReceiving: (id: number) =>
    ipcRenderer.invoke(IpcChannels.INBOUND_START, id),
  inboundCancel: (id: number) =>
    ipcRenderer.invoke(IpcChannels.INBOUND_CANCEL, id),
  inboundComplete: (id: number) =>
    ipcRenderer.invoke(IpcChannels.INBOUND_COMPLETE, id),
  inboundUpsertItem: (input: {
    orderId: number;
    productId: number;
    locationId: number;
    batchNo?: string | null;
    receivedQty: number;
    expectedQty?: number;
    remark?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.INBOUND_ITEM_UPSERT, input),
  inboundRemoveItem: (input: { orderId: number; itemId: number }) =>
    ipcRenderer.invoke(IpcChannels.INBOUND_ITEM_REMOVE, input),
  inboundActiveLocations: (warehouseId: number) =>
    ipcRenderer.invoke(IpcChannels.INBOUND_ACTIVE_LOCATIONS, warehouseId),
  inboundImportPick: () =>
    ipcRenderer.invoke(IpcChannels.INBOUND_IMPORT_PICK),
  inboundImportParse: (filePath: string) =>
    ipcRenderer.invoke(IpcChannels.INBOUND_IMPORT_PARSE, filePath),
  inboundImportPreview: (input: {
    importId: string;
    orderId: number;
    warehouseId: number;
  }) => ipcRenderer.invoke(IpcChannels.INBOUND_IMPORT_PREVIEW, input),
  inboundImportCommit: (input: {
    importId: string;
    orderId: number;
    warehouseId: number;
  }) => ipcRenderer.invoke(IpcChannels.INBOUND_IMPORT_COMMIT, input),
  inboundImportCancel: (importId: string) =>
    ipcRenderer.invoke(IpcChannels.INBOUND_IMPORT_CANCEL, importId),
  inboundImportTemplate: () =>
    ipcRenderer.invoke(IpcChannels.INBOUND_IMPORT_TEMPLATE),

  transferList: (status?: TransferOrderStatus | "all") =>
    ipcRenderer.invoke(IpcChannels.TRANSFER_LIST, status ?? "all"),
  transferGet: (id: number) =>
    ipcRenderer.invoke(IpcChannels.TRANSFER_GET, id),
  transferCreate: (input?: {
    remark?: string | null;
    createdBy?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.TRANSFER_CREATE, input ?? {}),
  transferUpdate: (input: { id: number; remark?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.TRANSFER_UPDATE, input),
  transferDeleteDraft: (id: number) =>
    ipcRenderer.invoke(IpcChannels.TRANSFER_DELETE_DRAFT, id),
  transferStart: (id: number) =>
    ipcRenderer.invoke(IpcChannels.TRANSFER_START, id),
  transferCancel: (id: number) =>
    ipcRenderer.invoke(IpcChannels.TRANSFER_CANCEL, id),
  transferComplete: (id: number) =>
    ipcRenderer.invoke(IpcChannels.TRANSFER_COMPLETE, id),
  transferUpsertItem: (input: {
    orderId: number;
    productId: number;
    sourceLocationId: number;
    targetLocationId: number;
    batchNo?: string | null;
    quantity: number;
    remark?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.TRANSFER_ITEM_UPSERT, input),
  transferRemoveItem: (input: { orderId: number; itemId: number }) =>
    ipcRenderer.invoke(IpcChannels.TRANSFER_ITEM_REMOVE, input),
  transferActiveLocations: (warehouseId: number) =>
    ipcRenderer.invoke(IpcChannels.TRANSFER_ACTIVE_LOCATIONS, warehouseId),

  outboundList: (status?: OutboundOrderStatus | "all") =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_LIST, status ?? "all"),
  outboundGet: (id: number) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_GET, id),
  outboundCreate: (input?: {
    remark?: string | null;
    createdBy?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.OUTBOUND_CREATE, input ?? {}),
  outboundUpdate: (input: { id: number; remark?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_UPDATE, input),
  outboundDeleteDraft: (id: number) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_DELETE_DRAFT, id),
  outboundStartPicking: (id: number) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_START, id),
  outboundCancel: (id: number) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_CANCEL, id),
  outboundComplete: (id: number) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_COMPLETE, id),
  outboundUpsertItem: (input: {
    orderId: number;
    productId: number;
    locationId: number;
    batchNo?: string | null;
    quantity: number;
    remark?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.OUTBOUND_ITEM_UPSERT, input),
  outboundRemoveItem: (input: { orderId: number; itemId: number }) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_ITEM_REMOVE, input),
  outboundActiveLocations: (warehouseId: number) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_ACTIVE_LOCATIONS, warehouseId),

  // Stage 19.1: formal outbound order core (manual create / lifecycle, no inventory writes).
  outboundCoreList: (input?: {
    status?: OutboundOrderCoreFilter["status"];
    orderType?: OutboundOrderCoreFilter["orderType"];
    warehouseId?: number;
    search?: string;
    conflictOnly?: boolean;
    cursor?: { createdAt: string; id: number } | null;
    pageSize?: number;
  }) => ipcRenderer.invoke(IpcChannels.OUTBOUND_CORE_LIST, input ?? {}),
  outboundCoreGet: (id: number) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_CORE_GET, id),
  outboundCoreCreateManual: (input: CreateManualOutboundOrderInput) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_CORE_CREATE_MANUAL, input),
  outboundCoreUpdate: (input: UpdateOutboundOrderCoreInput) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_CORE_UPDATE, input),
  outboundCoreSetReady: (input: { id: number; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_CORE_SET_READY, input),
  outboundCoreHold: (input: { id: number; actor?: string | null; reason?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_CORE_HOLD, input),
  outboundCoreRelease: (input: { id: number; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_CORE_RELEASE, input),
  outboundCoreCancel: (input: { id: number; actor?: string | null; reason?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.OUTBOUND_CORE_CANCEL, input),

  // Stage 19.2: allocation / reservation engine.
  allocationPreview: (input: {
    orderId: number;
    strategyCode: AllocationStrategyCode;
    allowPartial: boolean;
    manualOverrides?: ManualAllocationOverride[];
  }) => ipcRenderer.invoke(IpcChannels.ALLOCATION_PREVIEW, input),
  allocationCommit: (input: CommitAllocationInput) =>
    ipcRenderer.invoke(IpcChannels.ALLOCATION_COMMIT, input),
  allocationRelease: (input: ReleaseAllocationInput) =>
    ipcRenderer.invoke(IpcChannels.ALLOCATION_RELEASE, input),
  allocationReallocate: (input: ReallocateInput) =>
    ipcRenderer.invoke(IpcChannels.ALLOCATION_REALLOCATE, input),
  allocationRecalculate: (input: { orderId: number; actor?: string | null; reason?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.ALLOCATION_RECALCULATE, input),
  allocationGetDetail: (orderId: number) =>
    ipcRenderer.invoke(IpcChannels.ALLOCATION_GET_DETAIL, orderId),

  // Stage 19.3: warehouse routing engine.
  routingPreview: (input: {
    orderId: number;
    strategyCode: RouteStrategyCode;
    routeProfileId?: number | null;
    manualStopOrder?: number[] | null;
  }) => ipcRenderer.invoke(IpcChannels.ROUTING_PREVIEW, input),
  routingCommit: (input: CommitRouteInput) =>
    ipcRenderer.invoke(IpcChannels.ROUTING_COMMIT, input),
  routingRecalculate: (input: { orderId: number; actor?: string | null; reason?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.ROUTING_RECALCULATE, input),
  routingManualPreview: (input: { orderId: number; manualStopOrder: number[] }) =>
    ipcRenderer.invoke(IpcChannels.ROUTING_MANUAL_PREVIEW, input),
  routingManualCommit: (input: {
    orderId: number;
    manualStopOrder: number[];
    previewToken?: string | null;
    actor?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.ROUTING_MANUAL_COMMIT, input),
  routingGetOrderDetail: (orderId: number) =>
    ipcRenderer.invoke(IpcChannels.ROUTING_GET_ORDER_DETAIL, orderId),
  routingRouteDetail: (routeId: number) =>
    ipcRenderer.invoke(IpcChannels.ROUTING_ROUTE_DETAIL, routeId),
  routingProfilesList: (warehouseId: number) =>
    ipcRenderer.invoke(IpcChannels.ROUTING_PROFILES_LIST, warehouseId),
  routingLocationMappingStatus: (input: { orderId: number }) =>
    ipcRenderer.invoke(IpcChannels.ROUTING_LOCATION_MAPPING_STATUS, input),

  // Stage 19.4: PDA picking.
  pickingTaskCreate: (input: {
    outboundOrderId: number;
    routeId?: number | null;
    allowSkipStop?: boolean;
    actor?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.PICKING_TASK_CREATE, input),
  pickingTaskDetail: (taskId: number) => ipcRenderer.invoke(IpcChannels.PICKING_TASK_DETAIL, taskId),
  pickingTaskForOrder: (orderId: number) => ipcRenderer.invoke(IpcChannels.PICKING_TASK_FOR_ORDER, orderId),
  pickingTaskAssign: (input: {
    taskId: number;
    operatorId: string;
    operatorName: string;
    deviceId: string;
    containerCode?: string | null;
    actor?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.PICKING_TASK_ASSIGN, input),
  pickingTaskStart: (input: { taskId: number; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.PICKING_TASK_START, input),
  pickingTaskPause: (input: { taskId: number; reason: PauseReasonCode; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.PICKING_TASK_PAUSE, input),
  pickingTaskResume: (input: { taskId: number; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.PICKING_TASK_RESUME, input),
  pickingTaskCancel: (input: { taskId: number; actor?: string | null; reason?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.PICKING_TASK_CANCEL, input),
  pickingTaskComplete: (input: {
    taskId: number;
    actor?: string | null;
    deviceId?: string | null;
    recordRemainingAsShortage?: boolean;
  }) => ipcRenderer.invoke(IpcChannels.PICKING_TASK_COMPLETE, input),
  pickingTaskReopen: (input: { taskId: number; actor?: string | null; reason?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.PICKING_TASK_REOPEN, input),
  pickingScanLocation: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PICKING_SCAN_LOCATION, input),
  pickingScanProduct: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PICKING_SCAN_PRODUCT, input),
  pickingConfirmQuantity: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PICKING_CONFIRM_QUANTITY, input),
  pickingReportShort: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PICKING_REPORT_SHORT, input),
  pickingCompleteStop: (input: { taskId: number; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.PICKING_COMPLETE_STOP, input),
  pickingSkipStop: (input: { taskId: number; reason: string; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.PICKING_SKIP_STOP, input),

  // Stage 19.5: wave picking.
  waveCandidates: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAVE_CANDIDATES, input),
  wavePreview: (input: Record<string, unknown>) => ipcRenderer.invoke(IpcChannels.WAVE_PREVIEW, input),
  waveCreate: (input: Record<string, unknown>) => ipcRenderer.invoke(IpcChannels.WAVE_CREATE, input),
  waveDetail: (waveId: number) => ipcRenderer.invoke(IpcChannels.WAVE_DETAIL, waveId),
  wavePage: (input: Record<string, unknown>) => ipcRenderer.invoke(IpcChannels.WAVE_PAGE, input),
  waveRelease: (input: { waveId: number; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.WAVE_RELEASE, input),
  waveAssign: (input: Record<string, unknown>) => ipcRenderer.invoke(IpcChannels.WAVE_ASSIGN, input),
  waveStart: (input: { waveId: number; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.WAVE_START, input),
  wavePause: (input: { waveId: number; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.WAVE_PAUSE, input),
  waveResume: (input: { waveId: number; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.WAVE_RESUME, input),
  waveCancel: (input: { waveId: number; actor?: string | null; reason?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.WAVE_CANCEL, input),
  waveScanLocation: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAVE_SCAN_LOCATION, input),
  waveScanProduct: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAVE_SCAN_PRODUCT, input),
  waveScanContainer: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAVE_SCAN_CONTAINER, input),
  waveConfirmPick: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAVE_CONFIRM_PICK, input),
  waveConfirmSort: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAVE_CONFIRM_SORT, input),
  waveReportShort: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAVE_REPORT_SHORT, input),
  waveCompleteStop: (input: { waveId: number; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.WAVE_COMPLETE_STOP, input),
  waveComplete: (input: { waveId: number; actor?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.WAVE_COMPLETE, input),
  waveEventsPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAVE_EVENTS_PAGE, input),

  // Stage 19.6: dynamic reallocation.
  reallocationRequestCreate: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REALLOCATION_REQUEST_CREATE, input),
  reallocationRequestsPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REALLOCATION_REQUESTS_PAGE, input),
  reallocationRequestDetail: (requestId: number) =>
    ipcRenderer.invoke(IpcChannels.REALLOCATION_REQUEST_DETAIL, requestId),
  reallocationPreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REALLOCATION_PREVIEW, input),
  reallocationApprove: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REALLOCATION_APPROVE, input),
  reallocationApprovePartial: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REALLOCATION_APPROVE_PARTIAL, input),
  reallocationReject: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REALLOCATION_REJECT, input),
  reallocationAcceptShortage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REALLOCATION_ACCEPT_SHORTAGE, input),
  reallocationApply: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REALLOCATION_APPLY, input),
  reallocationEventsPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REALLOCATION_EVENTS_PAGE, input),
  reallocationExecutionPatchDetail: (patchSetId: number) =>
    ipcRenderer.invoke(IpcChannels.REALLOCATION_EXECUTION_PATCH_DETAIL, patchSetId),

  // Stage 19.7: shipment confirmation.
  shipmentCreate: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_CREATE, input),
  shipmentPreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_PREVIEW, input),
  shipmentConfirm: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_CONFIRM, input),
  shipmentConfirmPartial: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_CONFIRM_PARTIAL, input),
  shipmentCancel: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_CANCEL, input),
  shipmentDetail: (shipmentId: number) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_DETAIL, shipmentId),
  shipmentPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_PAGE, input),
  shipmentEligibleOrdersPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_ELIGIBLE_ORDERS_PAGE, input),
  shipmentBackorderPreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_BACKORDER_PREVIEW, input),
  shipmentBackorderCreate: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_BACKORDER_CREATE, input),
  shipmentEventsPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_EVENTS_PAGE, input),
  shipmentTransactionsPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_TRANSACTIONS_PAGE, input),
  shipmentExportShippable: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SHIPMENT_EXPORT_SHIPPABLE, input),

  // Stage 20.0: inventory aging.
  agingDashboard: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.AGING_DASHBOARD, input ?? {}),
  agingRelationsPage: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.AGING_RELATIONS_PAGE, input ?? {}),
  agingLayersPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.AGING_LAYERS_PAGE, input),
  agingBucketsList: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.AGING_BUCKETS_LIST, input ?? {}),
  agingRulesList: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.AGING_RULES_LIST, input ?? {}),
  agingRebuildStart: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.AGING_REBUILD_START, input),
  agingRebuildResume: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.AGING_REBUILD_RESUME, input),
  agingRebuildGet: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.AGING_REBUILD_GET, input),
  agingReconcile: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.AGING_RECONCILE, input ?? {}),
  agingAllocationNote: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.AGING_ALLOCATION_NOTE, input ?? {}),

  // Stage 20.1 ABC / turnover.
  abcDashboard: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.ABC_DASHBOARD, input ?? {}),
  abcProductsPage: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.ABC_PRODUCTS_PAGE, input ?? {}),
  abcRunsPage: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.ABC_RUNS_PAGE, input ?? {}),
  abcRunPreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.ABC_RUN_PREVIEW, input),
  abcRunCommit: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.ABC_RUN_COMMIT, input),
  abcRunDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.ABC_RUN_DETAIL, input),
  abcPolicies: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.ABC_POLICIES, input ?? {}),
  abcPolicySave: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.ABC_POLICY_SAVE, input),
  abcAlertsPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.ABC_ALERTS_PAGE, input),
  abcExport: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.ABC_EXPORT, input),
  abcXyzMatrix: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.ABC_XYZ_MATRIX, input ?? {}),

  // Stage 20.2 Smart putaway.
  putawayTasksPage: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_TASKS_PAGE, input ?? {}),
  putawayTaskDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_TASK_DETAIL, input),
  putawayTaskCreate: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_TASK_CREATE, input),
  putawayRecommendPreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_RECOMMEND_PREVIEW, input),
  putawayBatchRecommendPreview: (input: Record<string, unknown>) =>
    new Promise<IpcResult<Record<string, unknown>>>((resolve) => {
      const channel = IpcChannels.PUTAWAY_BATCH_RECOMMEND_DONE;
      const wrapped = (
        _event: Electron.IpcRendererEvent,
        payload: IpcResult<Record<string, unknown>>,
      ) => {
        ipcRenderer.removeListener(channel, wrapped);
        resolve(payload);
      };
      ipcRenderer.on(channel, wrapped);
      void ipcRenderer.invoke(IpcChannels.PUTAWAY_BATCH_RECOMMEND_PREVIEW, input).then(
        (start: IpcResult<Record<string, unknown>>) => {
          if (!start.ok || Array.isArray(start.data?.runs)) {
            ipcRenderer.removeListener(channel, wrapped);
            resolve(start);
          }
        },
        (error: unknown) => {
          ipcRenderer.removeListener(channel, wrapped);
          resolve({
            ok: false,
            error: {
              code: "INTERNAL_ERROR",
              message: error instanceof Error ? error.message : String(error),
            },
          });
        },
      );
    }),
  putawayRecommendationDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_RECOMMENDATION_DETAIL, input),
  putawayCandidates: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_CANDIDATES, input),
  putawayTaskStart: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_TASK_START, input),
  putawayScanSource: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_SCAN_SOURCE, input),
  putawayScanProduct: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_SCAN_PRODUCT, input),
  putawayScanBatch: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_SCAN_BATCH, input),
  putawayScanTarget: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_SCAN_TARGET, input),
  putawayExecute: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_EXECUTE, input),
  putawayOverride: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_OVERRIDE, input),
  putawayTaskComplete: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_TASK_COMPLETE, input),
  putawayPolicies: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_POLICIES, input ?? {}),
  putawayPolicySave: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_POLICY_SAVE, input),
  putawayEventsPage: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_EVENTS_PAGE, input ?? {}),
  putawayPdaPublish: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_PDA_PUBLISH, input),
  putawayPdaLookup: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.PUTAWAY_PDA_LOOKUP, input),

  // Stage 20.3 Smart picking.
  smartPickingDashboard: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_DASHBOARD, input ?? {}),
  smartPickingOrdersPage: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_ORDERS_PAGE, input ?? {}),
  smartPickingOrderDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_ORDER_DETAIL, input),
  smartPickingPreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_PREVIEW, input),
  smartPickingCommit: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_COMMIT, input),
  smartPickingPlans: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_PLANS, input),
  smartPickingPlanDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_PLAN_DETAIL, input),
  smartPickingCompare: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_COMPARE, input),
  smartPickingWavesPage: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_WAVES_PAGE, input ?? {}),
  smartPickingWavePreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_WAVE_PREVIEW, input),
  smartPickingWaveCommit: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_WAVE_COMMIT, input),
  smartPickingOperatorLoad: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_OPERATOR_LOAD, input ?? {}),
  smartPickingCongestion: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_CONGESTION, input ?? {}),
  smartPickingShortPicks: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_SHORT_PICKS, input ?? {}),
  smartPickingReallocate: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_REALLOCATE, input),
  smartPickingPolicies: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_POLICIES, input ?? {}),
  smartPickingPolicySave: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_POLICY_SAVE, input),
  smartPickingRunsPage: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.SMART_PICKING_RUNS_PAGE, input ?? {}),

  // Stage 20.4 warehouse map ops / heatmaps
  warehouseMapWarehouses: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_WAREHOUSES, input ?? {}),
  warehouseMapCurrent: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_CURRENT, input ?? {}),
  warehouseMapVersions: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_VERSIONS, input ?? {}),
  warehouseMapVersionDetail: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_VERSION_DETAIL, input ?? {}),
  warehouseMapLocationDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_LOCATION_DETAIL, input),
  warehouseMapSearch: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_SEARCH, input),
  warehouseMapHeatmapPreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_HEATMAP_PREVIEW, input),
  warehouseMapHeatmapRun: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_HEATMAP_RUN, input),
  warehouseMapHeatmapDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_HEATMAP_DETAIL, input),
  warehouseMapHeatmapHistory: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_HEATMAP_HISTORY, input ?? {}),
  warehouseMapRoutePreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_ROUTE_PREVIEW, input),
  warehouseMapExceptions: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_EXCEPTIONS, input ?? {}),
  warehouseMapExport: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.WAREHOUSE_MAP_EXPORT, input),

  cycleCountDashboard: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_DASHBOARD, input),
  cycleCountPlansPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_PLANS_PAGE, input),
  cycleCountPlanPreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_PLAN_PREVIEW, input),
  cycleCountPlanPublish: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_PLAN_PUBLISH, input),
  cycleCountPlanDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_PLAN_DETAIL, input),
  cycleCountTasksPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_TASKS_PAGE, input),
  cycleCountTaskDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_TASK_DETAIL, input),
  cycleCountTaskAssign: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_TASK_ASSIGN, input),
  cycleCountTaskStart: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_TASK_START, input),
  cycleCountScanLocation: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_SCAN_LOCATION, input),
  cycleCountScanProduct: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_SCAN_PRODUCT, input),
  cycleCountScanBatch: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_SCAN_BATCH, input),
  cycleCountCountSubmit: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_COUNT_SUBMIT, input),
  cycleCountTaskComplete: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_TASK_COMPLETE, input),
  cycleCountRecountCreate: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_RECOUNT_CREATE, input),
  cycleCountReview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_REVIEW, input),
  cycleCountApprove: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_APPROVE, input),
  cycleCountReject: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_REJECT, input),
  cycleCountAdjust: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_ADJUST, input),
  cycleCountMetrics: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_METRICS, input),
  cycleCountHeatmap: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_HEATMAP, input),
  cycleCountPolicies: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_POLICIES, input ?? {}),
  cycleCountPolicySave: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_POLICY_SAVE, input),
  cycleCountExport: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.CYCLE_COUNT_EXPORT, input),

  replenishmentDashboard: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_DASHBOARD, input),
  replenishmentSuggestionsPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_SUGGESTIONS_PAGE, input),
  replenishmentPreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_PREVIEW, input),
  replenishmentCommit: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_COMMIT, input),
  replenishmentTasksPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_TASKS_PAGE, input),
  replenishmentTaskDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_TASK_DETAIL, input),
  replenishmentTaskAssign: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_TASK_ASSIGN, input),
  replenishmentTaskStart: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_TASK_START, input),
  replenishmentScanSource: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_SCAN_SOURCE, input),
  replenishmentScanProduct: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_SCAN_PRODUCT, input),
  replenishmentScanBatch: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_SCAN_BATCH, input),
  replenishmentScanTarget: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_SCAN_TARGET, input),
  replenishmentExecute: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_EXECUTE, input),
  replenishmentTaskCancel: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_TASK_CANCEL, input),
  replenishmentPolicies: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_POLICIES, input ?? {}),
  replenishmentPolicySave: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_POLICY_SAVE, input),
  replenishmentProfiles: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_PROFILES, input),
  replenishmentProfileSave: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_PROFILE_SAVE, input),
  replenishmentMetrics: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_METRICS, input),
  replenishmentHeatmap: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_HEATMAP, input),
  replenishmentEventsPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_EVENTS_PAGE, input),
  replenishmentRunsPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_RUNS_PAGE, input),
  replenishmentWaveCheck: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_WAVE_CHECK, input),
  replenishmentComparePick: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_COMPARE_PICK, input),
  replenishmentLegacyGuard: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPLENISHMENT_LEGACY_GUARD, input),

  operationsDashboard: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_DASHBOARD, input),
  operationsKpis: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_KPIS, input),
  operationsTrends: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_TRENDS, input),
  operationsAlertsPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_ALERTS_PAGE, input),
  operationsAlertDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_ALERT_DETAIL, input),
  operationsAlertAcknowledge: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_ALERT_ACKNOWLEDGE, input),
  operationsAlertAssign: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_ALERT_ASSIGN, input),
  operationsAlertSnooze: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_ALERT_SNOOZE, input),
  operationsAlertResolve: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_ALERT_RESOLVE, input),
  operationsAlertReopen: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_ALERT_REOPEN, input),
  operationsRunPreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_RUN_PREVIEW, input),
  operationsRunCommit: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_RUN_COMMIT, input),
  operationsRunsPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_RUNS_PAGE, input),
  operationsPolicies: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_POLICIES, input ?? {}),
  operationsPolicySave: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_POLICY_SAVE, input),
  operationsRecommendations: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_RECOMMENDATIONS, input),
  operationsMapAlerts: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_MAP_ALERTS, input),
  operationsMetricsRefresh: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_METRICS_REFRESH, input),
  operationsExport: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.OPERATIONS_EXPORT, input),

  reportsDefinitions: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_DEFINITIONS, input ?? {}),
  reportsDefinitionDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_DEFINITION_DETAIL, input),
  reportsPreview: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_PREVIEW, input),
  reportsRunCreate: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_RUN_CREATE, input),
  reportsRunDetail: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_RUN_DETAIL, input),
  reportsRunsPage: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_RUNS_PAGE, input ?? {}),
  reportsRunCancel: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_RUN_CANCEL, input),
  reportsRunResume: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_RUN_RESUME, input),
  reportsSavedPage: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_SAVED_PAGE, input),
  reportsSavedCreate: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_SAVED_CREATE, input),
  reportsSavedUpdate: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_SAVED_UPDATE, input),
  reportsSavedDelete: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_SAVED_DELETE, input),
  reportsExportCsv: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_EXPORT_CSV, input),
  reportsExportXlsx: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_EXPORT_XLSX, input),
  reportsExportPdf: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_EXPORT_PDF, input),
  reportsPrint: (input: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_PRINT, input),
  reportsEventsPage: (input?: Record<string, unknown>) =>
    ipcRenderer.invoke(IpcChannels.REPORTS_EVENTS_PAGE, input ?? {}),

  stocktakeList: (status?: StocktakeOrderStatus | "all") =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_LIST, status ?? "all"),
  stocktakeGet: (id: number) =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_GET, id),
  stocktakeCreate: (input: {
    warehouseId: number;
    scopeType: StocktakeScopeType;
    aisles?: string[];
    locationIds?: number[];
    remark?: string | null;
    createdBy?: string | null;
    countMode?: "detailed" | "quick";
  }) => ipcRenderer.invoke(IpcChannels.STOCKTAKE_CREATE, input),
  stocktakeUpdate: (input: { id: number; remark?: string | null }) =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_UPDATE, input),
  stocktakeDeleteDraft: (id: number) =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_DELETE_DRAFT, id),
  stocktakeStart: (id: number) =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_START, id),
  stocktakePdaClaimQr: (input: {
    orderId: number;
    operator?: string | null;
    serverUrl?: string;
  }) => ipcRenderer.invoke(IpcChannels.STOCKTAKE_PDA_CLAIM_QR, input),
  stocktakeCancel: (id: number) =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_CANCEL, id),
  stocktakeEnterReview: (id: number) =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_ENTER_REVIEW, id),
  stocktakeComplete: (id: number) =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_COMPLETE, id),
  stocktakeUpdateCount: (input: {
    orderId: number;
    itemId: number;
    countedQuantity: number;
    remark?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.STOCKTAKE_ITEM_UPDATE_COUNT, input),
  stocktakeAddSurplus: (input: {
    orderId: number;
    productId: number;
    locationId: number;
    batchNo?: string | null;
    countedQuantity: number;
    remark?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.STOCKTAKE_ITEM_ADD_SURPLUS, input),
  stocktakeItemsPage: (input: {
    orderId: number;
    page?: number;
    pageSize?: number;
    filter?: StocktakeItemFilter;
  }) => ipcRenderer.invoke(IpcChannels.STOCKTAKE_ITEMS_PAGE, input),
  stocktakeScopeOptions: (warehouseId: number) =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_SCOPE_OPTIONS, warehouseId),
  stocktakeScopePreview: (input: {
    warehouseId: number;
    scopeType: StocktakeScopeType;
    aisles?: string[];
    locationIds?: number[];
  }) => ipcRenderer.invoke(IpcChannels.STOCKTAKE_SCOPE_PREVIEW, input),
  stocktakeExportDifferences: (input: {
    orderId: number;
    allItems?: boolean;
  }) => ipcRenderer.invoke(IpcChannels.STOCKTAKE_EXPORT_DIFFERENCES, input),

  stocktakeQuickStart: (id: number) =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_QUICK_START, id),
  stocktakeQuickScan: (input: {
    orderId: number;
    barcode: string;
    quantity?: number;
    remark?: string | null;
    createdBy?: string | null;
    deviceRef?: string | null;
    scannedAt?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.STOCKTAKE_QUICK_SCAN, input),
  stocktakeQuickVoidEntry: (input: {
    orderId: number;
    entryId: number;
    voidedBy?: string | null;
    voidReason?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.STOCKTAKE_QUICK_VOID_ENTRY, input),
  stocktakeQuickEntriesPage: (input: {
    orderId: number;
    page?: number;
    pageSize?: number;
  }) => ipcRenderer.invoke(IpcChannels.STOCKTAKE_QUICK_ENTRIES_PAGE, input),
  stocktakeQuickSummaryPage: (input: {
    orderId: number;
    page?: number;
    pageSize?: number;
    filter?: string;
    query?: string;
  }) => ipcRenderer.invoke(IpcChannels.STOCKTAKE_QUICK_SUMMARY_PAGE, input),
  stocktakeQuickSummary: (id: number) =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_QUICK_SUMMARY, id),
  stocktakeQuickEnterReview: (id: number) =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_QUICK_ENTER_REVIEW, id),
  stocktakeQuickComplete: (id: number) =>
    ipcRenderer.invoke(IpcChannels.STOCKTAKE_QUICK_COMPLETE, id),
  stocktakeQuickCreateDetailedReview: (input: {
    quickOrderId: number;
    productIds: number[];
    createdBy?: string | null;
    remark?: string | null;
  }) =>
    ipcRenderer.invoke(
      IpcChannels.STOCKTAKE_QUICK_CREATE_DETAILED_REVIEW,
      input,
    ),
  stocktakeQuickExportEntries: (orderId: number, language?: string) =>
    ipcRenderer.invoke(
      IpcChannels.STOCKTAKE_QUICK_EXPORT_ENTRIES,
      orderId,
      language,
    ),
  stocktakeQuickExportSummary: (orderId: number, language?: string) =>
    ipcRenderer.invoke(
      IpcChannels.STOCKTAKE_QUICK_EXPORT_SUMMARY,
      orderId,
      language,
    ),

  layoutListWarehouses: () =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_WAREHOUSES),
  layoutCreateWarehouse: (input: {
    code: string;
    name: string;
    remark?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.LAYOUT_WAREHOUSE_CREATE, input),
  layoutUpdateWarehouse: (input: {
    id: number;
    code?: string;
    name?: string;
    remark?: string | null;
  }) => ipcRenderer.invoke(IpcChannels.LAYOUT_WAREHOUSE_UPDATE, input),
  layoutPreviewDeleteWarehouse: (warehouseId: number) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_WAREHOUSE_DELETE_PREVIEW, warehouseId),
  layoutCommitDeleteWarehouse: (warehouseId: number) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_WAREHOUSE_DELETE_COMMIT, warehouseId),
  layoutGetStructure: (input: { warehouseId: number; aisle?: string }) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_STRUCTURE, input),
  layoutCreateAisle: (input: { warehouseId: number; aisle: string }) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_AISLE_CREATE, input),
  layoutPreviewRenameAisle: (input: {
    warehouseId: number;
    fromAisle: string;
    toAisle: string;
  }) => ipcRenderer.invoke(IpcChannels.LAYOUT_AISLE_RENAME_PREVIEW, input),
  layoutCommitRenameAisle: (input: {
    warehouseId: number;
    fromAisle: string;
    toAisle: string;
  }) => ipcRenderer.invoke(IpcChannels.LAYOUT_AISLE_RENAME_COMMIT, input),
  layoutPreviewDeleteAisle: (input: { warehouseId: number; aisle: string }) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_AISLE_DELETE_PREVIEW, input),
  layoutCommitDeleteAisle: (input: { warehouseId: number; aisle: string }) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_AISLE_DELETE_COMMIT, input),
  layoutReorderAisles: (input: {
    warehouseId: number;
    aisleOrder: string[];
  }) => ipcRenderer.invoke(IpcChannels.LAYOUT_AISLE_REORDER, input),
  layoutPreviewGenerate: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_GENERATE_PREVIEW, input),
  layoutCommitGenerate: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_GENERATE_COMMIT, input),
  layoutPreviewStatus: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_STATUS_PREVIEW, input),
  layoutCommitStatus: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_STATUS_COMMIT, input),
  layoutPreviewStructureRange: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_STRUCTURE_RANGE_PREVIEW, input),
  layoutCommitStructureRange: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_STRUCTURE_RANGE_COMMIT, input),
  layoutPreviewStructureIds: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_STRUCTURE_IDS_PREVIEW, input),
  layoutCommitStructureIds: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_STRUCTURE_IDS_COMMIT, input),
  layoutPreviewDeleteLocations: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_DELETE_LOCATIONS_PREVIEW, input),
  layoutCommitDeleteLocations: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_DELETE_LOCATIONS_COMMIT, input),
  layoutPreviewClearAssociations: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_CLEAR_ASSOCIATIONS_PREVIEW, input),
  layoutCommitClearAssociations: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_CLEAR_ASSOCIATIONS_COMMIT, input),
  layoutListTemplates: () =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_TEMPLATE_LIST),
  layoutSaveTemplate: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_TEMPLATE_SAVE, input),
  layoutDeleteTemplate: (id: number) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_TEMPLATE_DELETE, id),
  layoutExportCsv: (input: { warehouseId: number }) =>
    ipcRenderer.invoke(IpcChannels.LAYOUT_EXPORT_CSV, input),
  mobileGetSettings: () =>
    ipcRenderer.invoke(IpcChannels.MOBILE_SETTINGS_GET),
  mobileSaveSettings: (settings: unknown) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_SETTINGS_SAVE, settings),
  mobileGenerateToken: () =>
    ipcRenderer.invoke(IpcChannels.MOBILE_TOKEN_GENERATE),
  mobileServerStatus: () =>
    ipcRenderer.invoke(IpcChannels.MOBILE_SERVER_STATUS),
  mobileServerRestart: () =>
    ipcRenderer.invoke(IpcChannels.MOBILE_SERVER_RESTART),
  mobileListUploads: (filter?: unknown) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_UPLOADS_LIST, filter),
  mobileGetUpload: (id: number) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_UPLOAD_GET, id),
  mobileResolveUploadItem: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_UPLOAD_RESOLVE, input),
  mobileQrPayload: (includeToken?: boolean) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_QR_PAYLOAD, includeToken),
  mobileProductSearch: (query: string) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_PRODUCT_SEARCH, query),
  mobileListJobs: (filter?: unknown) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_JOBS_LIST, filter),
  mobileCreateJob: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_JOB_CREATE, input),
  mobilePublishJob: (jobId: number) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_JOB_PUBLISH, jobId),
  mobileGetJob: (jobId: number) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_JOB_GET, jobId),
  mobileJobCanEnterReview: (jobId: number) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_JOB_CAN_ENTER_REVIEW, jobId),
  mobileIssueClaimToken: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_JOB_ISSUE_CLAIM_TOKEN, input),
  mobileRevokeClaimToken: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_JOB_REVOKE_CLAIM_TOKEN, input),
  mobileReleaseAssignment: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_JOB_RELEASE_ASSIGNMENT, input),
  mobileAssignmentQr: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_JOB_ASSIGNMENT_QR, input),
  mobileListConflicts: (jobId: number) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_CONFLICTS_LIST, jobId),
  mobileResolveConflict: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_CONFLICT_RESOLVE, input),
  mobileReadiness: () =>
    ipcRenderer.invoke(IpcChannels.MOBILE_READINESS),
  mobileListDevices: () =>
    ipcRenderer.invoke(IpcChannels.MOBILE_DEVICES_LIST),
  mobileSetDeviceStatus: (input: unknown) =>
    ipcRenderer.invoke(IpcChannels.MOBILE_DEVICE_SET_STATUS, input),

  floorMapGetLayout: (
    warehouseId: number,
  ): Promise<IpcResult<FloorMapLayout | null>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_GET_LAYOUT, warehouseId),
  floorMapGenerate: (
    warehouseId: number,
    options?: GenerateFloorMapOptions,
  ): Promise<IpcResult<FloorMapLayoutDraft>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_GENERATE, warehouseId, options ?? {}),
  floorMapSave: (
    warehouseId: number,
    payload: FloorMapLayoutDraft,
  ): Promise<IpcResult<FloorMapLayout>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_SAVE, warehouseId, payload),
  floorMapDelete: (
    layoutId: number,
  ): Promise<IpcResult<{ deleted: boolean }>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_DELETE, layoutId),
  floorMapOverview: (
    warehouseId: number,
  ): Promise<IpcResult<FloorMapOverviewData>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_OVERVIEW, warehouseId),
  floorMapStatistics: (
    warehouseId: number,
  ): Promise<IpcResult<FloorMapStatistics>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_STATISTICS, warehouseId),
  floorMapSearch: (
    warehouseId: number | null,
    query: string,
  ): Promise<IpcResult<FloorMapSearchResult[]>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_SEARCH, warehouseId, query),
  floorMapRackDetail: (
    warehouseId: number,
    aisle: string,
    zone: number,
  ): Promise<IpcResult<WarehouseMapZoneView>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_RACK_DETAIL, warehouseId, aisle, zone),
  floorMapLocationDetail: (
    locationId: number,
  ): Promise<IpcResult<WarehouseMapLocationDetail>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_LOCATION_DETAIL, locationId),
  floorMapGetView: (
    warehouseId: number,
  ): Promise<IpcResult<FloorMapViewState>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_GET_VIEW, warehouseId),
  floorMapSetView: (
    warehouseId: number,
    state: FloorMapViewState,
  ): Promise<IpcResult<FloorMapViewState>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_SET_VIEW, warehouseId, state),
  floorMapSaveBlocks: (
    layoutId: number,
    blocks: FloorMapBlockEditInput[],
    opts?: FloorMapEditOptions,
  ): Promise<IpcResult<FloorMapBlock[]>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_SAVE_BLOCKS, layoutId, blocks, opts ?? {}),

  // Stage 17.2
  getAppBuildInfo: (): Promise<IpcResult<AppBuildInfo>> =>
    ipcRenderer.invoke(IpcChannels.APP_GET_BUILD_INFO),
  floorMapPickBackgroundFile: (): Promise<
    IpcResult<
      | { cancelled: true }
      | { cancelled: false; filePath: string; fileName: string }
    >
  > => ipcRenderer.invoke(IpcChannels.FLOOR_MAP_PICK_BACKGROUND_FILE),
  floorMapImportBackground: (
    warehouseId: number,
    sourcePath: string,
    sessionToken: string,
  ): Promise<IpcResult<WarehouseMapBackground>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_IMPORT_BACKGROUND, warehouseId, sourcePath, sessionToken),
  floorMapDeleteBackground: (
    backgroundId: number,
    sessionToken: string,
  ): Promise<IpcResult<{ deleted: boolean }>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_DELETE_BACKGROUND, backgroundId, sessionToken),
  floorMapListBackgrounds: (
    warehouseId: number,
  ): Promise<IpcResult<WarehouseMapBackground[]>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_LIST_BACKGROUNDS, warehouseId),
  floorMapUpdateBackgroundTransform: (
    layoutId: number,
    transform: Record<string, unknown>,
    sessionToken: string,
  ): Promise<IpcResult<FloorMapLayout>> =>
    ipcRenderer.invoke(
      IpcChannels.FLOOR_MAP_UPDATE_BACKGROUND_TRANSFORM,
      layoutId,
      transform,
      sessionToken,
    ),
  floorMapBackgroundDataUrl: (backgroundId: number): Promise<IpcResult<string>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_BACKGROUND_DATA_URL, backgroundId),
  floorMapPinStatus: (): Promise<IpcResult<{ configured: boolean }>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_PIN_STATUS),
  floorMapVerifyPin: (pin: string): Promise<IpcResult<{ valid: boolean }>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_VERIFY_PIN, pin),
  floorMapSetPin: (
    pin: string,
    sessionToken?: string,
  ): Promise<IpcResult<{ configured: boolean }>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_SET_PIN, pin, sessionToken ?? null),
  floorMapStartEditSession: (
    pin?: string,
  ): Promise<IpcResult<{ token: string; expiresAt: number }>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_START_EDIT_SESSION, pin ?? null),
  floorMapEndEditSession: (sessionToken: string): Promise<IpcResult<{ ended: true }>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_END_EDIT_SESSION, sessionToken),
  floorMapGetDraft: (
    warehouseId: number,
    sessionToken: string,
  ): Promise<IpcResult<FloorMapLayout>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_GET_DRAFT, warehouseId, sessionToken),
  floorMapSaveDraft: (
    layoutId: number,
    payload: FloorMapDraftSavePayload,
    sessionToken: string,
  ): Promise<IpcResult<FloorMapLayout>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_SAVE_DRAFT, layoutId, payload, sessionToken),
  floorMapPublishPreview: (
    warehouseId: number,
  ): Promise<
    IpcResult<{
      issues: LayoutValidationIssue[];
      diffResult: FloorMapDiffResult;
      diffSummary: FloorMapDiffSummary;
      highRisk: PublishHighRiskFlags;
    }>
  > => ipcRenderer.invoke(IpcChannels.FLOOR_MAP_PUBLISH_PREVIEW, warehouseId),
  floorMapPublishDraft: (
    warehouseId: number,
    opts: { note?: string | null; createdBy?: string | null } | undefined,
    sessionToken: string,
  ): Promise<IpcResult<PublishDraftResult>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_PUBLISH_DRAFT, warehouseId, opts ?? {}, sessionToken),
  floorMapDeleteDraft: (
    draftLayoutId: number,
    sessionToken: string,
  ): Promise<IpcResult<{ deleted: boolean }>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_DELETE_DRAFT, draftLayoutId, sessionToken),
  floorMapListVersions: (
    warehouseId: number,
  ): Promise<IpcResult<WarehouseMapLayoutVersion[]>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_LIST_VERSIONS, warehouseId),
  floorMapRestoreVersion: (
    versionId: number,
    sessionToken: string,
  ): Promise<IpcResult<FloorMapLayout>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_RESTORE_VERSION, versionId, sessionToken),
  floorMapValidateLayout: (layoutId: number): Promise<IpcResult<LayoutValidationIssue[]>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_VALIDATE_LAYOUT, layoutId),
  floorMapInvalidateLocations: (
    locationIds: number[],
  ): Promise<IpcResult<FloorMapCell[]>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_INVALIDATE_LOCATIONS, locationIds),
  floorMapExportPng: (
    warehouseId: number,
    options?: ExportLayoutOptions,
  ): Promise<IpcResult<ExportLayoutResult>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_EXPORT_PNG, warehouseId, options ?? {}),
  floorMapDraftOverview: (
    warehouseId: number,
    sessionToken: string,
  ): Promise<IpcResult<FloorMapOverviewData>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_DRAFT_OVERVIEW, warehouseId, sessionToken),

  // Stage 17.3
  floorMapDiffVersions: (
    refA: DiffRef,
    refB: DiffRef,
  ): Promise<IpcResult<FloorMapDiffResult>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_DIFF_VERSIONS, refA, refB),
  floorMapDiffDraftPublished: (
    warehouseId: number,
  ): Promise<IpcResult<FloorMapDiffResult>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_DIFF_DRAFT_PUBLISHED, warehouseId),
  floorMapDiffExportCsv: (
    diffResult: FloorMapDiffResult,
    defaultFileName?: string,
  ): Promise<IpcResult<CancellableResult<{ bytesWritten: number }>>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_DIFF_EXPORT_CSV, diffResult, defaultFileName ?? null),
  floorMapBatchPreview: (
    operation: string,
    blocks: BatchEditableBlock[],
    target?: number,
  ): Promise<IpcResult<BatchEditResult[]>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_BATCH_PREVIEW, operation, blocks, target ?? null),
  floorMapAutoArrangePreview: (
    operation: string,
    blocks: BatchEditableBlock[],
    options?: ArrangeOptions,
  ): Promise<IpcResult<BatchEditResult[]>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_AUTO_ARRANGE_PREVIEW, operation, blocks, options ?? {}),
  floorMapGuidesList: (layoutId: number): Promise<IpcResult<FloorMapGuide[]>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_GUIDES_LIST, layoutId),
  floorMapGuidesSave: (
    layoutId: number,
    guides: FloorMapGuideDraft[],
    sessionToken: string,
  ): Promise<IpcResult<FloorMapGuide[]>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_GUIDES_SAVE, layoutId, guides, sessionToken),
  floorMapExportPdf: (
    warehouseId: number,
    options?: FloorMapExportPdfOptions,
  ): Promise<IpcResult<CancellableResult<{ bytesWritten: number }>>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_EXPORT_PDF, warehouseId, options ?? {}),
  floorMapExportPngOptions: (
    warehouseId: number,
    options?: FloorMapExportPngOptions,
  ): Promise<IpcResult<ExportLayoutPngBytesResult>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_EXPORT_PNG_OPTIONS, warehouseId, options ?? {}),
  floorMapExportTemplateList: (
    warehouseId?: number | null,
  ): Promise<IpcResult<ExportTemplate[]>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_EXPORT_TEMPLATE_LIST, warehouseId ?? null),
  floorMapExportTemplateCreate: (
    draft: ExportTemplateDraft,
  ): Promise<IpcResult<ExportTemplate>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_EXPORT_TEMPLATE_CREATE, draft),
  floorMapExportTemplateUpdate: (
    id: number,
    draft: ExportTemplateDraft,
  ): Promise<IpcResult<ExportTemplate>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_EXPORT_TEMPLATE_UPDATE, id, draft),
  floorMapExportTemplateDelete: (id: number): Promise<IpcResult<{ deleted: boolean }>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_EXPORT_TEMPLATE_DELETE, id),
  floorMapBackupCreate: (): Promise<IpcResult<CancellableResult<CreateBackupResult>>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_BACKUP_CREATE),
  floorMapBackupRestore: (
    sessionToken: string,
  ): Promise<IpcResult<CancellableResult<RestoreBackupResult>>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_BACKUP_RESTORE, sessionToken),
  floorMapLayerStocktake: (
    warehouseId: number,
  ): Promise<IpcResult<FloorMapLayerStocktakeData>> =>
    ipcRenderer.invoke(IpcChannels.FLOOR_MAP_LAYER_STOCKTAKE, warehouseId),
  authLogin: (payload: { username: string; password: string }): Promise<
    IpcResult<{ token: string; expiresAt: number; user: import("../src/services/auth/authTypes.js").WmsUser }>
  > => ipcRenderer.invoke(IpcChannels.AUTH_LOGIN, payload),
  authLogout: (payload: { sessionToken: string | null }): Promise<IpcResult<{ ok: true }>> =>
    ipcRenderer.invoke(IpcChannels.AUTH_LOGOUT, payload),
  authSession: (payload: { sessionToken: string | null }): Promise<
    IpcResult<import("../src/services/auth/authTypes.js").AuthSession | null>
  > => ipcRenderer.invoke(IpcChannels.AUTH_SESSION, payload),
  authChangePassword: (payload: {
    sessionToken: string | null;
    currentPassword: string;
    newPassword: string;
  }): Promise<IpcResult<import("../src/services/auth/authTypes.js").WmsUser>> =>
    ipcRenderer.invoke(IpcChannels.AUTH_CHANGE_PASSWORD, payload),
  authUsersList: (payload: { sessionToken: string | null }): Promise<
    IpcResult<import("../src/services/auth/authTypes.js").WmsUser[]>
  > => ipcRenderer.invoke(IpcChannels.AUTH_USERS_LIST, payload),
  authUsersCreate: (payload: {
    sessionToken: string | null;
    username: string;
    password: string;
    displayName: string;
    role: import("../src/services/auth/authTypes.js").WmsUserRole;
  }): Promise<IpcResult<import("../src/services/auth/authTypes.js").WmsUser>> =>
    ipcRenderer.invoke(IpcChannels.AUTH_USERS_CREATE, payload),
  authUsersUpdate: (payload: {
    sessionToken: string | null;
    userId: number;
    displayName?: string;
    role?: import("../src/services/auth/authTypes.js").WmsUserRole;
    isActive?: boolean;
    password?: string;
  }): Promise<IpcResult<import("../src/services/auth/authTypes.js").WmsUser>> =>
    ipcRenderer.invoke(IpcChannels.AUTH_USERS_UPDATE, payload),
  authPurgeDomainsList: (payload: { sessionToken: string | null }): Promise<
    IpcResult<import("../src/services/auth/authTypes.js").DataPurgeDomain[]>
  > => ipcRenderer.invoke(IpcChannels.AUTH_PURGE_DOMAINS_LIST, payload),
  authPurgeExecute: (payload: {
    sessionToken: string | null;
    domains: import("../src/services/auth/authTypes.js").DataPurgeDomain[];
  }): Promise<IpcResult<import("../src/services/auth/authTypes.js").DataPurgeResult>> =>
    ipcRenderer.invoke(IpcChannels.AUTH_PURGE_EXECUTE, payload),
};

contextBridge.exposeInMainWorld("wmsApi", api);

contextBridge.exposeInMainWorld("wmsLocale", {
  getSystemLocale: (): string => {
    try {
      return app.getLocale();
    } catch {
      return "zh-CN";
    }
  },
  setAppLanguage: (language: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke(IpcChannels.APP_LANGUAGE_SET, language),
});

export type WmsApi = typeof api;
