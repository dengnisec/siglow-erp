import { t } from "../i18n/runtime.js";
import type { IpcResult } from "../shared/ipc.js";
import type {
  WarehouseMapLocationDetail,
  WarehouseMapWarehouse,
  WarehouseMapZoneView,
} from "../services/warehouseMapTypes.js";
import type { ProductSearchResult } from "../services/productSearchTypes.js";
import type { Product } from "../db/types.js";
import type {
  AuditExportCsvResult,
  RunWarehouseAuditInput,
  WarehouseAuditResult,
} from "../services/audit/auditTypes.js";
import type {
  LabelExportResult,
  LabelJobEstimate,
  LabelJobRequest,
  LabelPreviewResult,
  LabelPrintResult,
  SystemPrinterInfo,
} from "../services/printing/labelTypes.js";
import type {
  LabelPrintJobRow,
  ProductLocationLabelFilterOptions,
  ProductLocationLabelItemsPage,
  ProductLocationLabelTemplateDef,
  ResolveSelectionResult,
} from "../services/printing/productLocationLabelTypes.js";
import type {
  ProductFieldMapping,
  ProductImportCommitResult,
  ProductImportMode,
  ProductImportParseResult,
  ProductImportPreviewResult,
} from "../services/productImport/importTypes.js";
import type {
  InventoryFieldMapping,
  InventoryImportCommitResult,
  InventoryImportMode,
  InventoryImportParseResult,
  InventoryImportPreviewPage,
  InventoryImportRowFilter,
} from "../services/inventoryImport/inventoryImportTypes.js";
import type { InventoryChangedPayload } from "../shared/inventoryChanged.js";
import type {
  InventoryAuditEventDetail,
  InventoryAuditEventRow,
  InventoryAuditFilter,
  InventoryAuditFilterOptions,
  InventoryAuditRelationshipSummary,
  InventoryAuditSort,
  InventoryAuditTimelineResult,
  InventoryAuditTransactionDetail,
  InventoryAuditTransactionRow,
  PageResult,
} from "../services/inventoryAudit/inventoryAuditTypes.js";
import type {
  AuditAnomaly,
  AuditAnomalyFilter,
  AuditAnomalyPage,
  AuditAnomalyStatus,
  AuditScanRun,
  AuditScanType,
} from "../services/inventoryAudit/inventoryAuditAnomalyTypes.js";
import type { KeysetCursor } from "../services/inventoryAudit/inventoryAuditTypes.js";
import type {
  CorrectionPreviewResult,
  CorrectionResult,
  CreateCorrectionInput,
} from "../services/inventory/inventoryTypes.js";
import type {
  ExternalEntityLink,
  ExternalLinkSyncStatus,
  IntegrationEvent,
  IntegrationJob,
  IntegrationJobStatus,
  IntegrationSource,
  IntegrationWriteback,
  IntegrationWritebackStatus,
} from "../services/integration/integrationTypes.js";
import type {
  CancelLineInput,
  ManualReviewInput,
  PromotionPreview,
  ScanResult,
  SourceSyncStatus,
  StagingOrderPage,
  StagingOrderStatus,
  StagingOutboundOrderDetail,
} from "../services/integration/index.js";
import type {
  InboundOrder,
  InboundOrderDetail,
  InboundOrderItemView,
  InboundOrderStatus,
} from "../services/inbound/inboundTypes.js";
import type {
  InboundImportCommitResult,
  InboundImportPreview,
} from "../services/inboundImport/index.js";
import type {
  TransferOrder,
  TransferOrderDetail,
  TransferOrderItemView,
  TransferOrderStatus,
} from "../services/transfer/transferTypes.js";
import type {
  OutboundOrder,
  OutboundOrderDetail,
  OutboundOrderItemView,
  OutboundOrderStatus,
} from "../services/outbound/outboundTypes.js";
import type {
  CreateManualOutboundOrderInput,
  OutboundOrderCoreDetail,
  OutboundOrderCoreFilter,
  OutboundOrderCorePage,
  UpdateOutboundOrderCoreInput,
} from "../services/outbound/outboundOrderCoreTypes.js";
import type {
  AllocationPreviewResult,
  AllocationStrategyCode,
  CommitAllocationInput,
  CommitAllocationResult,
  OrderAllocationDetail,
  ReallocateInput,
  ReleaseAllocationInput,
  ReleaseAllocationResult,
} from "../services/allocation/allocationTypes.js";
import type {
  StocktakeCompleteResult,
  StocktakeItemFilter,
  StocktakeItemsPage,
  StocktakeItemView,
  StocktakeOrder,
  StocktakeOrderDetail,
  StocktakeOrderStatus,
  StocktakeScopeSummary,
  StocktakeScopeType,
} from "../services/stocktake/stocktakeTypes.js";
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
} from "../services/warehouseFloorMap/types.js";
import type {
  ExportLayoutOptions,
  ExportLayoutPngBytesResult,
  ExportLayoutResult,
} from "../services/warehouseFloorMap/WarehouseMapExportService.js";
import type { AppBuildInfo } from "../shared/appBuildInfo.js";

type CancellableResult<T extends object = Record<string, never>> =
  | { cancelled: true }
  | ({ cancelled: false } & T);

/** Stage 19.0: raw `integration_ingest_files` row shape as returned by the erp-sync IPC layer. */
export interface ErpIngestFileRow {
  id: number;
  source_id: number;
  original_filename: string;
  file_hash: string;
  file_size: number;
  schema_version: string | null;
  row_count: number | null;
  status: string;
  discovered_at: string;
  processing_started_at: string | null;
  completed_at: string | null;
  archived_rel_path: string | null;
  result_rel_path: string | null;
  integration_job_id: number | null;
  error_summary: string | null;
  created_at: string;
  updated_at: string;
}

export interface ErpIngestFilesPage {
  rows: ErpIngestFileRow[];
  page: number;
  pageSize: number;
  totalRows: number;
  pageCount: number;
}

