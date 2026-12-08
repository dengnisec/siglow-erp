# Release 1.0 Security Findings

Generated: 2026-08-01T21:41:40.707Z

**Overall: WARN** (3 PASS, 2 WARN, 0 FAIL)

| ID | Status | Title |
| --- | --- | --- |
| electron-webprefs | PASS | Electron webPreferences hardened |
| renderer-surface | WARN | dangerouslySetInnerHTML in label preview (SVG barcodes) |
| preload-ipc | PASS | Preload IPC surface enumerated |
| codebase-grep | PASS | TODO/FIXME/secrets grep summary |
| csv-escape | WARN | CSV formula-injection guard (escapeCsvField) |

## Details

### electron-webprefs — PASS: Electron webPreferences hardened

```text
electron/main.ts: contextIsolation=true, nodeIntegration=false
```

### renderer-surface — WARN: dangerouslySetInnerHTML in label preview (SVG barcodes)

```text
4 hit(s):
src/ui/LabelDragPreview.tsx:198 [dangerouslySetInnerHTML] dangerouslySetInnerHTML={{ __html: code128Svg ?? "" }}
src/ui/LabelDragPreview.tsx:210 [dangerouslySetInnerHTML] dangerouslySetInnerHTML={{ __html: qrSvg }}
src/ui/LabelDragPreview.tsx:269 [dangerouslySetInnerHTML] dangerouslySetInnerHTML={{ __html: code128Svg }}
src/ui/LabelDragPreview.tsx:295 [dangerouslySetInnerHTML] dangerouslySetInnerHTML={{ __html: qrSvg }}

SVG is generated internally for barcode/QR preview — review for untrusted HTML.
```

### preload-ipc — PASS: Preload IPC surface enumerated

