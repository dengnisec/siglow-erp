/**
 * Stage 17.3 warehouse floor map IPC handlers — diffing, batch/auto-arrange
 * previews, guides, export (PDF + enhanced PNG options), export templates,
 * backup/restore, and the read-only stocktake overlay layer. Kept separate
 * from warehouseFloorMapHandlers.ts (17.1) and warehouseFloorMapV2Handlers.ts
 * (17.2) so those files remain untouched.
 */
import { dialog, ipcMain } from "electron";
import fs from "node:fs";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { BUILD_INFO } from "../../src/shared/buildInfo.js";
import {
  WarehouseMapBackupService,
  WarehouseMapDiffService,
  WarehouseMapExportService,
  WarehouseMapExportTemplateService,
  WarehouseMapGuideService,
  WarehouseMapLayerService,
  WarehouseMapPinService,
  type ArrangeOptions,
  type BatchEditableBlock,
  type DiffRef,
  type ExportTemplateDraft,
  type FloorMapDiffChange,
  type FloorMapExportPdfOptions,
  type FloorMapExportPngOptions,
  type FloorMapGuideDraft,
} from "../../src/services/warehouseFloorMap/index.js";
import * as BatchEdit from "../../src/services/warehouseFloorMap/WarehouseMapBatchEdit.js";
import { getAppDatabase, closeAppDatabase, resolveDatabasePath } from "../db/lifecycle.js";
import {
  filterCsv,
  filterPdf,
  filterWmsBackup,
  nativeT,
} from "../nativeUiText.js";
import { resolveMapBackgroundsDir } from "../db/dataPaths.js";

function diffService(): WarehouseMapDiffService {
  return new WarehouseMapDiffService(getAppDatabase());
}
function guideService(): WarehouseMapGuideService {
  return new WarehouseMapGuideService(getAppDatabase());
}
function templateService(): WarehouseMapExportTemplateService {
  return new WarehouseMapExportTemplateService(getAppDatabase());
}
function exportService(): WarehouseMapExportService {
  return new WarehouseMapExportService(getAppDatabase(), resolveMapBackgroundsDir());
}
function layerService(): WarehouseMapLayerService {
  return new WarehouseMapLayerService(getAppDatabase());
}
function pinService(): WarehouseMapPinService {
  return new WarehouseMapPinService(getAppDatabase());
}

/** Requires a currently-valid edit session before allowing a mutating/destructive call. */
function requireSession(token: unknown): void {
  if (typeof token !== "string" || !pinService().verifySession(token)) {
    throw new ValidationError("Editing session is missing or has expired");
  }
}

function asId(value: unknown, message = "id must be a positive integer"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(message);
  }
  return value;
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(message);
  }
  return value as Record<string, unknown>;
}

function asDiffRef(value: unknown): DiffRef {
  const body = asRecord(value, "A diff reference must be an object");
  const ref: DiffRef = {};
  if (typeof body.versionId === "number") ref.versionId = body.versionId;
  if (typeof body.layoutId === "number") ref.layoutId = body.layoutId;
  return ref;
}

function asBatchEditableBlocks(value: unknown): BatchEditableBlock[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ValidationError("blocks must be a non-empty array");
  }
  return value.map((raw, index) => {
    const b = asRecord(raw, `blocks[${index}] must be an object`);
    if (typeof b.id !== "number" || typeof b.x !== "number" || typeof b.y !== "number" ||
      typeof b.width !== "number" || typeof b.height !== "number" || typeof b.rotation !== "number") {
      throw new ValidationError(`blocks[${index}] is missing required numeric fields`);
    }
    return {
      id: b.id,
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      rotation: b.rotation,
      metadata: (b.metadata as Record<string, unknown> | null | undefined) ?? null,
    };
  });
}

function asArrangeOptions(value: unknown): ArrangeOptions {
  if (value === undefined || value === null) return {};
  const body = asRecord(value, "options must be an object");
  const options: ArrangeOptions = {};
  if (typeof body.gap === "number") options.gap = body.gap;
  if (typeof body.startX === "number") options.startX = body.startX;
  if (typeof body.startY === "number") options.startY = body.startY;
  if (typeof body.columns === "number") options.columns = body.columns;
  return options;
}

const BATCH_OPERATIONS: Record<string, (blocks: BatchEditableBlock[], target?: number) => unknown> = {
  alignLeft: BatchEdit.alignLeft,
  alignRight: BatchEdit.alignRight,
  alignTop: BatchEdit.alignTop,
  alignBottom: BatchEdit.alignBottom,
  alignCenterH: BatchEdit.alignCenterH,
  alignCenterV: BatchEdit.alignCenterV,
  distributeHorizontal: BatchEdit.distributeHorizontal,
  distributeVertical: BatchEdit.distributeVertical,
  unifyWidth: BatchEdit.unifyWidth,
  unifyHeight: BatchEdit.unifyHeight,
  unifyRotation: BatchEdit.unifyRotation,
};

