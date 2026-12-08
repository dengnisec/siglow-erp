/**
 * Stage 12 inventory import IPC handlers.
 */
import { dialog, ipcMain } from "electron";
import fs from "node:fs";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  assertInventoryMapping,
  assertInventoryMode,
  buildInventoryErrorCsv,
  buildInventoryImportTemplateCsv,
  deleteInventoryImportSession,
  getInventoryImportSession,
  InventoryImportService,
  INVENTORY_IMPORT_PAGE_SIZE,
} from "../../src/services/inventoryImport/index.js";
import { translate } from "../../src/i18n/translate.js";
import { isLanguageCode } from "../../src/i18n/translate.js";
import { DEFAULT_LANGUAGE } from "../../src/i18n/types.js";
import type { LanguageCode } from "../../src/i18n/types.js";
import type { InventoryImportRowFilter } from "../../src/services/inventoryImport/inventoryImportTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { emitInventoryChanged } from "./inventoryChangedBroadcast.js";
import {
  filterCsv,
  filterExcel,
  filterExcelCsv,
  nativeT,
} from "../nativeUiText.js";

function inventoryImportService(): InventoryImportService {
  return new InventoryImportService(getAppDatabase());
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

function asPage(value: unknown): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1) {
    return value;
  }
  return 1;
}

function asPageSize(value: unknown): number {
  if (typeof value === "number" && Number.isInteger(value) && value >= 1) {
    return Math.min(value, 500);
  }
  return INVENTORY_IMPORT_PAGE_SIZE;
}

function asStatusFilter(value: unknown): InventoryImportRowFilter {
  if (
    value === "all" ||
    value === "error" ||
    value === "warning" ||
    value === "create" ||
    value === "increment" ||
    value === "replace" ||
    value === "unchanged"
  ) {
    return value;
  }
  return "all";
}

export function registerInventoryImportIpcHandlers(): void {
  const channels = [
    IpcChannels.INVENTORY_IMPORT_PICK,
    IpcChannels.INVENTORY_IMPORT_PARSE,
    IpcChannels.INVENTORY_IMPORT_PREVIEW,
    IpcChannels.INVENTORY_IMPORT_COMMIT,
    IpcChannels.INVENTORY_IMPORT_EXPORT_ERRORS,
    IpcChannels.INVENTORY_IMPORT_DOWNLOAD_TEMPLATE,
    IpcChannels.INVENTORY_IMPORT_CANCEL,
  ] as const;

  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle(IpcChannels.INVENTORY_IMPORT_PICK, async () => {
    try {
      const picked = await dialog.showOpenDialog({
        title: nativeT("electron.dialog.importInventory"),
        properties: ["openFile"],
        filters: [
          filterExcelCsv(),
          filterExcel(),
          filterCsv(),
        ],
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
    IpcChannels.INVENTORY_IMPORT_PARSE,
    async (_event, filePath: unknown) => {
      try {
        if (typeof filePath !== "string" || filePath.trim() === "") {
          throw new ValidationError("FILE_READ_FAILED");
        }
        const result = await inventoryImportService().parseFilePath(filePath);
        return ipcSuccess(result);
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.INVENTORY_IMPORT_PREVIEW,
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
        const warehouseCode =
          typeof body.warehouseCode === "string" ? body.warehouseCode : "";
        const preview = inventoryImportService().preview(
          importId,
          assertInventoryMapping(body.mapping),
          assertInventoryMode(body.mode),
          warehouseCode,
          asPage(body.page),
          asPageSize(body.pageSize),
          asStatusFilter(body.statusFilter),
        );
        return ipcSuccess(preview);
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.INVENTORY_IMPORT_COMMIT,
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
        const result = inventoryImportService().commit(importId);
        emitInventoryChanged();
        return ipcSuccess(result);
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.INVENTORY_IMPORT_EXPORT_ERRORS,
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
        const importId = asImportId(body.importId);
        const session = getInventoryImportSession(importId);
        if (!session?.preview) {
          throw new ValidationError("NO_SESSION");
        }
        const errorRows = session.preview.rows.filter(
          (r) => r.status === "error",
        );
        const csv = buildInventoryErrorCsv(
          errorRows,
          {
            row: translate(language, "inventoryImport.csv.row"),
            reference: translate(language, "inventoryImport.csv.reference"),
            warehouse: translate(language, "inventoryImport.csv.warehouse"),
            locationCode: translate(
              language,
              "inventoryImport.csv.locationCode",
            ),
            batchNo: translate(language, "inventoryImport.csv.batchNo"),
            quantity: translate(language, "inventoryImport.csv.quantity"),
            errorCode: translate(language, "inventoryImport.csv.errorCode"),
            errorMessage: translate(
              language,
              "inventoryImport.csv.errorMessage",
            ),
          },
          (code, detail) => {
            if (code === "LOCATION_NOT_ACTIVE" && detail) {
              const [status, loc] = detail.split("|");
              return translate(
                language,
                "inventoryImport.errors.LOCATION_NOT_ACTIVE",
                {
                  locationCode: loc ?? detail,
                  status: status ?? detail,
                },
              );
            }
            if (code === "DUPLICATE_FILE_ROW" && detail) {
              return translate(
                language,
                "inventoryImport.errors.DUPLICATE_FILE_ROW",
                { row: detail },
              );
            }
            const base = translate(
              language,
              `inventoryImport.errors.${code}`,
            );
            return detail ? `${base} (${detail})` : base;
          },
        );
        const save = await dialog.showSaveDialog({
          title: translate(language, "inventoryImport.exportErrorsTitle"),
          defaultPath: "inventory-import-errors.csv",
          filters: [
            {
              name: translate(language, "electron.filters.csv"),
              extensions: ["csv"],
            },
          ],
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

  ipcMain.handle(
    IpcChannels.INVENTORY_IMPORT_DOWNLOAD_TEMPLATE,
    async (_event, languageRaw: unknown) => {
      try {
        const language = asLanguage(languageRaw);
        const headers = [
          translate(language, "inventoryImport.template.reference"),
          translate(language, "inventoryImport.template.aisle"),
          translate(language, "inventoryImport.template.zone"),
          translate(language, "inventoryImport.template.level"),
          translate(language, "inventoryImport.template.position"),
          translate(language, "inventoryImport.template.quantity"),
        ];
        const csv = buildInventoryImportTemplateCsv(headers);
        const save = await dialog.showSaveDialog({
          title: translate(language, "inventoryImport.downloadTemplateTitle"),
          defaultPath: "inventory-import-template.csv",
          filters: [
            {
              name: translate(language, "electron.filters.csv"),
              extensions: ["csv"],
            },
          ],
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

  ipcMain.handle(
    IpcChannels.INVENTORY_IMPORT_CANCEL,
    (_event, importIdRaw: unknown) => {
      try {
        const importId = asImportId(importIdRaw);
        inventoryImportService().cancel(importId);
        deleteInventoryImportSession(importId);
        return ipcSuccess({ cancelled: true as const });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );
}