export interface WarehouseMapClient {
  listWarehouses: () => Promise<IpcResult<WarehouseMapWarehouse[]>>;
  listAisles: (warehouseId: number) => Promise<IpcResult<string[]>>;
  listZones: (
    warehouseId: number,
    aisle: string,
  ) => Promise<IpcResult<number[]>>;
  getZoneView: (
    warehouseId: number,
    aisle: string,
    zone: number,
  ) => Promise<IpcResult<WarehouseMapZoneView>>;
  getLocationDetail: (
    locationId: number,
  ) => Promise<IpcResult<WarehouseMapLocationDetail>>;
  searchProducts: (query: string) => Promise<IpcResult<ProductSearchResult[]>>;
  findProductByBarcode: (
    barcode: string,
  ) => Promise<IpcResult<ProductSearchResult | null>>;
  listProducts: () => Promise<IpcResult<Product[]>>;
  createProduct: (input: {
    reference: string;
    name: string;
    barcode?: string | null;
  }) => Promise<IpcResult<Product>>;
  updateProduct: (
    id: number,
    input: {
      reference?: string;
      name?: string;
      barcode?: string | null;
    },
  ) => Promise<IpcResult<Product>>;
  deleteProduct: (id: number) => Promise<
    IpcResult<{
      deleted: boolean;
      reference: string;
      productLocationsRemoved: number;
    }>
  >;
  archiveProduct?: (
    id: number,
    input?: { archivedBy?: string | null; reason?: string | null },
  ) => Promise<IpcResult<Product>>;
  runWarehouseAudit: (
    input?: RunWarehouseAuditInput,
  ) => Promise<IpcResult<WarehouseAuditResult>>;
  exportWarehouseAuditCsv: (
    result: WarehouseAuditResult,
    language?: string,
  ) => Promise<IpcResult<AuditExportCsvResult>>;
  estimateLabels: (
    request: LabelJobRequest,
  ) => Promise<IpcResult<LabelJobEstimate>>;
  previewLabels: (
    request: LabelJobRequest,
    index?: number,
  ) => Promise<IpcResult<LabelPreviewResult>>;
  exportLabelsPdf: (
    request: LabelJobRequest,
  ) => Promise<IpcResult<LabelExportResult>>;
  printLabels: (
    request: LabelJobRequest,
  ) => Promise<IpcResult<LabelPrintResult>>;
  listPrinters: () => Promise<IpcResult<SystemPrinterInfo[]>>;
  plLabelsFilterOptions?: () => Promise<
    IpcResult<ProductLocationLabelFilterOptions>
  >;
  plLabelsTemplates?: () => Promise<
    IpcResult<ProductLocationLabelTemplateDef[]>
  >;
  plLabelsItemsPage?: (
    input: unknown,
  ) => Promise<IpcResult<ProductLocationLabelItemsPage>>;
  plLabelsResolveSelection?: (
    selection: unknown,
  ) => Promise<IpcResult<ResolveSelectionResult>>;
  plLabelsPreview?: (
    request: unknown,
    index?: number,
  ) => Promise<
    IpcResult<
      LabelPreviewResult & {
        selectionCount?: number;
        changes?: string[];
      }
    >
  >;
  plLabelsExportPdf?: (
    request: unknown,
  ) => Promise<
    IpcResult<
      | { cancelled: true }
      | {
          cancelled: false;
          bytesWritten: number;
          labelCount: number;
          pageCount: number;
        }
    >
  >;
  plLabelsPrint?: (
    request: unknown,
  ) => Promise<
    IpcResult<
      | { cancelled: true }
      | { cancelled: false; labelCount: number }
    >
  >;
  plLabelsJobsPage?: (input?: unknown) => Promise<
    IpcResult<{
      page: number;
      pageSize: number;
      totalRows: number;
      pageCount: number;
      rows: LabelPrintJobRow[];
    }>
  >;
  pickProductImportFile: () => Promise<
    IpcResult<
      | { cancelled: true }
      | { cancelled: false; filePath: string; fileName: string }
    >
  >;
  parseProductImportFile: (
    filePath: string,
  ) => Promise<IpcResult<ProductImportParseResult>>;
  previewProductImport: (payload: {
    importId: string;
    mapping: ProductFieldMapping;
    mode: ProductImportMode;
  }) => Promise<IpcResult<ProductImportPreviewResult>>;
  commitProductImport: (payload: {
    importId: string;
    mapping: ProductFieldMapping;
    mode: ProductImportMode;
  }) => Promise<IpcResult<ProductImportCommitResult>>;
  exportProductImportErrors: (payload: {
    errorRows: ProductImportCommitResult["errorRows"];
    language?: string;
  }) => Promise<
    IpcResult<{ cancelled: true } | { cancelled: false; bytesWritten: number }>
  >;
  pickInventoryImportFile?: () => Promise<
    IpcResult<
      | { cancelled: true }
      | { cancelled: false; filePath: string; fileName: string }
    >
  >;
  parseInventoryImportFile?: (
    filePath: string,
  ) => Promise<IpcResult<InventoryImportParseResult>>;
  previewInventoryImport?: (payload: {
    importId: string;
    mapping: InventoryFieldMapping;
    mode: InventoryImportMode;
    warehouseCode: string;
    page?: number;
    pageSize?: number;
    statusFilter?: InventoryImportRowFilter;
  }) => Promise<IpcResult<InventoryImportPreviewPage>>;
  commitInventoryImport?: (payload: {
    importId: string;
  }) => Promise<IpcResult<InventoryImportCommitResult>>;
  exportInventoryImportErrors?: (payload: {
    importId: string;
    language?: string;
  }) => Promise<
    IpcResult<{ cancelled: true } | { cancelled: false; bytesWritten: number }>
  >;
  downloadInventoryImportTemplate?: (
    language?: string,
  ) => Promise<
    IpcResult<{ cancelled: true } | { cancelled: false; bytesWritten: number }>
  >;
  cancelInventoryImport?: (
    importId: string,
  ) => Promise<IpcResult<{ cancelled: true }>>;
  onInventoryChanged?: (
    listener: (payload: InventoryChangedPayload) => void,
  ) => () => void;
  onPutawayBatchRecommendProgress?: (
    listener: (payload: { done: number; total: number }) => void,
  ) => () => void;
  onPutawayBatchRecommendDone?: (
    listener: (payload: IpcResult<Record<string, unknown>>) => void,
  ) => () => void;
  onAuditAnomalyScanProgress?: (
    listener: (payload: { scanned: number; anomalies: number; status: string }) => void,
  ) => () => void;
  inventoryAuditTransactionsPage?: (input?: {
    filter?: InventoryAuditFilter;
    page?: number;
    pageSize?: number;
    sort?: InventoryAuditSort;
    paginationMode?: "offset" | "keyset";
    cursor?: { createdAt: string; id: number } | null;
    direction?: "next" | "prev";
  }) => Promise<IpcResult<PageResult<InventoryAuditTransactionRow>>>;
  inventoryAuditTransactionDetail?: (
    id: number,
  ) => Promise<IpcResult<InventoryAuditTransactionDetail | null>>;
  inventoryAuditEventsPage?: (input?: {
    filter?: InventoryAuditFilter;
    page?: number;
    pageSize?: number;
  }) => Promise<IpcResult<PageResult<InventoryAuditEventRow>>>;
  inventoryAuditEventDetail?: (
    key: string,
  ) => Promise<IpcResult<InventoryAuditEventDetail | null>>;
  inventoryAuditTimeline?: (input: {
    productId: number;
    locationId: number;
    batchNo?: string | null;
    page?: number;
    pageSize?: number;
  }) => Promise<IpcResult<InventoryAuditTimelineResult>>;
  inventoryAuditFilterOptions?: () => Promise<
    IpcResult<InventoryAuditFilterOptions>
  >;
  inventoryAuditExportTransactions?: (input?: {
    filter?: InventoryAuditFilter;
  }) => Promise<
    IpcResult<{ cancelled: true } | { cancelled: false; bytesWritten: number }>
  >;
  inventoryAuditRelationshipSummary?: (input: {
    productId: number;
    locationId: number;
    batchNo?: string | null;
  }) => Promise<IpcResult<InventoryAuditRelationshipSummary>>;

  // Stage 18.2: correction / reverse of a posted transaction.
  inventoryCorrectionPreview?: (input: {
    originalTransactionId: number;
  }) => Promise<IpcResult<CorrectionPreviewResult>>;
  inventoryCorrectionCreate?: (
    input: CreateCorrectionInput,
  ) => Promise<IpcResult<CorrectionResult>>;

  // Stage 18.2: integration (ERP) traceability.
  integrationSourcesList?: () => Promise<IpcResult<IntegrationSource[]>>;
  integrationJobsList?: (filter?: {
    sourceId?: number;
    status?: IntegrationJobStatus;
  }) => Promise<IpcResult<IntegrationJob[]>>;
  integrationJobGet?: (jobId: number) => Promise<IpcResult<IntegrationJob | null>>;
  integrationJobEvents?: (jobId: number) => Promise<IpcResult<IntegrationEvent[]>>;
  integrationLinksList?: (filter?: {
    sourceId?: number;
    syncStatus?: ExternalLinkSyncStatus;
    wmsEntityType?: string;
    wmsEntityId?: number;
  }) => Promise<IpcResult<ExternalEntityLink[]>>;
  integrationWritebacksList?: (filter?: {
    sourceId?: number;
    status?: IntegrationWritebackStatus;
  }) => Promise<IpcResult<IntegrationWriteback[]>>;

