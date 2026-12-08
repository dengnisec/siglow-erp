import { BrowserWindow, dialog, ipcMain } from "electron";
import fs from "node:fs";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { WarehouseMapService } from "../../src/services/WarehouseMapService.js";
import { ProductSearchService } from "../../src/services/ProductSearchService.js";
import {
  buildAuditCsv,
  parseAuditResultForExport,
  WarehouseAuditService,
} from "../../src/services/audit/index.js";
import type { AuditExportCsvResult } from "../../src/services/audit/auditTypes.js";
import { LabelPrintService } from "../../src/services/printing/LabelPrintService.js";
import type {
  LabelExportResult,
  LabelPrintResult,
} from "../../src/services/printing/labelTypes.js";
import { MAX_SEARCH_QUERY_LENGTH } from "../../src/services/searchConstants.js";
import {
  normalizeAisle,
  validatePositiveInt,
  ValidationError,
} from "../../src/db/validation.js";
import {
  buildImportErrorCsv,
  deleteImportSession,
  getImportSession,
  ProductImportService,
  putImportSession,
  type ProductFieldMapping,
  type ProductImportCommitResult,
  type ProductImportMode,
} from "../../src/services/productImport/index.js";
import { translate } from "../../src/i18n/translate.js";
import { isLanguageCode } from "../../src/i18n/translate.js";
import { DEFAULT_LANGUAGE } from "../../src/i18n/types.js";
import type { LanguageCode } from "../../src/i18n/types.js";
import { getAppDatabase } from "../db/lifecycle.js";
import {
  exportHtmlToPdfFile,
  printHtmlDocument,
  sanitizeFileName,
} from "../printing/labelPrintIo.js";
import { setupApplicationMenu } from "../appMenu.js";
import { parseAppLanguage, setMainAppLanguage } from "../appLanguage.js";
import { filterCsv, filterExcel, filterExcelCsv, nativeT } from "../nativeUiText.js";
import { registerLayoutIpcHandlers } from "./layoutHandlers.js";
import { registerInventoryImportIpcHandlers } from "./inventoryImportHandlers.js";
import { registerInventoryAuditIpcHandlers } from "./inventoryAuditHandlers.js";
import { registerInventoryCorrectionIpcHandlers } from "./inventoryCorrectionHandlers.js";
import { registerIntegrationIpcHandlers } from "./integrationHandlers.js";
import { registerErpSyncIpcHandlers } from "./erpSyncHandlers.js";
import { registerAuditAnomalyIpcHandlers } from "./auditAnomalyHandlers.js";
import { registerInboundIpcHandlers } from "./inboundHandlers.js";
import { registerInboundImportIpcHandlers } from "./inboundImportHandlers.js";
import { registerTransferIpcHandlers } from "./transferHandlers.js";
import { registerOutboundIpcHandlers } from "./outboundHandlers.js";
import { registerOutboundOrderCoreIpcHandlers } from "./outboundOrderCoreHandlers.js";
import { registerAllocationIpcHandlers } from "./allocationHandlers.js";
import { registerRoutingIpcHandlers } from "./routingHandlers.js";
import { registerPickingIpcHandlers } from "./pickingHandlers.js";
import { registerWaveIpcHandlers } from "./waveHandlers.js";
import { registerReallocationIpcHandlers } from "./reallocationHandlers.js";
import { registerShipmentIpcHandlers } from "./shipmentHandlers.js";
import { registerAgingIpcHandlers } from "./agingHandlers.js";
import { registerAbcIpcHandlers } from "./abcHandlers.js";
import { registerPutawayIpcHandlers } from "./putawayHandlers.js";
import { registerSmartPickingIpcHandlers } from "./smartPickingHandlers.js";
import { registerWarehouseMapOpsIpcHandlers } from "./warehouseMapOpsHandlers.js";
import { registerCycleCountIpcHandlers } from "./cycleCountHandlers.js";
import { registerReplenishmentIpcHandlers } from "./replenishmentHandlers.js";
import { registerOperationsDashboardIpcHandlers } from "./operationsDashboardHandlers.js";
import { registerWarehouseReportsIpcHandlers } from "./warehouseReportsHandlers.js";
import { registerStocktakeIpcHandlers } from "./stocktakeHandlers.js";
import { registerStocktakeQuickIpcHandlers } from "./stocktakeQuickHandlers.js";
import { registerProductCatalogIpcHandlers } from "./productCatalogHandlers.js";
import { registerProductLocationLabelIpcHandlers } from "./productLocationLabelHandlers.js";
import { registerMobileIpcHandlers } from "./mobileHandlers.js";
import { registerWarehouseFloorMapIpcHandlers } from "./warehouseFloorMapHandlers.js";
import { registerWarehouseFloorMapV2IpcHandlers } from "./warehouseFloorMapV2Handlers.js";
import { registerWarehouseFloorMapV3IpcHandlers } from "./warehouseFloorMapV3Handlers.js";
import { registerAuthIpcHandlers } from "./authHandlers.js";

