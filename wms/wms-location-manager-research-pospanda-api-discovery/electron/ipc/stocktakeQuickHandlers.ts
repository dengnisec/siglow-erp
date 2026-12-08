/**
 * Stage 16.2 quick-count IPC handlers.
 */
import { dialog, ipcMain } from "electron";
import fs from "node:fs";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { StocktakeQuickService } from "../../src/services/stocktake/StocktakeQuickService.js";
import type { QuickSummaryFilter } from "../../src/services/stocktake/stocktakeQuickTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { sanitizeFileName } from "../printing/labelPrintIo.js";
import { isLanguageCode, translate } from "../../src/i18n/translate.js";
import { DEFAULT_LANGUAGE } from "../../src/i18n/types.js";

function quick(): StocktakeQuickService {
  return new StocktakeQuickService(getAppDatabase());
}

function asId(value: unknown, code = "ORDER_NOT_FOUND"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(code);
  }
  return value;
}

function asSummaryFilter(value: unknown): QuickSummaryFilter {
  const allowed: QuickSummaryFilter[] = [
    "all",
    "scanned",
    "unscanned",
    "match",
    "surplus",
    "shortage",
    "unexpected",
    "changed_during_count",
    "needs_review",
  ];
  if (typeof value === "string" && (allowed as string[]).includes(value)) {
    return value as QuickSummaryFilter;
  }
  return "all";
}

export function registerStocktakeQuickIpcHandlers(): void {
  const channels = [
    IpcChannels.STOCKTAKE_QUICK_START,
    IpcChannels.STOCKTAKE_QUICK_SCAN,
    IpcChannels.STOCKTAKE_QUICK_VOID_ENTRY,
    IpcChannels.STOCKTAKE_QUICK_ENTRIES_PAGE,
    IpcChannels.STOCKTAKE_QUICK_SUMMARY_PAGE,
    IpcChannels.STOCKTAKE_QUICK_SUMMARY,
    IpcChannels.STOCKTAKE_QUICK_ENTER_REVIEW,
    IpcChannels.STOCKTAKE_QUICK_COMPLETE,
    IpcChannels.STOCKTAKE_QUICK_CREATE_DETAILED_REVIEW,
    IpcChannels.STOCKTAKE_QUICK_EXPORT_ENTRIES,
    IpcChannels.STOCKTAKE_QUICK_EXPORT_SUMMARY,
  ] as const;

  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle(IpcChannels.STOCKTAKE_QUICK_START, (_e, id: unknown) => {
    try {
      return ipcSuccess(quick().start(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_QUICK_SCAN, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      const scanInput: {
        orderId: number;
        barcode: string;
        quantity?: number;
        remark?: string | null;
        createdBy?: string | null;
        deviceRef?: string | null;
        scannedAt?: string | null;
      } = {
        orderId: asId(body.orderId),
        barcode: typeof body.barcode === "string" ? body.barcode : "",
      };
      if (typeof body.quantity === "number") {
        scanInput.quantity = body.quantity;
      }
      if (typeof body.remark === "string") scanInput.remark = body.remark;
      if (typeof body.createdBy === "string") {
        scanInput.createdBy = body.createdBy;
      }
      if (typeof body.deviceRef === "string") {
        scanInput.deviceRef = body.deviceRef;
      }
      if (typeof body.scannedAt === "string") {
        scanInput.scannedAt = body.scannedAt;
      }
      return ipcSuccess(quick().scan(scanInput));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.STOCKTAKE_QUICK_VOID_ENTRY, (_e, raw: unknown) => {
    try {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new ValidationError("invalid payload");
      }
      const body = raw as Record<string, unknown>;
      return ipcSuccess(
        quick().voidEntry(asId(body.orderId), asId(body.entryId, "ENTRY_NOT_FOUND"), {
          voidedBy:
            typeof body.voidedBy === "string" ? body.voidedBy : null,
          voidReason:
            typeof body.voidReason === "string" ? body.voidReason : null,
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.STOCKTAKE_QUICK_ENTRIES_PAGE,
    (_e, raw: unknown) => {
      try {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new ValidationError("invalid payload");
        }
        const body = raw as Record<string, unknown>;
        return ipcSuccess(
          quick().listEntriesPage({
            orderId: asId(body.orderId),
            page: typeof body.page === "number" ? body.page : 1,
            pageSize: typeof body.pageSize === "number" ? body.pageSize : 100,
          }),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.STOCKTAKE_QUICK_SUMMARY_PAGE,
    (_e, raw: unknown) => {
      try {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new ValidationError("invalid payload");
        }
        const body = raw as Record<string, unknown>;
        return ipcSuccess(
          quick().listSummaryPage({
            orderId: asId(body.orderId),
            page: typeof body.page === "number" ? body.page : 1,
            pageSize: typeof body.pageSize === "number" ? body.pageSize : 100,
            filter: asSummaryFilter(body.filter),
            query: typeof body.query === "string" ? body.query : "",
          }),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.STOCKTAKE_QUICK_SUMMARY, (_e, id: unknown) => {
    try {
      return ipcSuccess(quick().getOverview(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.STOCKTAKE_QUICK_ENTER_REVIEW,
    (_e, id: unknown) => {
      try {
        return ipcSuccess(quick().enterReview(asId(id)));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.STOCKTAKE_QUICK_COMPLETE, (_e, id: unknown) => {
    try {
      return ipcSuccess(quick().complete(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.STOCKTAKE_QUICK_CREATE_DETAILED_REVIEW,
    (_e, raw: unknown) => {
      try {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new ValidationError("invalid payload");
        }
        const body = raw as Record<string, unknown>;
        const productIds = Array.isArray(body.productIds)
          ? body.productIds.filter(
              (n): n is number => typeof n === "number",
            )
          : [];
        return ipcSuccess(
          quick().createDetailedReview({
            quickOrderId: asId(body.quickOrderId),
            productIds,
            createdBy:
              typeof body.createdBy === "string" ? body.createdBy : null,
            remark: typeof body.remark === "string" ? body.remark : null,
          }),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.STOCKTAKE_QUICK_EXPORT_ENTRIES,
    async (_e, id: unknown, language: unknown) => {
      try {
        const orderId = asId(id);
        const csv = quick().buildEntriesCsv(orderId);
        const order = quick().getDetail(orderId).order;
        const lang = isLanguageCode(language) ? language : DEFAULT_LANGUAGE;
        const save = await dialog.showSaveDialog({
          title: translate(lang, "electron.dialog.exportQuickEntries"),
          defaultPath: sanitizeFileName(`${order.order_no}-quick-entries.csv`),
          filters: [
            { name: translate(lang, "electron.filters.csv"), extensions: ["csv"] },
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
    IpcChannels.STOCKTAKE_QUICK_EXPORT_SUMMARY,
    async (_e, id: unknown, language: unknown) => {
      try {
        const orderId = asId(id);
        const csv = quick().buildSummaryCsv(orderId);
        const order = quick().getDetail(orderId).order;
        const lang = isLanguageCode(language) ? language : DEFAULT_LANGUAGE;
        const save = await dialog.showSaveDialog({
          title: translate(lang, "electron.dialog.exportQuickSummary"),
          defaultPath: sanitizeFileName(`${order.order_no}-quick-summary.csv`),
          filters: [
            { name: translate(lang, "electron.filters.csv"), extensions: ["csv"] },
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
}