const ARRANGE_OPERATIONS: Record<string, (blocks: BatchEditableBlock[], options?: ArrangeOptions) => unknown> = {
  arrangeRow: BatchEdit.arrangeRow,
  arrangeColumn: BatchEdit.arrangeColumn,
  arrangeMatrix: BatchEdit.arrangeMatrix,
  arrangeBackToBack: BatchEdit.arrangeBackToBack,
};

function asExportOptions(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  return asRecord(value, "options must be an object");
}

function asGuideDrafts(value: unknown): FloorMapGuideDraft[] {
  if (!Array.isArray(value)) {
    throw new ValidationError("guides must be an array");
  }
  return value.map((raw, index) => {
    const g = asRecord(raw, `guides[${index}] must be an object`);
    if (g.orientation !== "horizontal" && g.orientation !== "vertical") {
      throw new ValidationError(`guides[${index}].orientation must be 'horizontal' or 'vertical'`);
    }
    if (typeof g.position !== "number") {
      throw new ValidationError(`guides[${index}].position must be a number`);
    }
    return {
      orientation: g.orientation,
      position: g.position,
      label: typeof g.label === "string" ? g.label : null,
      isLocked: g.isLocked === true,
    };
  });
}

function asTemplateDraft(value: unknown): ExportTemplateDraft {
  const body = asRecord(value, "template payload must be an object");
  if (typeof body.name !== "string") {
    throw new ValidationError("template name must be a string");
  }
  if (typeof body.kind !== "string") {
    throw new ValidationError("template kind must be a string");
  }
  return {
    warehouseId: typeof body.warehouseId === "number" ? body.warehouseId : null,
    name: body.name,
    kind: body.kind as ExportTemplateDraft["kind"],
    settings: asRecord(body.settings, "template settings must be an object"),
  };
}