```text
wmsApi methods (473):
listWarehouses, listAisles, listZones, getZoneView, getLocationDetail, searchProducts, findProductByBarcode, listProducts, createProduct, updateProduct, deleteProduct, archiveProduct, runWarehouseAudit, exportWarehouseAuditCsv, estimateLabels, previewLabels, exportLabelsPdf, printLabels, listPrinters, plLabelsFilterOptions, plLabelsTemplates, plLabelsItemsPage, plLabelsResolveSelection, plLabelsPreview, plLabelsExportPdf, plLabelsPrint, plLabelsJobsPage, pickProductImportFile, parseProductImportFile, previewProductImport, commitProductImport, exportProductImportErrors, pickInventoryImportFile, parseInventoryImportFile, previewInventoryImport, commitInventoryImport, exportInventoryImportErrors, downloadInventoryImportTemplate, cancelInventoryImport, onInventoryChanged, inventoryAuditTransactionsPage, inventoryAuditTransactionDetail, inventoryAuditEventsPage, inventoryAuditEventDetail, inventoryAuditTimeline, inventoryAuditFilterOptions, inventoryAuditExportTransactions, inventoryAuditRelationshipSummary, inventoryCorrectionPreview, inventoryCorrectionCreate, integrationSourcesList, integrationJobsList, integrationJobGet, integrationJobEvents, integrationLinksList, integrationWritebacksList, integrationMockSalesOrderSync, integrationMockWritebackRun, integrationMockSetFixtureStatus, erpSyncSourceConfigure, erpSyncStatus, erpSyncStart, erpSyncStop, erpSyncScanNow, erpSyncFilesList, erpSyncFileGet, erpSyncFolderOpen, erpSyncArchiveFolderOpen, erpSyncResultFileOpen, erpSyncStagingOrdersList, erpSyncStagingOrderDetail, erpSyncStagingOrderManualReview, erpSyncStagingOrderCancelLine, erpSyncStagingOrderPromotionPreview, erpSyncStagingOrderPromote, auditAnomalyScanStart, auditAnomalyScanCancel, auditAnomalyScanGet, auditAnomalyScanList, auditAnomalyList, auditAnomalyGet, auditAnomalyUpdateStatus, inboundList, inboundGet, inboundCreate, inboundUpdate, inboundDeleteDraft, inboundStartReceiving, inboundCancel, inboundComplete, inboundUpsertItem, inboundRemoveItem, inboundActiveLocations, transferList, transferGet, transferCreate, transferUpdate, transferDeleteDraft, transferStart, transferCancel, transferComplete, transferUpsertItem, transferRemoveItem, transferActiveLocations, outboundList, outboundGet, outboundCreate, outboundUpdate, outboundDeleteDraft, outboundStartPicking, outboundCancel, outboundComplete, outboundUpsertItem, outboundRemoveItem, outboundActiveLocations, outboundCoreList, outboundCoreGet, outboundCoreCreateManual, outboundCoreUpdate, outboundCoreSetReady, outboundCoreHold, outboundCoreRelease, outboundCoreCancel, allocationPreview, allocationCommit, allocationRelease, allocationReallocate, allocationRecalculate, allocationGetDetail, routingPreview, routingCommit, routingRecalculate, routingManualPreview, routingManualCommit, routingGetOrderDetail, routingRouteDetail, routingProfilesList, routingLocationMappingStatus, pickingTaskCreate, pickingTaskDetail, pickingTaskForOrder, pickingTaskAssign, pickingTaskStart, pickingTaskPause, pickingTaskResume, pickingTaskCancel, pickingTaskComplete, pickingScanLocation, pickingScanProduct, pickingConfirmQuantity, pickingReportShort, pickingCompleteStop, pickingSkipStop, waveCandidates, wavePreview, waveCreate, waveDetail, wavePage, waveRelease, waveAssign, waveStart, wavePause, waveResume, waveCancel, waveScanLocation, waveScanProduct, waveScanContainer, waveConfirmPick, waveConfirmSort, waveReportShort, waveCompleteStop, waveComplete, waveEventsPage, reallocationRequestCreate, reallocationRequestsPage, reallocationRequestDetail, reallocationPreview, reallocationApprove, reallocationApprovePartial, reallocationReject, reallocationAcceptShortage, reallocationApply, reallocationEventsPage, reallocationExecutionPatchDetail, shipmentCreate, shipmentPreview, shipmentConfirm, shipmentConfirmPartial, shipmentCancel, shipmentDetail, shipmentPage, shipmentEventsPage, shipmentTransactionsPage, agingDashboard, agingRelationsPage, agingLayersPage, agingBucketsList, agingRulesList, agingRebuildStart, agingRebuildResume, agingRebuildGet, agingReconcile, agingAllocationNote, abcDashboard, abcProductsPage, abcRunsPage, abcRunPreview, abcRunCommit, abcRunDetail, abcPolicies, abcPolicySave, abcAlertsPage, abcExport, abcXyzMatrix, putawayTasksPage, putawayTaskDetail, putawayTaskCreate, putawayRecommendPreview, putawayBatchRecommendPreview, putawayRecommendationDetail, putawayCandidates, putawayTaskStart, putawayScanSource, putawayScanProduct, putawayScanBatch, putawayScanTarget, putawayExecute, putawayOverride, putawayTaskComplete, putawayPolicies, putawayPolicySave, putawayEventsPage, smartPickingDashboard, smartPickingOrdersPage, smartPickingOrderDetail, smartPickingPreview, smartPickingCommit, smartPickingPlans, smartPickingPlanDetail, smartPickingCompare, smartPickingWavesPage, smartPickingWavePreview, smartPickingWaveCommit, smartPickingOperatorLoad, smartPickingCongestion, smartPickingShortPicks, smartPickingReallocate, smartPickingPolicies, smartPickingPolicySave, smartPickingRunsPage, warehouseMapWarehouses, warehouseMapCurrent, warehouseMapVersions, warehouseMapVersionDetail, warehouseMapLocationDetail, warehouseMapSearch, warehouseMapHeatmapPreview, warehouseMapHeatmapRun, warehouseMapHeatmapDetail, warehouseMapHeatmapHistory, warehouseMapRoutePreview, warehouseMapExceptions, warehouseMapExport, cycleCountDashboard, cycleCountPlansPage, cycleCountPlanPreview, cycleCountPlanPublish, cycleCountPlanDetail, cycleCountTasksPage, cycleCountTaskDetail, cycleCountTaskAssign, cycleCountTaskStart, cycleCountScanLocation, cycleCountScanProduct, cycleCountScanBatch, cycleCountCountSubmit, cycleCountTaskComplete, cycleCountRecountCreate, cycleCountReview, cycleCountApprove, cycleCountReject, cycleCountAdjust, cycleCountMetrics, cycleCountHeatmap, cycleCountPolicies, cycleCountPolicySave, cycleCountExport, replenishmentDashboard, replenishmentSuggestionsPage, replenishmentPreview, replenishmentCommit, replenishmentTasksPage, replenishmentTaskDetail, replenishmentTaskAssign, replenishmentTaskStart, replenishmentScanSource, replenishmentScanProduct, replenishmentScanBatch, replenishmentScanTarget, replenishmentExecute, replenishmentTaskCancel, replenishmentPolicies, replenishmentPolicySave, replenishmentProfiles, replenishmentProfileSave, replenishmentMetrics, replenishmentHeatmap, replenishmentEventsPage, replenishmentRunsPage, replenishmentWaveCheck, replenishmentComparePick, replenishmentLegacyGuard, operationsDashboard, operationsKpis, operationsTrends, operationsAlertsPage, operationsAlertDetail, operationsAlertAcknowledge, operationsAlertAssign, operationsAlertSnooze, operationsAlertResolve, operationsAlertReopen, operationsRunPreview, operationsRunCommit, operationsRunsPage, operationsPolicies, operationsPolicySave, operationsRecommendations, operationsMapAlerts, operationsMetricsRefresh, operationsExport, reportsDefinitions, reportsDefinitionDetail, reportsPreview, reportsRunCreate, reportsRunDetail, reportsRunsPage, reportsRunCancel, reportsRunResume, reportsSavedPage, reportsSavedCreate, reportsSavedUpdate, reportsSavedDelete, reportsExportCsv, reportsExportXlsx, reportsExportPdf, reportsPrint, reportsEventsPage, stocktakeList, stocktakeGet, stocktakeCreate, stocktakeUpdate, stocktakeDeleteDraft, stocktakeStart, stocktakeCancel, stocktakeEnterReview, stocktakeComplete, stocktakeUpdateCount, stocktakeAddSurplus, stocktakeItemsPage, stocktakeScopeOptions, stocktakeScopePreview, stocktakeExportDifferences, stocktakeQuickStart, stocktakeQuickScan, stocktakeQuickVoidEntry, stocktakeQuickEntriesPage, stocktakeQuickSummaryPage, stocktakeQuickSummary, stocktakeQuickEnterReview, stocktakeQuickComplete, stocktakeQuickCreateDetailedReview, stocktakeQuickExportEntries, stocktakeQuickExportSummary, layoutListWarehouses, layoutCreateWarehouse, layoutUpdateWarehouse, layoutPreviewDeleteWarehouse, layoutCommitDeleteWarehouse, layoutGetStructure, layoutCreateAisle, layoutPreviewRenameAisle, layoutCommitRenameAisle, layoutPreviewDeleteAisle, layoutCommitDeleteAisle, layoutReorderAisles, layoutPreviewGenerate, layoutCommitGenerate, layoutPreviewStatus, layoutCommitStatus, layoutPreviewDeleteLocations, layoutCommitDeleteLocations, layoutPreviewClearAssociations, layoutCommitClearAssociations, layoutListTemplates, layoutSaveTemplate, layoutDeleteTemplate, layoutExportCsv, mobileGetSettings, mobileSaveSettings, mobileGenerateToken, mobileServerStatus, mobileServerRestart, mobileListUploads, mobileGetUpload, mobileResolveUploadItem, mobileQrPayload, mobileProductSearch, mobileListJobs, mobileCreateJob, mobilePublishJob, mobileGetJob, mobileJobCanEnterReview, mobileIssueClaimToken, mobileRevokeClaimToken, mobileReleaseAssignment, mobileAssignmentQr, mobileListConflicts, mobileResolveConflict, mobileReadiness, mobileListDevices, mobileSetDeviceStatus, floorMapGetLayout, floorMapGenerate, floorMapSave, floorMapDelete, floorMapOverview, floorMapStatistics, floorMapSearch, floorMapRackDetail, floorMapLocationDetail, floorMapGetView, floorMapSetView, floorMapSaveBlocks, getAppBuildInfo, floorMapPickBackgroundFile, floorMapImportBackground, floorMapDeleteBackground, floorMapListBackgrounds, floorMapUpdateBackgroundTransform, floorMapBackgroundDataUrl, floorMapPinStatus, floorMapVerifyPin, floorMapSetPin, floorMapStartEditSession, floorMapEndEditSession, floorMapGetDraft, floorMapSaveDraft, floorMapPublishPreview, floorMapPublishDraft, floorMapDeleteDraft, floorMapListVersions, floorMapRestoreVersion, floorMapValidateLayout, floorMapInvalidateLocations, floorMapExportPng, floorMapDraftOverview, floorMapDiffVersions, floorMapDiffDraftPublished, floorMapDiffExportCsv, floorMapBatchPreview, floorMapAutoArrangePreview, floorMapGuidesList, floorMapGuidesSave, floorMapExportPdf, floorMapExportPngOptions, floorMapExportTemplateList, floorMapExportTemplateCreate, floorMapExportTemplateUpdate, floorMapExportTemplateDelete, floorMapBackupCreate, floorMapBackupRestore, floorMapLayerStocktake

wmsLocale methods (1): getSystemLocale
```