  // Stage 19.0: ERP folder-CSV integration execution foundation.
  erpSyncSourceConfigure?: (input: {
    sourceCode: string;
    sourceName?: string;
    delimiter?: "," | ";";
    schemaVersion?: string;
    defaultWarehouseId?: number | null;
    customRootPath?: string | null;
    scanIntervalSeconds?: number;
    fileStabilitySeconds?: number;
    maxFileSizeMb?: number;
    maxRows?: number;
    isAutoScanEnabled?: boolean;
    statusActionMap?: Record<string, "upsert" | "cancel" | "ignore">;
  }) => Promise<IpcResult<SourceSyncStatus>>;
  erpSyncStatus?: (sourceCode: string) => Promise<IpcResult<SourceSyncStatus>>;
  erpSyncStart?: (sourceCode: string) => Promise<IpcResult<SourceSyncStatus>>;
  erpSyncStop?: (sourceCode: string) => Promise<IpcResult<SourceSyncStatus>>;
  erpSyncScanNow?: (sourceCode: string) => Promise<IpcResult<ScanResult>>;
  erpSyncFilesList?: (input: {
    sourceCode: string;
    status?: string;
    page?: number;
    pageSize?: number;
  }) => Promise<IpcResult<ErpIngestFilesPage>>;
  erpSyncFileGet?: (
    ingestFileId: number,
  ) => Promise<IpcResult<{ file: ErpIngestFileRow; events: IntegrationEvent[] }>>;
  erpSyncFileForceImport?: (input: {
    ingestFileId: number;
    actor: string;
    reason?: string | null;
  }) => Promise<IpcResult<Record<string, unknown>>>;
  erpSyncFileDismissDuplicate?: (input: {
    ingestFileId: number;
    actor: string;
    reason?: string | null;
  }) => Promise<IpcResult<{ id: number; status: "abandoned" }>>;
  erpSyncFolderOpen?: (
    sourceCode: string,
    direction: "inbound" | "outbound",
    subdir: string,
  ) => Promise<IpcResult<{ opened: true; path: string }>>;
  erpSyncPickFolder?: () => Promise<
    IpcResult<{ canceled: boolean; path: string | null }>
  >;
  erpSyncArchiveFolderOpen?: (
    sourceCode: string,
    direction: "inbound" | "outbound",
  ) => Promise<IpcResult<{ opened: true; path: string }>>;
  erpSyncResultFileOpen?: (
    ingestFileId: number,
  ) => Promise<IpcResult<{ opened: true; path: string }>>;
  erpSyncStagingOrdersList?: (input?: {
    sourceId?: number;
    status?: StagingOrderStatus;
    warehouseId?: number;
    search?: string;
    cursor?: KeysetCursor | null;
    pageSize?: number;
  }) => Promise<IpcResult<StagingOrderPage>>;
  erpSyncStagingOrderDetail?: (
    orderId: number,
  ) => Promise<IpcResult<StagingOutboundOrderDetail>>;
  erpSyncStagingOrderManualReview?: (
    input: ManualReviewInput,
  ) => Promise<IpcResult<StagingOutboundOrderDetail>>;
  erpSyncStagingOrderCancelLine?: (
    input: CancelLineInput,
  ) => Promise<IpcResult<StagingOutboundOrderDetail>>;
  erpSyncStagingOrderPromotionPreview?: (
    stagingOrderId: number,
  ) => Promise<IpcResult<PromotionPreview>>;
  erpSyncStagingOrderPromote?: (input: {
    stagingOrderId: number;
    actor: string;
    expectedUpdatedAt?: string | null;
  }) => Promise<IpcResult<OutboundOrderCoreDetail>>;

  // Stage 18.2: inventory audit anomaly scanning.
  auditAnomalyScanStart?: (input: {
    scanType: AuditScanType;
    scopeType?: string;
    scopeId?: string | null;
    createdBy?: string | null;
  }) => Promise<IpcResult<AuditScanRun>>;
  auditAnomalyScanCancel?: (scanRunId: number) => Promise<IpcResult<AuditScanRun>>;
  auditAnomalyScanGet?: (scanRunId: number) => Promise<IpcResult<AuditScanRun | null>>;
  auditAnomalyScanList?: (limit?: number) => Promise<IpcResult<AuditScanRun[]>>;
  auditAnomalyList?: (input?: {
    filter?: AuditAnomalyFilter;
    cursor?: KeysetCursor | null;
    pageSize?: number;
  }) => Promise<IpcResult<AuditAnomalyPage>>;
  auditAnomalyGet?: (anomalyId: number) => Promise<IpcResult<AuditAnomaly | null>>;
  auditAnomalyUpdateStatus?: (
    anomalyId: number,
    status: AuditAnomalyStatus,
    resolutionNote?: string | null,
  ) => Promise<IpcResult<AuditAnomaly>>;

