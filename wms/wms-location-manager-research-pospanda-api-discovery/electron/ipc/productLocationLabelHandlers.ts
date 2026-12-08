import { ipcMain } from "electron";
import { getAppDatabase } from "../db/lifecycle.js";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { DEFAULT_LANGUAGE } from "../../src/i18n/types.js";
import { isLanguageCode, translate } from "../../src/i18n/translate.js";
import {
  DEFAULT_LABEL_LAYOUT_OPTIONS,
  DEFAULT_SHEET_LAYOUT,
  LABEL_TEMPLATE_IDS,
  LabelPrintService,
  parseLabelJobRequest,
  type LabelJobConfig,
} from "../../src/services/printing/index.js";
import { ProductLocationLabelService } from "../../src/services/printing/ProductLocationLabelService.js";
import {
  exportHtmlToPdfFile,
  printHtmlDocument,
  sanitizeFileName,
} from "../printing/labelPrintIo.js";

function pl(): ProductLocationLabelService {
  return new ProductLocationLabelService(getAppDatabase());
}

function labels(): LabelPrintService {
  return new LabelPrintService(getAppDatabase());
}

function buildConfigFromBody(body: Record<string, unknown>): LabelJobConfig {
  const widthMm = typeof body.widthMm === "number" ? body.widthMm : 100;
  const heightMm = typeof body.heightMm === "number" ? body.heightMm : 50;
  const pageMode =
    body.pageMode === "a4_sheet" ? "a4_sheet" : "single_label";
  const language = isLanguageCode(body.language)
    ? body.language
    : DEFAULT_LANGUAGE;

  return parseLabelJobRequest({
    labelKind: "product_location",
    templateId: LABEL_TEMPLATE_IDS.PRODUCT_LOCATION_STANDARD_V1,
    pageMode,
    widthMm,
    heightMm,
    orientation: body.orientation === "landscape" ? "landscape" : "portrait",
    marginMm: typeof body.marginMm === "number" ? body.marginMm : 2,
    a4: body.a4 ?? DEFAULT_SHEET_LAYOUT,
    selection: { productIds: [1] },
    layout: {
      ...DEFAULT_LABEL_LAYOUT_OPTIONS,
      ...(typeof body.layout === "object" && body.layout
        ? (body.layout as object)
        : {}),
    },
    language,
  });
}

function expandFromBody(body: Record<string, unknown>) {
  const input: {
    selection: unknown;
    queueOrder?: string[];
    quantities?: Record<string, number>;
    defaultQuantity?: number;
    sortField?: string;
    sortDirection?: string;
  } = {
    selection: body.selection,
  };
  if (Array.isArray(body.queueOrder)) {
    input.queueOrder = body.queueOrder.filter(
      (k): k is string => typeof k === "string",
    );
  }
  if (
    body.quantities &&
    typeof body.quantities === "object" &&
    !Array.isArray(body.quantities)
  ) {
    input.quantities = body.quantities as Record<string, number>;
  }
  if (typeof body.defaultQuantity === "number") {
    input.defaultQuantity = body.defaultQuantity;
  }
  if (typeof body.sortField === "string") {
    input.sortField = body.sortField;
  }
  if (typeof body.sortDirection === "string") {
    input.sortDirection = body.sortDirection;
  }
  return pl().expandQueue(input);
}

function jobRemark(body: Record<string, unknown>, expanded: {
  sortField: string;
  sortDirection: string;
}): string {
  return JSON.stringify({
    sortField: expanded.sortField,
    sortDirection: expanded.sortDirection,
    templateId: body.templateId ?? null,
  });
}