### codebase-grep — PASS: TODO/FIXME/secrets grep summary

```text
Pattern counts (excluding tests/fixtures/locale files):
  TODO: 0
  FIXME: 0
  password: 3
  Top hits:
    src/services/mobile/MobileConfigQrService.ts:57 — if (parsed.username || parsed.password) {
    src/ui/warehouseFloorMap/WarehouseFloorMapPinDialog.tsx:73 — type="password"
    src/ui/warehouseFloorMap/WarehouseFloorMapPinDialog.tsx:87 — type="password"
  secret: 0
  apiKey: 0
  token: 118
  Top hits:
    docs/MOBILE_ASSIGNMENT_CLAIM.md:5 — 把多 PDA 分区任务从「口头分配」变为可扫码领取（claim）：一台设备用一次性 claim token 绑定 `assignment`，避免两台 PDA 误领同一分区。
    docs/MOBILE_ASSIGNMENT_CLAIM.md:28 — 4. 需要时可撤销 token 或释放 assignment（`mobileRevokeClaimToken` / `mobileReleaseAssignment`）
    docs/MOBILE_ASSIGNMENT_CLAIM.md:57 — - claim token 与 API Token 不同；日志必须脱敏
    docs/MOBILE_CATALOG_SYNC.md:91 — 2. 检查 WMS 服务与 Token
    docs/MOBILE_CONFIG_QR.md:9 — **用途：** 把 PDA 连到 WMS 局域网 API（host / port / 可选 token）。
    docs/MOBILE_CONFIG_QR.md:18 — "token": "仅用户明确选择包含时出现",
    docs/MOBILE_CONFIG_QR.md:27 — | Token | 默认**不包含**；含 Token 时 UI 必须警告 |
    docs/MOBILE_CONFIG_QR.md:33 — 3. （可选）勾选「二维码包含 Token」——仅受控环境
```

### csv-escape — WARN: CSV formula-injection guard (escapeCsvField)

```text
escapeCsvField defined in src/services/audit/auditCsv.ts
Services using escapeCsvField/buildAuditCsv (5):
src/services/audit/auditCsv.ts, src/services/cycleCount/CycleCountExportService.ts, src/services/inventoryImport/inventoryImportCsv.ts, src/services/operationsDashboard/OperationsExportService.ts, src/services/warehouseReports/ReportExportService.ts

WARN — CSV writers without escapeCsvField (3):
src/services/integration/adapters/FolderCsvSalesOrderAdapter.ts, src/services/productImport/ProductImportService.ts, src/services/warehouseMapOps/WarehouseMapOpsService.ts
```
