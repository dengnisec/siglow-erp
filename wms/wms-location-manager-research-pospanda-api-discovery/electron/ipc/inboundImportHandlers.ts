import { dialog, ipcMain } from "electron";
import fs from "node:fs";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  InboundImportService,
  buildInboundImportTemplateCsv,
  deleteInboundImportSession,
} from "../../src/services/inboundImport/index.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { filterCsv, nativeT } from "../nativeUiText.js";

function service(): InboundImportService {
  return new InboundImportService(getAppDatabase());
}

function asId(value: unknown, code = "ORDER_NOT_FOUND"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(code);
  }
  return value;
}

function asImportId(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError("NO_SESSION");
  }
  return value;
}

export function registerInboundImportIpcHandlers(): void {
  const channels = [
    IpcChannels.INBOUND_IMPORT_PICK,
    IpcChannels.INBOUND_IMPORT_PARSE,
    IpcChannels.INBOUND_IMPORT_PREVIEW,
    IpcChannels.INBOUND_IMPORT_COMMIT,
    IpcChannels.INBOUND_IMPORT_CANCEL,
    IpcChannels.INBOUND_IMPORT_TEMPLATE,
  ] as const;
  for (const ch of channels) ipcMain.removeHandler(ch);

  ipcMain.handle(IpcChannels.INBOUND_IMPORT_PICK, async () => {
    try {
      const result = await dialog.showOpenDialog({
        title: nativeT("electron.dialog.selectInboundImportCsv"),
        filters: [filterCsv()],
        properties: ["openFile"],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return ipcSuccess({ cancelled: true as const });
      }
      return ipcSuccess({
        cancelled: false as const,
        filePath: result.filePaths[0]!,
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_IMPORT_PARSE, (_e, filePath: unknown) => {
    try {
      if (typeof filePath !== "string" || !filePath.trim()) {
        throw new ValidationError("FILE_REQUIRED");
      }
      return ipcSuccess(service().parseFile(filePath));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_IMPORT_PREVIEW, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      return ipcSuccess(
        service().preview({
          importId: asImportId(body.importId),
          orderId: asId(body.orderId),
          warehouseId: asId(body.warehouseId, "UNKNOWN_WAREHOUSE"),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_IMPORT_COMMIT, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      return ipcSuccess(
        service().commit({
          importId: asImportId(body.importId),
          orderId: asId(body.orderId),
          warehouseId: asId(body.warehouseId, "UNKNOWN_WAREHOUSE"),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_IMPORT_CANCEL, (_e, importId: unknown) => {
    try {
      deleteInboundImportSession(asImportId(importId));
      return ipcSuccess({ cancelled: true as const });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INBOUND_IMPORT_TEMPLATE, async () => {
    try {
      const result = await dialog.showSaveDialog({
        title: nativeT("electron.dialog.saveInboundImportTemplate"),
        defaultPath: "inbound-import-template.csv",
        filters: [filterCsv()],
      });
      if (result.canceled || !result.filePath) {
        return ipcSuccess({ cancelled: true as const });
      }
      fs.writeFileSync(result.filePath, buildInboundImportTemplateCsv(), "utf8");
      return ipcSuccess({ cancelled: false as const, filePath: result.filePath });
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