export function registerProductLocationLabelIpcHandlers(): void {
  ipcMain.handle(IpcChannels.PRODUCT_LOCATION_LABELS_FILTER_OPTIONS, () => {
    try {
      return ipcSuccess(pl().filterOptions());
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PRODUCT_LOCATION_LABELS_TEMPLATES, () => {
    try {
      return ipcSuccess(pl().listTemplates());
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.PRODUCT_LOCATION_LABELS_ITEMS_PAGE,
    (_e, raw: unknown) => {
      try {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new ValidationError("invalid payload");
        }
        const body = raw as Record<string, unknown>;
        return ipcSuccess(
          pl().listItemsPage({
            filter: body.filter,
            page: typeof body.page === "number" ? body.page : 1,
            pageSize: typeof body.pageSize === "number" ? body.pageSize : 100,
            sort: typeof body.sort === "string" ? body.sort : "location",
          }),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.PRODUCT_LOCATION_LABELS_RESOLVE_SELECTION,
    (_e, raw: unknown) => {
      try {
        return ipcSuccess(pl().resolveSelection(raw));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.PRODUCT_LOCATION_LABELS_PREVIEW,
    async (_e, raw: unknown, index: unknown) => {
      try {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new ValidationError("invalid payload");
        }
        const body = raw as Record<string, unknown>;
        const expanded = expandFromBody(body);
        const config = buildConfigFromBody(body);
        const idx =
          typeof index === "number" && Number.isInteger(index) && index >= 0
            ? index
            : 0;
        const preview = await labels().previewFromLabels(
          expanded.labels,
          config,
          idx,
        );
        return ipcSuccess({
          ...preview,
          selectionCount: expanded.selectionCount,
          totalLabels: expanded.totalLabels,
          sortField: expanded.sortField,
          sortDirection: expanded.sortDirection,
          changes: expanded.changes,
          /** First 20 expanded labels — same order as PDF/print. */
          orderedPreviewLabels: expanded.labels.slice(0, 20),
        });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.PRODUCT_LOCATION_LABELS_EXPORT_PDF,
    async (_e, raw: unknown) => {
      try {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new ValidationError("invalid payload");
        }
        const body = raw as Record<string, unknown>;
        const expanded = expandFromBody(body);
        const config = buildConfigFromBody(body);
        const built = await labels().buildPrintHtmlFromLabels(
          expanded.labels,
          config,
        );
        const stamp = new Date()
          .toISOString()
          .replace(/[-:]/g, "")
          .replace("T", "-")
          .slice(0, 13);
        const lang = config.language ?? DEFAULT_LANGUAGE;
        const result = await exportHtmlToPdfFile({
          html: built.html,
          pageWidthMm: built.pageWidthMm,
          pageHeightMm: built.pageHeightMm,
          defaultFileName: sanitizeFileName(
            `product-location-labels-${stamp}.pdf`,
          ),
          dialogTitle: translate(lang, "print.dialog.exportPdfTitle"),
        });
        if (result.cancelled) {
          return ipcSuccess({ cancelled: true as const });
        }
        pl().recordJob({
          templateId: String(
            body.templateId ??
              `pl_${config.size.widthMm}x${config.size.heightMm}`,
          ),
          outputMode: config.pageMode,
          selectionCount: expanded.selectionCount,
          labelCount: expanded.totalLabels,
          result: "exported",
          createdBy:
            typeof body.createdBy === "string" ? body.createdBy : null,
          remark: jobRemark(body, expanded),
        });
        return ipcSuccess({
          cancelled: false as const,
          bytesWritten: result.bytesWritten,
          labelCount: expanded.totalLabels,
          pageCount: built.estimate.pageCount,
          sortField: expanded.sortField,
          sortDirection: expanded.sortDirection,
        });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.PRODUCT_LOCATION_LABELS_PRINT,
    async (_e, raw: unknown) => {
      try {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new ValidationError("invalid payload");
        }
        const body = raw as Record<string, unknown>;
        const expanded = expandFromBody(body);
        const config = buildConfigFromBody(body);
        const built = await labels().buildPrintHtmlFromLabels(
          expanded.labels,
          config,
        );
        const printed = await printHtmlDocument({
          html: built.html,
          pageWidthMm: built.pageWidthMm,
          pageHeightMm: built.pageHeightMm,
        });
        if (printed.cancelled) {
          return ipcSuccess({ cancelled: true as const });
        }
        pl().recordJob({
          templateId: String(
            body.templateId ??
              `pl_${config.size.widthMm}x${config.size.heightMm}`,
          ),
          outputMode: config.pageMode,
          selectionCount: expanded.selectionCount,
          labelCount: expanded.totalLabels,
          result: "printed",
          createdBy:
            typeof body.createdBy === "string" ? body.createdBy : null,
          remark: jobRemark(body, expanded),
        });
        return ipcSuccess({
          cancelled: false as const,
          labelCount: expanded.totalLabels,
          sortField: expanded.sortField,
          sortDirection: expanded.sortDirection,
        });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.PRODUCT_LOCATION_LABELS_JOBS_PAGE,
    (_e, raw: unknown) => {
      try {
        const body =
          raw && typeof raw === "object" && !Array.isArray(raw)
            ? (raw as Record<string, unknown>)
            : {};
        return ipcSuccess(
          pl().listJobsPage({
            page: typeof body.page === "number" ? body.page : 1,
            pageSize: typeof body.pageSize === "number" ? body.pageSize : 50,
          }),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );
}