export function registerWarehouseFloorMapV3IpcHandlers(): void {
  const channels = [
    IpcChannels.FLOOR_MAP_DIFF_VERSIONS,
    IpcChannels.FLOOR_MAP_DIFF_DRAFT_PUBLISHED,
    IpcChannels.FLOOR_MAP_DIFF_EXPORT_CSV,
    IpcChannels.FLOOR_MAP_BATCH_PREVIEW,
    IpcChannels.FLOOR_MAP_AUTO_ARRANGE_PREVIEW,
    IpcChannels.FLOOR_MAP_GUIDES_LIST,
    IpcChannels.FLOOR_MAP_GUIDES_SAVE,
    IpcChannels.FLOOR_MAP_EXPORT_PDF,
    IpcChannels.FLOOR_MAP_EXPORT_PNG_OPTIONS,
    IpcChannels.FLOOR_MAP_EXPORT_TEMPLATE_LIST,
    IpcChannels.FLOOR_MAP_EXPORT_TEMPLATE_CREATE,
    IpcChannels.FLOOR_MAP_EXPORT_TEMPLATE_UPDATE,
    IpcChannels.FLOOR_MAP_EXPORT_TEMPLATE_DELETE,
    IpcChannels.FLOOR_MAP_BACKUP_CREATE,
    IpcChannels.FLOOR_MAP_BACKUP_RESTORE,
    IpcChannels.FLOOR_MAP_LAYER_STOCKTAKE,
  ] as const;
  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle(IpcChannels.FLOOR_MAP_DIFF_VERSIONS, (_e, refA: unknown, refB: unknown) => {
    try {
      return ipcSuccess(diffService().diffVersions(asDiffRef(refA), asDiffRef(refB)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_DIFF_DRAFT_PUBLISHED, (_e, warehouseId: unknown) => {
    try {
      return ipcSuccess(diffService().diffDraftVsPublished(asId(warehouseId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_DIFF_EXPORT_CSV,
    async (_e, diffResult: unknown, defaultFileName: unknown) => {
      try {
        const body = asRecord(diffResult, "diff result must be an object");
        if (!Array.isArray(body.changes)) {
          throw new ValidationError("diff result must include a changes array");
        }
        const csv = diffService().toCsv({ changes: body.changes as FloorMapDiffChange[] });
        const save = await dialog.showSaveDialog({
          title: nativeT("electron.dialog.exportDiffCsv"),
          defaultPath: typeof defaultFileName === "string" && defaultFileName ? defaultFileName : "floor-map-diff.csv",
          filters: [filterCsv()],
        });
        if (save.canceled || !save.filePath) {
          return ipcSuccess({ cancelled: true as const });
        }
        fs.writeFileSync(save.filePath, csv, "utf8");
        return ipcSuccess({ cancelled: false as const, bytesWritten: Buffer.byteLength(csv, "utf8") });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_BATCH_PREVIEW,
    (_e, operation: unknown, blocks: unknown, target: unknown) => {
      try {
        if (typeof operation !== "string" || !(operation in BATCH_OPERATIONS)) {
          throw new ValidationError(`Unknown batch operation: ${String(operation)}`);
        }
        const fn = BATCH_OPERATIONS[operation]!;
        const parsedBlocks = asBatchEditableBlocks(blocks);
        const result = typeof target === "number" ? fn(parsedBlocks, target) : fn(parsedBlocks);
        return ipcSuccess(result);
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_AUTO_ARRANGE_PREVIEW,
    (_e, operation: unknown, blocks: unknown, options: unknown) => {
      try {
        if (typeof operation !== "string" || !(operation in ARRANGE_OPERATIONS)) {
          throw new ValidationError(`Unknown arrange operation: ${String(operation)}`);
        }
        const fn = ARRANGE_OPERATIONS[operation]!;
        return ipcSuccess(fn(asBatchEditableBlocks(blocks), asArrangeOptions(options)));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.FLOOR_MAP_GUIDES_LIST, (_e, layoutId: unknown) => {
    try {
      return ipcSuccess(guideService().list(asId(layoutId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_GUIDES_SAVE,
    (_e, layoutId: unknown, guides: unknown, sessionToken: unknown) => {
      try {
        requireSession(sessionToken);
        return ipcSuccess(guideService().save(asId(layoutId), asGuideDrafts(guides)));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_EXPORT_PDF,
    async (_e, warehouseId: unknown, options: unknown) => {
      try {
        const id = asId(warehouseId);
        const opts = asExportOptions(options) as FloorMapExportPdfOptions;
        const bytes = await exportService().exportLayoutPdf(id, opts);
        const save = await dialog.showSaveDialog({
          title: nativeT("electron.dialog.exportFloorMapPdf"),
          defaultPath: `warehouse-map-${id}.pdf`,
          filters: [filterPdf()],
        });
        if (save.canceled || !save.filePath) {
          return ipcSuccess({ cancelled: true as const });
        }
        fs.writeFileSync(save.filePath, bytes);
        return ipcSuccess({ cancelled: false as const, bytesWritten: bytes.byteLength });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_EXPORT_PNG_OPTIONS,
    (_e, warehouseId: unknown, options: unknown) => {
      try {
        const opts = asExportOptions(options) as FloorMapExportPngOptions;
        return ipcSuccess(exportService().exportLayoutPngBytes(asId(warehouseId), opts));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.FLOOR_MAP_EXPORT_TEMPLATE_LIST, (_e, warehouseId: unknown) => {
    try {
      const id = typeof warehouseId === "number" ? warehouseId : null;
      return ipcSuccess(templateService().list(id));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_EXPORT_TEMPLATE_CREATE, (_e, draft: unknown) => {
    try {
      return ipcSuccess(templateService().create(asTemplateDraft(draft)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_EXPORT_TEMPLATE_UPDATE, (_e, id: unknown, draft: unknown) => {
    try {
      return ipcSuccess(templateService().update(asId(id), asTemplateDraft(draft)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_EXPORT_TEMPLATE_DELETE, (_e, id: unknown) => {
    try {
      return ipcSuccess(templateService().delete(asId(id)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_BACKUP_CREATE, async () => {
    try {
      const save = await dialog.showSaveDialog({
        title: nativeT("electron.dialog.createWarehouseMapBackup"),
        defaultPath: `wms-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.zip`,
        filters: [filterWmsBackup()],
      });
      if (save.canceled || !save.filePath) {
        return ipcSuccess({ cancelled: true as const });
      }
      const service = new WarehouseMapBackupService({
        db: getAppDatabase(),
        databasePath: resolveDatabasePath(),
        backgroundsDir: resolveMapBackgroundsDir(),
        appVersion: BUILD_INFO.appVersion,
      });
      const result = await service.createBackup(save.filePath);
      return ipcSuccess({ cancelled: false as const, ...result });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_BACKUP_RESTORE, async (_e, sessionToken: unknown) => {
    try {
      requireSession(sessionToken);
      const picked = await dialog.showOpenDialog({
        title: nativeT("electron.dialog.restoreWarehouseMapBackup"),
        properties: ["openFile"],
        filters: [filterWmsBackup()],
      });
      if (picked.canceled || !picked.filePaths[0]) {
        return ipcSuccess({ cancelled: true as const });
      }
      const service = new WarehouseMapBackupService({
        db: getAppDatabase(),
        databasePath: resolveDatabasePath(),
        backgroundsDir: resolveMapBackgroundsDir(),
        appVersion: BUILD_INFO.appVersion,
        beforeDatabaseReplace: () => closeAppDatabase(),
        afterDatabaseReplace: () => {
          // Next getAppDatabase() call lazily reopens the (now restored) file.
        },
      });
      const result = await service.restoreBackup(picked.filePaths[0]);
      getAppDatabase();
      return ipcSuccess({ cancelled: false as const, ...result });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_LAYER_STOCKTAKE, (_e, warehouseId: unknown) => {
    try {
      return ipcSuccess(layerService().getStocktakeLayer(asId(warehouseId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