  inboundList?: (
    status?: InboundOrderStatus | "all",
  ) => Promise<IpcResult<InboundOrder[]>>;
  inboundGet?: (id: number) => Promise<IpcResult<InboundOrderDetail>>;
  inboundCreate?: (input?: {
    remark?: string | null;
    createdBy?: string | null;
  }) => Promise<IpcResult<InboundOrder>>;
  inboundUpdate?: (input: {
    id: number;
    remark?: string | null;
  }) => Promise<IpcResult<InboundOrder>>;
  inboundDeleteDraft?: (
    id: number,
  ) => Promise<IpcResult<{ deleted: true }>>;
  inboundStartReceiving?: (id: number) => Promise<IpcResult<InboundOrder>>;
  inboundCancel?: (id: number) => Promise<IpcResult<InboundOrder>>;
  inboundComplete?: (id: number) => Promise<IpcResult<InboundOrderDetail>>;
  inboundUpsertItem?: (input: {
    orderId: number;
    productId: number;
    locationId: number;
    batchNo?: string | null;
    receivedQty: number;
    expectedQty?: number;
    remark?: string | null;
  }) => Promise<IpcResult<InboundOrderItemView>>;
  inboundRemoveItem?: (input: {
    orderId: number;
    itemId: number;
  }) => Promise<IpcResult<{ removed: true }>>;
  inboundActiveLocations?: (
    warehouseId: number,
  ) => Promise<IpcResult<Array<{ id: number; location_code: string }>>>;
  inboundImportPick?: () => Promise<
    IpcResult<{ cancelled: true } | { cancelled: false; filePath: string }>
  >;
  inboundImportParse?: (
    filePath: string,
  ) => Promise<
    IpcResult<{ importId: string; fileName: string; rowCount: number }>
  >;
  inboundImportPreview?: (input: {
    importId: string;
    orderId: number;
    warehouseId: number;
  }) => Promise<IpcResult<InboundImportPreview>>;
  inboundImportCommit?: (input: {
    importId: string;
    orderId: number;
    warehouseId: number;
  }) => Promise<IpcResult<InboundImportCommitResult>>;
  inboundImportCancel?: (
    importId: string,
  ) => Promise<IpcResult<{ cancelled: true }>>;
  inboundImportTemplate?: () => Promise<
    IpcResult<{ cancelled: true } | { cancelled: false; filePath: string }>
  >;
  transferList?: (
    status?: TransferOrderStatus | "all",
  ) => Promise<IpcResult<TransferOrder[]>>;
  transferGet?: (id: number) => Promise<IpcResult<TransferOrderDetail>>;
  transferCreate?: (input?: {
    remark?: string | null;
    createdBy?: string | null;
  }) => Promise<IpcResult<TransferOrder>>;
  transferUpdate?: (input: {
    id: number;
    remark?: string | null;
  }) => Promise<IpcResult<TransferOrder>>;
  transferDeleteDraft?: (
    id: number,
  ) => Promise<IpcResult<{ deleted: true }>>;
  transferStart?: (id: number) => Promise<IpcResult<TransferOrder>>;
  transferCancel?: (id: number) => Promise<IpcResult<TransferOrder>>;
  transferComplete?: (id: number) => Promise<IpcResult<TransferOrderDetail>>;
  transferUpsertItem?: (input: {
    orderId: number;
    productId: number;
    sourceLocationId: number;
    targetLocationId: number;
    batchNo?: string | null;
    quantity: number;
    remark?: string | null;
  }) => Promise<IpcResult<TransferOrderItemView>>;
  transferRemoveItem?: (input: {
    orderId: number;
    itemId: number;
  }) => Promise<IpcResult<{ removed: true }>>;
  transferActiveLocations?: (
    warehouseId: number,
  ) => Promise<IpcResult<Array<{ id: number; location_code: string }>>>;
  outboundList?: (
    status?: OutboundOrderStatus | "all",
  ) => Promise<IpcResult<OutboundOrder[]>>;
  outboundGet?: (id: number) => Promise<IpcResult<OutboundOrderDetail>>;
  outboundCreate?: (input?: {
    remark?: string | null;
    createdBy?: string | null;
  }) => Promise<IpcResult<OutboundOrder>>;
  outboundUpdate?: (input: {
    id: number;
    remark?: string | null;
  }) => Promise<IpcResult<OutboundOrder>>;
  outboundDeleteDraft?: (
    id: number,
  ) => Promise<IpcResult<{ deleted: true }>>;
  outboundStartPicking?: (id: number) => Promise<IpcResult<OutboundOrder>>;
  outboundCancel?: (id: number) => Promise<IpcResult<OutboundOrder>>;
  outboundComplete?: (id: number) => Promise<IpcResult<OutboundOrderDetail>>;
  outboundUpsertItem?: (input: {
    orderId: number;
    productId: number;
    locationId: number;
    batchNo?: string | null;
    quantity: number;
    remark?: string | null;
  }) => Promise<IpcResult<OutboundOrderItemView>>;
  outboundRemoveItem?: (input: {
    orderId: number;
    itemId: number;
  }) => Promise<IpcResult<{ removed: true }>>;
  outboundActiveLocations?: (
    warehouseId: number,
  ) => Promise<IpcResult<Array<{ id: number; location_code: string }>>>;
  outboundCoreList?: (input?: {
    status?: OutboundOrderCoreFilter["status"];
    orderType?: OutboundOrderCoreFilter["orderType"];
    warehouseId?: number;
    search?: string;
    conflictOnly?: boolean;
    cursor?: { createdAt: string; id: number } | null;
    pageSize?: number;
  }) => Promise<IpcResult<OutboundOrderCorePage>>;
  outboundCoreGet?: (id: number) => Promise<IpcResult<OutboundOrderCoreDetail>>;
  outboundCoreCreateManual?: (
    input: CreateManualOutboundOrderInput,
  ) => Promise<IpcResult<OutboundOrderCoreDetail>>;
  outboundCoreUpdate?: (
    input: UpdateOutboundOrderCoreInput,
  ) => Promise<IpcResult<OutboundOrderCoreDetail>>;
  outboundCoreSetReady?: (input: {
    id: number;
    actor?: string | null;
  }) => Promise<IpcResult<OutboundOrderCoreDetail>>;
  outboundCoreHold?: (input: {
    id: number;
    actor?: string | null;
    reason?: string | null;
  }) => Promise<IpcResult<OutboundOrderCoreDetail>>;
  outboundCoreRelease?: (input: {
    id: number;
    actor?: string | null;
  }) => Promise<IpcResult<OutboundOrderCoreDetail>>;
  outboundCoreCancel?: (input: {
    id: number;
    actor?: string | null;
    reason?: string | null;
  }) => Promise<IpcResult<OutboundOrderCoreDetail>>;
  allocationPreview?: (input: {
    orderId: number;
    strategyCode: AllocationStrategyCode;
    allowPartial: boolean;
    manualOverrides?: CommitAllocationInput["manualOverrides"];
  }) => Promise<IpcResult<AllocationPreviewResult>>;
  allocationCommit?: (input: CommitAllocationInput) => Promise<IpcResult<CommitAllocationResult>>;
  allocationRelease?: (input: ReleaseAllocationInput) => Promise<IpcResult<ReleaseAllocationResult>>;
  allocationReallocate?: (input: ReallocateInput) => Promise<IpcResult<CommitAllocationResult>>;
  allocationRecalculate?: (input: {
    orderId: number;
    actor?: string | null;
    reason?: string | null;
  }) => Promise<IpcResult<CommitAllocationResult>>;
  allocationGetDetail?: (orderId: number) => Promise<IpcResult<OrderAllocationDetail>>;
  routingPreview?: (input: {
    orderId: number;
    strategyCode: import("../services/routing/routingTypes.js").RouteStrategyCode;
    routeProfileId?: number | null;
    manualStopOrder?: number[] | null;
  }) => Promise<IpcResult<import("../services/routing/routingTypes.js").RoutePreviewResult>>;
  pickingTaskCreate?: (input: {
    outboundOrderId: number;
    routeId?: number | null;
    allowSkipStop?: boolean;
    actor?: string | null;
  }) => Promise<IpcResult<{ taskId: number; taskNo: string }>>;
  pickingTaskDetail?: (
    taskId: number,
  ) => Promise<IpcResult<import("../services/picking/pickingTypes.js").PickingTaskDetail>>;
  pickingTaskForOrder?: (
    orderId: number,
  ) => Promise<IpcResult<import("../services/picking/pickingTypes.js").PickingTaskDetail | null>>;
  pickingTaskAssign?: (input: Record<string, unknown>) => Promise<IpcResult<{ ok: true }>>;
  pickingTaskStart?: (input: { taskId: number; actor?: string | null }) => Promise<IpcResult<{ ok: true }>>;
  pickingTaskPause?: (input: {
    taskId: number;
    reason: string;
    actor?: string | null;
  }) => Promise<IpcResult<{ ok: true }>>;
  pickingTaskResume?: (input: { taskId: number; actor?: string | null }) => Promise<IpcResult<{ ok: true }>>;
  pickingTaskCancel?: (input: {
    taskId: number;
    actor?: string | null;
    reason?: string | null;
  }) => Promise<IpcResult<{ ok: true }>>;
  pickingTaskComplete?: (input: {
    taskId: number;
    actor?: string | null;
    deviceId?: string | null;
    recordRemainingAsShortage?: boolean;
  }) => Promise<IpcResult<{ status: string; shortageItems?: Array<{ itemId: number; shortQuantity: number; productId: number }> }>>;
  pickingTaskReopen?: (input: {
    taskId: number;
    actor?: string | null;
    reason?: string | null;
  }) => Promise<IpcResult<{ ok: true }>>;
  pickingScanLocation?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  pickingScanProduct?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  pickingConfirmQuantity?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  pickingReportShort?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  pickingCompleteStop?: (input: {
    taskId: number;
    actor?: string | null;
  }) => Promise<IpcResult<Record<string, unknown>>>;
  pickingSkipStop?: (input: {
    taskId: number;
    reason: string;
    actor?: string | null;
  }) => Promise<IpcResult<Record<string, unknown>>>;
  waveCandidates?: (input: Record<string, unknown>) => Promise<IpcResult<unknown>>;
  wavePreview?: (input: Record<string, unknown>) => Promise<IpcResult<unknown>>;
  waveCreate?: (input: Record<string, unknown>) => Promise<IpcResult<{ waveId: number; waveNo: string }>>;
  waveDetail?: (waveId: number) => Promise<IpcResult<import("../services/wave/waveTypes.js").WaveDetail>>;
  wavePage?: (input: Record<string, unknown>) => Promise<IpcResult<{ rows: Array<Record<string, unknown>>; nextCursor: number | null }>>;
  waveRelease?: (input: { waveId: number; actor?: string | null }) => Promise<IpcResult<{ ok: true }>>;
  waveAssign?: (input: Record<string, unknown>) => Promise<IpcResult<{ ok: true }>>;
  waveStart?: (input: { waveId: number; actor?: string | null }) => Promise<IpcResult<{ ok: true }>>;
  wavePause?: (input: { waveId: number; actor?: string | null }) => Promise<IpcResult<{ ok: true }>>;
  waveResume?: (input: { waveId: number; actor?: string | null }) => Promise<IpcResult<{ ok: true }>>;
  waveCancel?: (input: {
    waveId: number;
    actor?: string | null;
    reason?: string | null;
  }) => Promise<IpcResult<{ ok: true }>>;
  waveScanLocation?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  waveScanProduct?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  waveScanContainer?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  waveConfirmPick?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  waveConfirmSort?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  waveReportShort?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  waveCompleteStop?: (input: {
    waveId: number;
    actor?: string | null;
  }) => Promise<IpcResult<Record<string, unknown>>>;
  waveComplete?: (input: {
    waveId: number;
    actor?: string | null;
  }) => Promise<IpcResult<{ status: string }>>;
  waveEventsPage?: (input: Record<string, unknown>) => Promise<IpcResult<{ rows: Array<Record<string, unknown>>; nextCursor: number | null }>>;
  reallocationRequestCreate?: (input: Record<string, unknown>) => Promise<IpcResult<{ requestId: number; requestNo: string }>>;
  reallocationRequestsPage?: (input: Record<string, unknown>) => Promise<IpcResult<{ rows: Array<Record<string, unknown>>; nextCursor: number | null }>>;
  reallocationRequestDetail?: (requestId: number) => Promise<IpcResult<Record<string, unknown>>>;
  reallocationPreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reallocationApprove?: (input: Record<string, unknown>) => Promise<IpcResult<{ decisionId: number }>>;
  reallocationApprovePartial?: (input: Record<string, unknown>) => Promise<IpcResult<{ decisionId: number }>>;
  reallocationReject?: (input: Record<string, unknown>) => Promise<IpcResult<{ decisionId: number }>>;
  reallocationAcceptShortage?: (input: Record<string, unknown>) => Promise<IpcResult<{ decisionId: number }>>;
  reallocationApply?: (input: Record<string, unknown>) => Promise<IpcResult<{ requestId: number; patchSetId: number; appliedQuantity: number }>>;
  reallocationEventsPage?: (input: Record<string, unknown>) => Promise<IpcResult<{ rows: Array<Record<string, unknown>>; nextCursor: number | null }>>;
  reallocationExecutionPatchDetail?: (patchSetId: number) => Promise<IpcResult<Record<string, unknown>>>;
  shipmentCreate?: (input: Record<string, unknown>) => Promise<IpcResult<{ shipmentId: number; shipmentNo: string }>>;
  shipmentPreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  shipmentConfirm?: (input: Record<string, unknown>) => Promise<
    IpcResult<{
      shipmentId: number;
      confirmationId: number;
      confirmedQuantity: number;
      duplicate: boolean;
      orderStatus: string;
      shipmentStatus: string;
    }>
  >;
  shipmentConfirmPartial?: (input: Record<string, unknown>) => Promise<
    IpcResult<{
      shipmentId: number;
      confirmationId: number;
      confirmedQuantity: number;
      duplicate: boolean;
      orderStatus: string;
      shipmentStatus: string;
    }>
  >;
  shipmentCancel?: (input: Record<string, unknown>) => Promise<IpcResult<{ shipmentId: number }>>;
  shipmentDetail?: (shipmentId: number) => Promise<IpcResult<Record<string, unknown>>>;
  shipmentPage?: (input: Record<string, unknown>) => Promise<
    IpcResult<{ rows: Array<Record<string, unknown>>; nextCursor: number | null }>
  >;
  shipmentEligibleOrdersPage?: (input: Record<string, unknown>) => Promise<
    IpcResult<{ rows: Array<Record<string, unknown>>; nextCursor: number | null }>
  >;
  shipmentBackorderPreview?: (input: {
    shipmentId: number;
    actor?: string | null;
  }) => Promise<
    IpcResult<{
      outboundOrderId: number;
      warehouseId: number;
      shipmentId: number;
      missingTotal: number;
      items: Array<{
        productId: number;
        productReference: string;
        missingQuantity: number;
        onHand: number;
        available: number;
      }>;
    }>
  >;
  shipmentBackorderCreate?: (input: { shipmentId: number; actor?: string | null; idempotencyKey?: string | null }) => Promise<
    IpcResult<{
      backorderOrderId: number;
      backorderOrderNo: string;
      missingTotal: number;
      items: Array<{ productId: number; productReference: string; missingQuantity: number }>;
      duplicate: boolean;
    }>
  >;
  shipmentEventsPage?: (input: Record<string, unknown>) => Promise<
    IpcResult<{ rows: Array<Record<string, unknown>>; nextCursor: number | null }>
  >;
  shipmentTransactionsPage?: (input: Record<string, unknown>) => Promise<
    IpcResult<{ rows: Array<Record<string, unknown>>; nextCursor: number | null }>
  >;
  shipmentExportShippable?: (input: {
    shipmentId: number;
    outputPath?: string | null;
    role?: string | null;
  }) => Promise<
    IpcResult<
      | { cancelled: true }
      | {
          cancelled: false;
          path: string;
          fileName: string;
          rowCount: number;
          customerName: string | null;
        }
    >
  >;
  agingDashboard?: (input?: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  agingRelationsPage?: (input?: Record<string, unknown>) => Promise<
    IpcResult<{ items: Array<Record<string, unknown>>; total: number; page: number; pageSize: number }>
  >;
  agingLayersPage?: (input: Record<string, unknown>) => Promise<
    IpcResult<{ items: Array<Record<string, unknown>> }>
  >;
  agingBucketsList?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  agingRulesList?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  agingRebuildStart?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  agingRebuildResume?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  agingRebuildGet?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  agingReconcile?: (input?: Record<string, unknown>) => Promise<
    IpcResult<{ issues: Array<Record<string, unknown>>; checked: number }>
  >;
  agingAllocationNote?: (input?: Record<string, unknown>) => Promise<
    IpcResult<{ grain: string; note: string; usesTrueAgingLayers: boolean }>
  >;
  abcDashboard?: (input?: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  abcProductsPage?: (input?: Record<string, unknown>) => Promise<
    IpcResult<{ items: Array<Record<string, unknown>>; total: number; page: number; pageSize: number }>
  >;
  abcRunsPage?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  abcRunPreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  abcRunCommit?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  abcRunDetail?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  abcPolicies?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  abcPolicySave?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  abcAlertsPage?: (input: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  abcExport?: (input: Record<string, unknown>) => Promise<
    IpcResult<{ format: string; content: string; contentType: string }>
  >;
  abcXyzMatrix?: (input?: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayTasksPage?: (input?: Record<string, unknown>) => Promise<
    IpcResult<{ items: Array<Record<string, unknown>>; total: number; page: number; pageSize: number }>
  >;
  putawayTaskDetail?: (input: Record<string, unknown>) => Promise<
    IpcResult<{ task: Record<string, unknown>; items: Array<Record<string, unknown>> }>
  >;
  putawayTaskCreate?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayRecommendPreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayBatchRecommendPreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayRecommendationDetail?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayCandidates?: (input: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  putawayTaskStart?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayScanSource?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayScanProduct?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayScanBatch?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayScanTarget?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayExecute?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayOverride?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayTaskComplete?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayPolicies?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  putawayPolicySave?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayEventsPage?: (input?: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayPdaPublish?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  putawayPdaLookup?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingDashboard?: (input?: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingOrdersPage?: (input?: Record<string, unknown>) => Promise<
    IpcResult<{ items: Array<Record<string, unknown>>; total: number; page: number; pageSize: number }>
  >;
  smartPickingOrderDetail?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingPreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingCommit?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingPlans?: (input: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  smartPickingPlanDetail?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingCompare?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingWavesPage?: (input?: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingWavePreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingWaveCommit?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingOperatorLoad?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  smartPickingCongestion?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  smartPickingShortPicks?: (input?: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingReallocate?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingPolicies?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  smartPickingPolicySave?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  smartPickingRunsPage?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  warehouseMapWarehouses?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  warehouseMapCurrent?: (input?: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  warehouseMapVersions?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  warehouseMapVersionDetail?: (input?: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  warehouseMapLocationDetail?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  warehouseMapSearch?: (input: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  warehouseMapHeatmapPreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  warehouseMapHeatmapRun?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  warehouseMapHeatmapDetail?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  warehouseMapHeatmapHistory?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  warehouseMapRoutePreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  warehouseMapExceptions?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  warehouseMapExport?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  routingCommit?: (
    input: import("../services/routing/routingTypes.js").CommitRouteInput,
  ) => Promise<IpcResult<import("../services/routing/routingTypes.js").CommitRouteResult>>;
  routingRecalculate?: (input: {
    orderId: number;
    actor?: string | null;
    reason?: string | null;
  }) => Promise<IpcResult<import("../services/routing/routingTypes.js").CommitRouteResult>>;
  routingManualPreview?: (input: {
    orderId: number;
    manualStopOrder: number[];
  }) => Promise<IpcResult<import("../services/routing/routingTypes.js").RoutePreviewResult>>;
  routingManualCommit?: (input: {
    orderId: number;
    manualStopOrder: number[];
    previewToken?: string | null;
    actor?: string | null;
  }) => Promise<IpcResult<import("../services/routing/routingTypes.js").CommitRouteResult>>;
  routingGetOrderDetail?: (
    orderId: number,
  ) => Promise<IpcResult<import("../services/routing/routingTypes.js").OrderRouteDetail>>;
  routingRouteDetail?: (routeId: number) => Promise<IpcResult<Record<string, unknown>>>;
  routingProfilesList?: (warehouseId: number) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  routingLocationMappingStatus?: (input: {
    orderId: number;
  }) => Promise<IpcResult<Record<string, unknown>>>;
  stocktakeList?: (
    status?: StocktakeOrderStatus | "all",
  ) => Promise<IpcResult<StocktakeOrder[]>>;
  stocktakeGet?: (id: number) => Promise<IpcResult<StocktakeOrderDetail>>;
  stocktakeCreate?: (input: {
    warehouseId: number;
    scopeType: StocktakeScopeType;
    aisles?: string[];
    locationIds?: number[];
    remark?: string | null;
    createdBy?: string | null;
    countMode?: "detailed" | "quick";
  }) => Promise<IpcResult<StocktakeOrder>>;
  stocktakeUpdate?: (input: {
    id: number;
    remark?: string | null;
  }) => Promise<IpcResult<StocktakeOrder>>;
  stocktakeDeleteDraft?: (
    id: number,
  ) => Promise<IpcResult<{ deleted: true }>>;
  stocktakeStart?: (id: number) => Promise<IpcResult<StocktakeOrderDetail>>;
  stocktakePdaClaimQr?: (input: {
    orderId: number;
    operator?: string | null;
    serverUrl?: string;
  }) => Promise<
    IpcResult<{
      jobId: number;
      jobUuid: string;
      assignmentId: number;
      assignmentUuid: string;
      zoneName: string;
      createdJob: boolean;
      serverUrl: string;
      payload: Record<string, unknown>;
      json: string;
      dataUrl: string;
      expiresAt: string;
    }>
  >;
  stocktakeCancel?: (id: number) => Promise<IpcResult<StocktakeOrder>>;
  stocktakeEnterReview?: (
    id: number,
  ) => Promise<IpcResult<StocktakeOrderDetail>>;
  stocktakeComplete?: (
    id: number,
  ) => Promise<IpcResult<StocktakeCompleteResult>>;
  stocktakeUpdateCount?: (input: {
    orderId: number;
    itemId: number;
    countedQuantity: number;
    remark?: string | null;
  }) => Promise<IpcResult<StocktakeItemView>>;
  stocktakeAddSurplus?: (input: {
    orderId: number;
    productId: number;
    locationId: number;
    batchNo?: string | null;
    countedQuantity: number;
    remark?: string | null;
  }) => Promise<IpcResult<StocktakeItemView>>;
  stocktakeItemsPage?: (input: {
    orderId: number;
    page?: number;
    pageSize?: number;
    filter?: StocktakeItemFilter;
  }) => Promise<IpcResult<StocktakeItemsPage>>;
  stocktakeScopeOptions?: (warehouseId: number) => Promise<
    IpcResult<{
      aisles: string[];
      locations: Array<{ id: number; location_code: string; aisle: string }>;
    }>
  >;
  stocktakeScopePreview?: (input: {
    warehouseId: number;
    scopeType: StocktakeScopeType;
    aisles?: string[];
    locationIds?: number[];
  }) => Promise<IpcResult<StocktakeScopeSummary>>;
  stocktakeExportDifferences?: (input: {
    orderId: number;
    allItems?: boolean;
  }) => Promise<
    IpcResult<{ cancelled: true } | { cancelled: false; path: string }>
  >;
  stocktakeQuickStart?: (id: number) => Promise<IpcResult<unknown>>;
  stocktakeQuickScan?: (input: unknown) => Promise<IpcResult<unknown>>;
  stocktakeQuickVoidEntry?: (input: unknown) => Promise<IpcResult<unknown>>;
  stocktakeQuickEntriesPage?: (input: unknown) => Promise<IpcResult<unknown>>;
  stocktakeQuickSummaryPage?: (input: unknown) => Promise<IpcResult<unknown>>;
  stocktakeQuickSummary?: (id: number) => Promise<IpcResult<unknown>>;
  stocktakeQuickEnterReview?: (id: number) => Promise<IpcResult<unknown>>;
  stocktakeQuickComplete?: (id: number) => Promise<IpcResult<unknown>>;
  stocktakeQuickCreateDetailedReview?: (
    input: unknown,
  ) => Promise<IpcResult<unknown>>;
  stocktakeQuickExportEntries?: (
    orderId: number,
    language?: string,
  ) => Promise<
    IpcResult<{ cancelled: true } | { cancelled: false; bytesWritten: number }>
  >;
  stocktakeQuickExportSummary?: (
    orderId: number,
    language?: string,
  ) => Promise<
    IpcResult<{ cancelled: true } | { cancelled: false; bytesWritten: number }>
  >;
  // Stage 11 layout (optional on mocks; required in Electron preload)
  layoutListWarehouses?: () => Promise<IpcResult<unknown>>;
  layoutCreateWarehouse?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutUpdateWarehouse?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutPreviewDeleteWarehouse?: (
    warehouseId: number,
  ) => Promise<IpcResult<unknown>>;
  layoutCommitDeleteWarehouse?: (
    warehouseId: number,
  ) => Promise<IpcResult<unknown>>;
  layoutGetStructure?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutCreateAisle?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutPreviewRenameAisle?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutCommitRenameAisle?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutPreviewDeleteAisle?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutCommitDeleteAisle?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutReorderAisles?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutPreviewGenerate?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutCommitGenerate?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutPreviewStatus?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutCommitStatus?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutPreviewStructureRange?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutCommitStructureRange?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutPreviewStructureIds?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutCommitStructureIds?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutPreviewDeleteLocations?: (
    input: unknown,
  ) => Promise<IpcResult<unknown>>;
  layoutCommitDeleteLocations?: (
    input: unknown,
  ) => Promise<IpcResult<unknown>>;
  layoutPreviewClearAssociations?: (
    input: unknown,
  ) => Promise<IpcResult<unknown>>;
  layoutCommitClearAssociations?: (
    input: unknown,
  ) => Promise<IpcResult<unknown>>;
  layoutListTemplates?: () => Promise<IpcResult<unknown>>;
  layoutSaveTemplate?: (input: unknown) => Promise<IpcResult<unknown>>;
  layoutDeleteTemplate?: (id: number) => Promise<IpcResult<unknown>>;
  layoutExportCsv?: (input: unknown) => Promise<IpcResult<unknown>>;
  // Stage 16 mobile
  mobileGetSettings?: () => Promise<IpcResult<unknown>>;
  mobileSaveSettings?: (settings: unknown) => Promise<IpcResult<unknown>>;
  mobileGenerateToken?: () => Promise<IpcResult<string>>;
  mobileServerStatus?: () => Promise<IpcResult<unknown>>;
  mobileServerRestart?: () => Promise<IpcResult<unknown>>;
  mobileListUploads?: (filter?: unknown) => Promise<IpcResult<unknown>>;
  mobileGetUpload?: (id: number) => Promise<IpcResult<unknown>>;
  mobileResolveUploadItem?: (input: unknown) => Promise<IpcResult<unknown>>;
  mobileQrPayload?: (includeToken?: boolean) => Promise<IpcResult<unknown>>;
  mobileProductSearch?: (query: string) => Promise<IpcResult<unknown>>;
  mobileListJobs?: (filter?: unknown) => Promise<IpcResult<unknown>>;
  mobileCreateJob?: (input: unknown) => Promise<IpcResult<unknown>>;
  mobilePublishJob?: (jobId: number) => Promise<IpcResult<unknown>>;
  mobileGetJob?: (jobId: number) => Promise<IpcResult<unknown>>;
  mobileJobCanEnterReview?: (jobId: number) => Promise<IpcResult<unknown>>;
  mobileListConflicts?: (jobId: number) => Promise<IpcResult<unknown>>;
  mobileResolveConflict?: (input: unknown) => Promise<IpcResult<unknown>>;
  mobileReadiness?: () => Promise<IpcResult<unknown>>;
  mobileListDevices?: () => Promise<
    IpcResult<import("../services/mobile/MobileDeviceRegistryService.js").MobileDeviceRow[]>
  >;
  mobileSetDeviceStatus?: (input: unknown) => Promise<IpcResult<unknown>>;
  // Stage 17.1 warehouse floor overview
  floorMapGetLayout?: (
    warehouseId: number,
  ) => Promise<IpcResult<FloorMapLayout | null>>;
  floorMapGenerate?: (
    warehouseId: number,
    options?: GenerateFloorMapOptions,
  ) => Promise<IpcResult<FloorMapLayoutDraft>>;
  floorMapSave?: (
    warehouseId: number,
    payload: FloorMapLayoutDraft,
  ) => Promise<IpcResult<FloorMapLayout>>;
  floorMapDelete?: (
    layoutId: number,
  ) => Promise<IpcResult<{ deleted: boolean }>>;
  floorMapOverview?: (
    warehouseId: number,
  ) => Promise<IpcResult<FloorMapOverviewData>>;
  floorMapStatistics?: (
    warehouseId: number,
  ) => Promise<IpcResult<FloorMapStatistics>>;
  floorMapSearch?: (
    warehouseId: number | null,
    query: string,
  ) => Promise<IpcResult<FloorMapSearchResult[]>>;
  floorMapRackDetail?: (
    warehouseId: number,
    aisle: string,
    zone: number,
  ) => Promise<IpcResult<WarehouseMapZoneView>>;
  floorMapLocationDetail?: (
    locationId: number,
  ) => Promise<IpcResult<WarehouseMapLocationDetail>>;
  floorMapGetView?: (
    warehouseId: number,
  ) => Promise<IpcResult<FloorMapViewState>>;
  floorMapSetView?: (
    warehouseId: number,
    state: FloorMapViewState,
  ) => Promise<IpcResult<FloorMapViewState>>;
  floorMapSaveBlocks?: (
    layoutId: number,
    blocks: FloorMapBlockEditInput[],
    opts?: FloorMapEditOptions,
  ) => Promise<IpcResult<FloorMapBlock[]>>;
  // Stage 17.2
  getAppBuildInfo?: () => Promise<IpcResult<AppBuildInfo>>;
  floorMapPickBackgroundFile?: () => Promise<
    IpcResult<
      | { cancelled: true }
      | { cancelled: false; filePath: string; fileName: string }
    >
  >;
  floorMapImportBackground?: (
    warehouseId: number,
    sourcePath: string,
    sessionToken: string,
  ) => Promise<IpcResult<WarehouseMapBackground>>;
  floorMapDeleteBackground?: (
    backgroundId: number,
    sessionToken: string,
  ) => Promise<IpcResult<{ deleted: boolean }>>;
  floorMapListBackgrounds?: (
    warehouseId: number,
  ) => Promise<IpcResult<WarehouseMapBackground[]>>;
  floorMapUpdateBackgroundTransform?: (
    layoutId: number,
    transform: Record<string, unknown>,
    sessionToken: string,
  ) => Promise<IpcResult<FloorMapLayout>>;
  floorMapBackgroundDataUrl?: (backgroundId: number) => Promise<IpcResult<string>>;
  floorMapPinStatus?: () => Promise<IpcResult<{ configured: boolean }>>;
  floorMapVerifyPin?: (pin: string) => Promise<IpcResult<{ valid: boolean }>>;
  floorMapSetPin?: (
    pin: string,
    sessionToken?: string,
  ) => Promise<IpcResult<{ configured: boolean }>>;
  floorMapStartEditSession?: (
    pin?: string,
  ) => Promise<IpcResult<{ token: string; expiresAt: number }>>;
  floorMapEndEditSession?: (sessionToken: string) => Promise<IpcResult<{ ended: true }>>;
  floorMapGetDraft?: (
    warehouseId: number,
    sessionToken: string,
  ) => Promise<IpcResult<FloorMapLayout>>;
  floorMapSaveDraft?: (
    layoutId: number,
    payload: FloorMapDraftSavePayload,
    sessionToken: string,
  ) => Promise<IpcResult<FloorMapLayout>>;
  floorMapPublishPreview?: (warehouseId: number) => Promise<
    IpcResult<{
      issues: LayoutValidationIssue[];
      diffResult: FloorMapDiffResult;
      diffSummary: FloorMapDiffSummary;
      highRisk: PublishHighRiskFlags;
    }>
  >;
  floorMapPublishDraft?: (
    warehouseId: number,
    opts: { note?: string | null; createdBy?: string | null } | undefined,
    sessionToken: string,
  ) => Promise<IpcResult<PublishDraftResult>>;
  floorMapDeleteDraft?: (
    draftLayoutId: number,
    sessionToken: string,
  ) => Promise<IpcResult<{ deleted: boolean }>>;
  floorMapListVersions?: (
    warehouseId: number,
  ) => Promise<IpcResult<WarehouseMapLayoutVersion[]>>;
  floorMapRestoreVersion?: (
    versionId: number,
    sessionToken: string,
  ) => Promise<IpcResult<FloorMapLayout>>;
  floorMapValidateLayout?: (layoutId: number) => Promise<IpcResult<LayoutValidationIssue[]>>;
  floorMapInvalidateLocations?: (locationIds: number[]) => Promise<IpcResult<FloorMapCell[]>>;
  floorMapExportPng?: (
    warehouseId: number,
    options?: ExportLayoutOptions,
  ) => Promise<IpcResult<ExportLayoutResult>>;
  floorMapDraftOverview?: (
    warehouseId: number,
    sessionToken: string,
  ) => Promise<IpcResult<FloorMapOverviewData>>;
  // Stage 17.3
  floorMapDiffVersions?: (
    refA: DiffRef,
    refB: DiffRef,
  ) => Promise<IpcResult<FloorMapDiffResult>>;
  floorMapDiffDraftPublished?: (
    warehouseId: number,
  ) => Promise<IpcResult<FloorMapDiffResult>>;
  floorMapDiffExportCsv?: (
    diffResult: FloorMapDiffResult,
    defaultFileName?: string,
  ) => Promise<IpcResult<CancellableResult<{ bytesWritten: number }>>>;
  floorMapBatchPreview?: (
    operation: string,
    blocks: BatchEditableBlock[],
    target?: number,
  ) => Promise<IpcResult<BatchEditResult[]>>;
  floorMapAutoArrangePreview?: (
    operation: string,
    blocks: BatchEditableBlock[],
    options?: ArrangeOptions,
  ) => Promise<IpcResult<BatchEditResult[]>>;
  floorMapGuidesList?: (layoutId: number) => Promise<IpcResult<FloorMapGuide[]>>;
  floorMapGuidesSave?: (
    layoutId: number,
    guides: FloorMapGuideDraft[],
    sessionToken: string,
  ) => Promise<IpcResult<FloorMapGuide[]>>;
  floorMapExportPdf?: (
    warehouseId: number,
    options?: FloorMapExportPdfOptions,
  ) => Promise<IpcResult<CancellableResult<{ bytesWritten: number }>>>;
  floorMapExportPngOptions?: (
    warehouseId: number,
    options?: FloorMapExportPngOptions,
  ) => Promise<IpcResult<ExportLayoutPngBytesResult>>;
  floorMapExportTemplateList?: (
    warehouseId?: number | null,
  ) => Promise<IpcResult<ExportTemplate[]>>;
  floorMapExportTemplateCreate?: (
    draft: ExportTemplateDraft,
  ) => Promise<IpcResult<ExportTemplate>>;
  floorMapExportTemplateUpdate?: (
    id: number,
    draft: ExportTemplateDraft,
  ) => Promise<IpcResult<ExportTemplate>>;
  floorMapExportTemplateDelete?: (id: number) => Promise<IpcResult<{ deleted: boolean }>>;
  floorMapBackupCreate?: () => Promise<IpcResult<CancellableResult<CreateBackupResult>>>;
  floorMapBackupRestore?: (
    sessionToken: string,
  ) => Promise<IpcResult<CancellableResult<RestoreBackupResult>>>;
  floorMapLayerStocktake?: (
    warehouseId: number,
  ) => Promise<IpcResult<FloorMapLayerStocktakeData>>;

  cycleCountDashboard?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountPlansPage?: (input: Record<string, unknown>) => Promise<
    IpcResult<{ items: Array<Record<string, unknown>>; total: number }>
  >;
  cycleCountPlanPreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountPlanPublish?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountPlanDetail?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountTasksPage?: (input: Record<string, unknown>) => Promise<
    IpcResult<{ items: Array<Record<string, unknown>>; total: number }>
  >;
  cycleCountTaskDetail?: (input: Record<string, unknown>) => Promise<
    IpcResult<{ task: Record<string, unknown>; items: Array<Record<string, unknown>> }>
  >;
  cycleCountTaskAssign?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountTaskStart?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountScanLocation?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountScanProduct?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountScanBatch?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountCountSubmit?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountTaskComplete?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountRecountCreate?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountReview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountApprove?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountReject?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountAdjust?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountMetrics?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountHeatmap?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountPolicies?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  cycleCountPolicySave?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  cycleCountExport?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;

  replenishmentDashboard?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentSuggestionsPage?: (input: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  replenishmentPreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentCommit?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentTasksPage?: (input: Record<string, unknown>) => Promise<
    IpcResult<{ items: Array<Record<string, unknown>>; total: number }>
  >;
  replenishmentTaskDetail?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentTaskAssign?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentTaskStart?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentScanSource?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentScanProduct?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentScanBatch?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentScanTarget?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentExecute?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentTaskCancel?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentPolicies?: (input?: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  replenishmentPolicySave?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentProfiles?: (input: Record<string, unknown>) => Promise<IpcResult<Array<Record<string, unknown>>>>;
  replenishmentProfileSave?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentMetrics?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentHeatmap?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentEventsPage?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentRunsPage?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentWaveCheck?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentComparePick?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  replenishmentLegacyGuard?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;

  operationsDashboard?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsKpis?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsTrends?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsAlertsPage?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsAlertDetail?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsAlertAcknowledge?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsAlertAssign?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsAlertSnooze?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsAlertResolve?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsAlertReopen?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsRunPreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsRunCommit?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsRunsPage?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsPolicies?: (input?: Record<string, unknown>) => Promise<IpcResult<unknown>>;
  operationsPolicySave?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsRecommendations?: (input: Record<string, unknown>) => Promise<IpcResult<unknown>>;
  operationsMapAlerts?: (input: Record<string, unknown>) => Promise<IpcResult<unknown>>;
  operationsMetricsRefresh?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  operationsExport?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsDefinitions?: (input?: Record<string, unknown>) => Promise<IpcResult<unknown>>;
  reportsDefinitionDetail?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsPreview?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsRunCreate?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsRunDetail?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsRunsPage?: (input?: Record<string, unknown>) => Promise<IpcResult<unknown>>;
  reportsRunCancel?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsRunResume?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsSavedPage?: (input: Record<string, unknown>) => Promise<IpcResult<unknown>>;
  reportsSavedCreate?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsSavedUpdate?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsSavedDelete?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsExportCsv?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsExportXlsx?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsExportPdf?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsPrint?: (input: Record<string, unknown>) => Promise<IpcResult<Record<string, unknown>>>;
  reportsEventsPage?: (input?: Record<string, unknown>) => Promise<IpcResult<unknown>>;

  authLogin?: (payload: { username: string; password: string }) => Promise<
    IpcResult<{ token: string; expiresAt: number; user: import("../services/auth/authTypes.js").WmsUser }>
  >;
  authLogout?: (payload: { sessionToken: string | null }) => Promise<IpcResult<{ ok: true }>>;
  authSession?: (payload: { sessionToken: string | null }) => Promise<
    IpcResult<import("../services/auth/authTypes.js").AuthSession | null>
  >;
  authChangePassword?: (payload: {
    sessionToken: string | null;
    currentPassword: string;
    newPassword: string;
  }) => Promise<IpcResult<import("../services/auth/authTypes.js").WmsUser>>;
  authUsersList?: (payload: { sessionToken: string | null }) => Promise<
    IpcResult<import("../services/auth/authTypes.js").WmsUser[]>
  >;
  authUsersCreate?: (payload: {
    sessionToken: string | null;
    username: string;
    password: string;
    displayName: string;
    role: import("../services/auth/authTypes.js").WmsUserRole;
  }) => Promise<IpcResult<import("../services/auth/authTypes.js").WmsUser>>;
  authUsersUpdate?: (payload: {
    sessionToken: string | null;
    userId: number;
    displayName?: string;
    role?: import("../services/auth/authTypes.js").WmsUserRole;
    isActive?: boolean;
    password?: string;
  }) => Promise<IpcResult<import("../services/auth/authTypes.js").WmsUser>>;
  authPurgeDomainsList?: (payload: { sessionToken: string | null }) => Promise<
    IpcResult<import("../services/auth/authTypes.js").DataPurgeDomain[]>
  >;
  authPurgeExecute?: (payload: {
    sessionToken: string | null;
    domains: import("../services/auth/authTypes.js").DataPurgeDomain[];
  }) => Promise<IpcResult<import("../services/auth/authTypes.js").DataPurgeResult>>;
}


export function getWarehouseMapClient(): WarehouseMapClient {
  if (typeof window === "undefined" || !window.wmsApi) {
    throw new Error(
      "Warehouse Map API is unavailable. Run inside the Electron desktop shell.",
    );
  }
  return window.wmsApi;
}

export function userFacingError(result: IpcResult<unknown>): string {
  if (result.ok) return "";
  const localizeMessage = (message: string) => {
    const code = String(message ?? "").trim();
    if (!code) return code;
    const bare = code.replace(/:\d+$/, "");
    for (const candidate of [code, bare]) {
      for (const prefix of [
        "errors.codes",
        "picking.errors",
        "smartPicking.errors",
        "stocktake.errors",
        "cycleCount.errors",
        "inbound.errors",
        "outbound.errors",
        "outboundCore.errors",
        "shipment.errors",
        "transfer.errors",
        "inventoryImport.errors",
        "erpSync.errors",
        "auth.errors",
      ]) {
        const key = `${prefix}.${candidate}`;
        const labeled = t(key);
        if (labeled !== key) return labeled;
      }
    }
    return code;
  };
  switch (result.error.code) {
    case "VALIDATION_ERROR":
      return t("errors.validationPrefix", {
        message: localizeMessage(result.error.message),
      });
    case "NOT_FOUND":
      return t("errors.notFoundPrefix", {
        message: localizeMessage(result.error.message),
      });
    case "DATABASE_ERROR":
      return t("errors.database");
    case "INSUFFICIENT_STOCK":
      return t("errors.insufficientStock");
    default:
      return t("errors.unknown");
  }
}