function mapService(): WarehouseMapService {
  return new WarehouseMapService(getAppDatabase());
}

function importService(): ProductImportService {
  return new ProductImportService(getAppDatabase());
}

function asMode(value: unknown): ProductImportMode {
  if (
    value === "insert_only" ||
    value === "upsert" ||
    value === "strict"
  ) {
    return value;
  }
  throw new ValidationError("import mode is invalid");
}

function asMapping(value: unknown): ProductFieldMapping {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("mapping must be an object");
  }
  const obj = value as Record<string, unknown>;
  return {
    reference: typeof obj.reference === "string" ? obj.reference : null,
    barcode: typeof obj.barcode === "string" ? obj.barcode : null,
    name: typeof obj.name === "string" ? obj.name : null,
  };
}

function asImportId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError("NO_SESSION");
  }
  return value;
}

function asLanguage(value: unknown): LanguageCode {
  return isLanguageCode(value) ? value : DEFAULT_LANGUAGE;
}

function searchService(): ProductSearchService {
  return new ProductSearchService(getAppDatabase());
}

function auditService(): WarehouseAuditService {
  return new WarehouseAuditService(getAppDatabase());
}

function labelService(): LabelPrintService {
  return new LabelPrintService(getAppDatabase());
}

export function registerIpcHandlers(): void {
  ipcMain.handle(IpcChannels.APP_LANGUAGE_SET, (_event, language: unknown) => {
    try {
      const parsed = parseAppLanguage(language);
      if (!parsed) {
        throw new ValidationError("language must be zh-CN or it-IT");
      }
      setMainAppLanguage(parsed);
      setupApplicationMenu();
      return ipcSuccess({ language: parsed });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  registerLayoutIpcHandlers();
  registerInventoryImportIpcHandlers();
  registerInventoryAuditIpcHandlers();
  registerInventoryCorrectionIpcHandlers();
  registerIntegrationIpcHandlers();
  registerErpSyncIpcHandlers();
  registerAuditAnomalyIpcHandlers();
  registerInboundIpcHandlers();
  registerInboundImportIpcHandlers();
  registerTransferIpcHandlers();
  registerOutboundIpcHandlers();
  registerOutboundOrderCoreIpcHandlers();
  registerAllocationIpcHandlers();
  registerRoutingIpcHandlers();
  registerPickingIpcHandlers();
  registerWaveIpcHandlers();
  registerReallocationIpcHandlers();
  registerShipmentIpcHandlers();
  registerAgingIpcHandlers();
  registerAbcIpcHandlers();
  registerPutawayIpcHandlers();
  registerSmartPickingIpcHandlers();
  registerWarehouseMapOpsIpcHandlers();
  registerCycleCountIpcHandlers();
  registerReplenishmentIpcHandlers();
  registerOperationsDashboardIpcHandlers();
  registerWarehouseReportsIpcHandlers();
  registerStocktakeIpcHandlers();
  registerStocktakeQuickIpcHandlers();
  registerProductCatalogIpcHandlers();
  registerProductLocationLabelIpcHandlers();
  registerMobileIpcHandlers();
  registerWarehouseFloorMapIpcHandlers();
  registerWarehouseFloorMapV2IpcHandlers();
  registerWarehouseFloorMapV3IpcHandlers();
  registerAuthIpcHandlers();

  ipcMain.removeHandler(IpcChannels.WAREHOUSE_LIST);
  ipcMain.removeHandler(IpcChannels.MAP_AISLES);
  ipcMain.removeHandler(IpcChannels.MAP_ZONES);
  ipcMain.removeHandler(IpcChannels.MAP_ZONE_VIEW);
  ipcMain.removeHandler(IpcChannels.MAP_LOCATION_DETAIL);
  ipcMain.removeHandler(IpcChannels.PRODUCT_SEARCH);
  ipcMain.removeHandler(IpcChannels.PRODUCT_FIND_BY_BARCODE);
  ipcMain.removeHandler(IpcChannels.AUDIT_RUN);
  ipcMain.removeHandler(IpcChannels.AUDIT_EXPORT_CSV);
  ipcMain.removeHandler(IpcChannels.LABELS_ESTIMATE);
  ipcMain.removeHandler(IpcChannels.LABELS_PREVIEW);
  ipcMain.removeHandler(IpcChannels.LABELS_EXPORT_PDF);
  ipcMain.removeHandler(IpcChannels.LABELS_PRINT);
  ipcMain.removeHandler(IpcChannels.LABELS_PRINTERS);
  ipcMain.removeHandler(IpcChannels.PRODUCTS_IMPORT_PICK);
  ipcMain.removeHandler(IpcChannels.PRODUCTS_IMPORT_PARSE);
  ipcMain.removeHandler(IpcChannels.PRODUCTS_IMPORT_PREVIEW);
  ipcMain.removeHandler(IpcChannels.PRODUCTS_IMPORT_COMMIT);
  ipcMain.removeHandler(IpcChannels.PRODUCTS_IMPORT_EXPORT_ERRORS);

  ipcMain.handle(IpcChannels.WAREHOUSE_LIST, () => {
    try {
      return ipcSuccess(mapService().listWarehouses());
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.MAP_AISLES, (_event, warehouseId: unknown) => {
    try {
      const id = validatePositiveInt("warehouseId", Number(warehouseId));
      return ipcSuccess(mapService().listAisles(id));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.MAP_ZONES,
    (_event, warehouseId: unknown, aisle: unknown) => {
      try {
        const id = validatePositiveInt("warehouseId", Number(warehouseId));
        if (typeof aisle !== "string") {
          throw new ValidationError("aisle must be a string");
        }
        const normalized = normalizeAisle(aisle);
        return ipcSuccess(mapService().listZones(id, normalized));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.MAP_ZONE_VIEW,
    (
      _event,
      warehouseId: unknown,
      aisle: unknown,
      zone: unknown,
    ) => {
      try {
        const id = validatePositiveInt("warehouseId", Number(warehouseId));
        if (typeof aisle !== "string") {
          throw new ValidationError("aisle must be a string");
        }
        const normalized = normalizeAisle(aisle);
        const zoneNumber = validatePositiveInt("zone", Number(zone));
        return ipcSuccess(mapService().getZoneView(id, normalized, zoneNumber));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.MAP_LOCATION_DETAIL,
    (_event, locationId: unknown) => {
      try {
        const id = validatePositiveInt("locationId", Number(locationId));
        return ipcSuccess(mapService().getLocationDetail(id));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.PRODUCT_SEARCH, (_event, query: unknown) => {
    try {
      if (typeof query !== "string") {
        throw new ValidationError("search query must be a string");
      }
      if (query.trim() === "") {
        throw new ValidationError("search query must not be empty");
      }
      if (query.trim().length > MAX_SEARCH_QUERY_LENGTH) {
        throw new ValidationError(
          `search query must be at most ${MAX_SEARCH_QUERY_LENGTH} characters`,
        );
      }
      return ipcSuccess(searchService().search(query));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.PRODUCT_FIND_BY_BARCODE,
    (_event, barcode: unknown) => {
      try {
        if (typeof barcode !== "string") {
          throw new ValidationError("barcode must be a string");
        }
        if (barcode.trim() === "") {
          throw new ValidationError("barcode must not be empty");
        }
        if (barcode.trim().length > MAX_SEARCH_QUERY_LENGTH) {
          throw new ValidationError(
            `barcode must be at most ${MAX_SEARCH_QUERY_LENGTH} characters`,
          );
        }
        return ipcSuccess(searchService().findByBarcodeExact(barcode));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.AUDIT_RUN, (_event, input: unknown) => {
    try {
      return ipcSuccess(auditService().run(input ?? {}));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.AUDIT_EXPORT_CSV,
    async (_event, rawResult: unknown, language: unknown) => {
      try {
        const result = parseAuditResultForExport(rawResult);
        const lang = isLanguageCode(language) ? language : DEFAULT_LANGUAGE;
        const csv = buildAuditCsv(result, lang);
        const save = await dialog.showSaveDialog({
          title: translate(lang, "print.dialog.exportAuditTitle"),
          defaultPath: `warehouse-audit-${result.runId}.csv`,
          filters: [{ name: translate(lang, "electron.filters.csv"), extensions: ["csv"] }],
        });
        if (save.canceled || !save.filePath) {
          const cancelled: AuditExportCsvResult = { cancelled: true };
          return ipcSuccess(cancelled);
        }
        fs.writeFileSync(save.filePath, csv, "utf8");
        const exported: AuditExportCsvResult = {
          cancelled: false,
          bytesWritten: Buffer.byteLength(csv, "utf8"),
        };
        return ipcSuccess(exported);
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.LABELS_ESTIMATE, (_event, request: unknown) => {
    try {
      return ipcSuccess(labelService().estimate(request));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.LABELS_PREVIEW,
    async (_event, request: unknown, index: unknown) => {
      try {
        const idx =
          typeof index === "number" && Number.isInteger(index) && index >= 0
            ? index
            : 0;
        return ipcSuccess(await labelService().preview(request, idx));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LABELS_EXPORT_PDF,
    async (_event, request: unknown) => {
      try {
        const built = await labelService().buildPrintHtml(request);
        const stamp = new Date().toISOString().slice(0, 10);
        const kind =
          typeof request === "object" &&
          request &&
          "labelKind" in request &&
          (request as { labelKind?: string }).labelKind === "product_location"
            ? "product-location"
            : "location";
        const lang =
          typeof request === "object" &&
          request &&
          "language" in request &&
          isLanguageCode((request as { language?: unknown }).language)
            ? (request as { language: "zh-CN" | "it-IT" }).language
            : DEFAULT_LANGUAGE;
        const result = await exportHtmlToPdfFile({
          html: built.html,
          pageWidthMm: built.pageWidthMm,
          pageHeightMm: built.pageHeightMm,
          defaultFileName: sanitizeFileName(
            `wms-labels-${kind}-${stamp}.pdf`,
          ),
          dialogTitle: translate(lang, "print.dialog.exportPdfTitle"),
        });
        const payload: LabelExportResult = result.cancelled
          ? { cancelled: true }
          : { cancelled: false, bytesWritten: result.bytesWritten };
        return ipcSuccess(payload);
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LABELS_PRINT,
    async (_event, request: unknown) => {
      try {
        const built = await labelService().buildPrintHtml(request);
        const printed = await printHtmlDocument({
          html: built.html,
          pageWidthMm: built.pageWidthMm,
          pageHeightMm: built.pageHeightMm,
        });
        const payload: LabelPrintResult = { cancelled: printed.cancelled };
        return ipcSuccess(payload);
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.LABELS_PRINTERS, async () => {
    try {
      const win =
        BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      if (!win) {
        return ipcSuccess([]);
      }
      const printers = await win.webContents.getPrintersAsync();
      return ipcSuccess(
        printers.map((p) => ({
          name: p.name,
          displayName: p.displayName || p.name,
          isDefault: Boolean(p.isDefault),
        })),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PRODUCTS_IMPORT_PICK, async () => {
    try {
      const picked = await dialog.showOpenDialog({
        title: nativeT("electron.dialog.importProducts"),
        properties: ["openFile"],
        filters: [filterExcelCsv(), filterExcel(), filterCsv()],
      });
      if (picked.canceled || !picked.filePaths[0]) {
        return ipcSuccess({ cancelled: true as const });
      }
      const filePath = picked.filePaths[0];
      return ipcSuccess({
        cancelled: false as const,
        filePath,
        fileName: filePath.split(/[/\\]/).pop() ?? filePath,
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.PRODUCTS_IMPORT_PARSE,
    async (_event, filePath: unknown) => {
      try {
        if (typeof filePath !== "string" || filePath.trim() === "") {
          throw new ValidationError("FILE_READ_FAILED");
        }
        const { parsed, result } =
          await importService().parseFilePath(filePath);
        putImportSession(result.importId, parsed);
        return ipcSuccess(result);
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.PRODUCTS_IMPORT_PREVIEW,
    (_event, payload: unknown) => {
      try {
        if (
          payload === null ||
          typeof payload !== "object" ||
          Array.isArray(payload)
        ) {
          throw new ValidationError("import preview payload invalid");
        }
        const body = payload as Record<string, unknown>;
        const importId = asImportId(body.importId);
        const parsed = getImportSession(importId);
        if (!parsed) throw new ValidationError("NO_SESSION");
        const preview = importService().preview(
          parsed,
          asMapping(body.mapping),
          asMode(body.mode),
          importId,
        );
        return ipcSuccess(preview);
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.PRODUCTS_IMPORT_COMMIT,
    (_event, payload: unknown) => {
      try {
        if (
          payload === null ||
          typeof payload !== "object" ||
          Array.isArray(payload)
        ) {
          throw new ValidationError("import commit payload invalid");
        }
        const body = payload as Record<string, unknown>;
        const importId = asImportId(body.importId);
        const parsed = getImportSession(importId);
        if (!parsed) throw new ValidationError("NO_SESSION");
        const result = importService().commit(
          parsed,
          asMapping(body.mapping),
          asMode(body.mode),
          importId,
        );
        deleteImportSession(importId);
        return ipcSuccess(result);
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.PRODUCTS_IMPORT_EXPORT_ERRORS,
    async (_event, payload: unknown) => {
      try {
        if (
          payload === null ||
          typeof payload !== "object" ||
          Array.isArray(payload)
        ) {
          throw new ValidationError("export errors payload invalid");
        }
        const body = payload as Record<string, unknown>;
        const language = asLanguage(body.language);
        const errorRows = Array.isArray(body.errorRows)
          ? (body.errorRows as ProductImportCommitResult["errorRows"])
          : [];
        const csv = buildImportErrorCsv(
          errorRows,
          {
            rowNumber: translate(language, "import.csv.rowNumber"),
            reference: translate(language, "import.csv.reference"),
            errors: translate(language, "import.csv.errors"),
          },
          (code, detail) => {
            const base = translate(language, `import.errors.${code}`);
            return detail ? `${base} (${detail})` : base;
          },
        );
        const save = await dialog.showSaveDialog({
          title: translate(language, "import.exportErrorsTitle"),
          defaultPath: "product-import-errors.csv",
          filters: [{ name: translate(language, "electron.filters.csv"), extensions: ["csv"] }],
        });
        if (save.canceled || !save.filePath) {
          return ipcSuccess({ cancelled: true as const });
        }
        fs.writeFileSync(save.filePath, csv, "utf8");
        return ipcSuccess({
          cancelled: false as const,
          bytesWritten: Buffer.byteLength(csv, "utf8"),
        });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );
}
