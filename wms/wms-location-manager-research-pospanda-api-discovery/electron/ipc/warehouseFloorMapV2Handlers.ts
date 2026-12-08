/**
 * Stage 17.2 warehouse floor map IPC handlers — background images, PIN
 * protection, draft/publish/version workflow, validation and export.
 * Kept separate from warehouseFloorMapHandlers.ts (Stage 17.1) so the
 * original file remains untouched.
 */
import { dialog, ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { listAppliedMigrations } from "../../src/db/migrate.js";
import { BUILD_INFO } from "../../src/shared/buildInfo.js";
import type { AppBuildInfo } from "../../src/shared/appBuildInfo.js";
import {
  LayoutValidationService,
  WarehouseFloorMapService,
  WarehouseMapBackgroundService,
  WarehouseMapExportService,
  WarehouseMapPinService,
  WarehouseMapVersionService,
} from "../../src/services/warehouseFloorMap/index.js";
import type { FloorMapDraftSavePayload } from "../../src/services/warehouseFloorMap/types.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { filterImages, nativeT } from "../nativeUiText.js";
import { resolveMapBackgroundsDir } from "../db/dataPaths.js";

function backgroundService(): WarehouseMapBackgroundService {
  return new WarehouseMapBackgroundService(getAppDatabase(), resolveMapBackgroundsDir());
}
function pinService(): WarehouseMapPinService {
  return new WarehouseMapPinService(getAppDatabase());
}
function versionService(): WarehouseMapVersionService {
  return new WarehouseMapVersionService(getAppDatabase(), resolveMapBackgroundsDir());
}
function validationService(): LayoutValidationService {
  return new LayoutValidationService(getAppDatabase(), resolveMapBackgroundsDir());
}
function exportService(): WarehouseMapExportService {
  return new WarehouseMapExportService(getAppDatabase(), resolveMapBackgroundsDir());
}
function floorMapService(): WarehouseFloorMapService {
  return new WarehouseFloorMapService(getAppDatabase());
}

function asId(value: unknown, code = "INVALID_ID"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(code);
  }
  return value;
}

function asString(value: unknown, message: string): string {
  if (typeof value !== "string") {
    throw new ValidationError(message);
  }
  return value;
}

function asOptionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Requires a currently-valid edit session before allowing a mutating call. */
function requireSession(token: unknown): void {
  if (typeof token !== "string" || !pinService().verifySession(token)) {
    throw new ValidationError("Editing session is missing or has expired");
  }
}

function asDraftPayload(raw: unknown): FloorMapDraftSavePayload {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("draft payload must be an object");
  }
  return raw as FloorMapDraftSavePayload;
}

interface BackgroundTransformInput {
  backgroundId?: number | null;
  backgroundX?: number;
  backgroundY?: number;
  backgroundWidth?: number | null;
  backgroundHeight?: number | null;
  backgroundRotation?: number;
  backgroundOpacity?: number;
  backgroundVisible?: boolean;
  backgroundLocked?: boolean;
}

function asBackgroundTransform(raw: unknown): BackgroundTransformInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("transform payload must be an object");
  }
  const body = raw as Record<string, unknown>;
  const result: BackgroundTransformInput = {};
  if (body.backgroundId !== undefined) {
    result.backgroundId = body.backgroundId === null ? null : asId(body.backgroundId);
  }
  if (typeof body.backgroundX === "number") result.backgroundX = body.backgroundX;
  if (typeof body.backgroundY === "number") result.backgroundY = body.backgroundY;
  if (body.backgroundWidth !== undefined) {
    result.backgroundWidth = typeof body.backgroundWidth === "number" ? body.backgroundWidth : null;
  }
  if (body.backgroundHeight !== undefined) {
    result.backgroundHeight =
      typeof body.backgroundHeight === "number" ? body.backgroundHeight : null;
  }
  if (typeof body.backgroundRotation === "number") result.backgroundRotation = body.backgroundRotation;
  if (typeof body.backgroundOpacity === "number") result.backgroundOpacity = body.backgroundOpacity;
  if (typeof body.backgroundVisible === "boolean") result.backgroundVisible = body.backgroundVisible;
  if (typeof body.backgroundLocked === "boolean") result.backgroundLocked = body.backgroundLocked;
  return result;
}

export function registerWarehouseFloorMapV2IpcHandlers(): void {
  const channels = [
    IpcChannels.APP_GET_BUILD_INFO,
    IpcChannels.FLOOR_MAP_PICK_BACKGROUND_FILE,
    IpcChannels.FLOOR_MAP_IMPORT_BACKGROUND,
    IpcChannels.FLOOR_MAP_DELETE_BACKGROUND,
    IpcChannels.FLOOR_MAP_LIST_BACKGROUNDS,
    IpcChannels.FLOOR_MAP_UPDATE_BACKGROUND_TRANSFORM,
    IpcChannels.FLOOR_MAP_BACKGROUND_DATA_URL,
    IpcChannels.FLOOR_MAP_PIN_STATUS,
    IpcChannels.FLOOR_MAP_VERIFY_PIN,
    IpcChannels.FLOOR_MAP_SET_PIN,
    IpcChannels.FLOOR_MAP_START_EDIT_SESSION,
    IpcChannels.FLOOR_MAP_END_EDIT_SESSION,
    IpcChannels.FLOOR_MAP_GET_DRAFT,
    IpcChannels.FLOOR_MAP_SAVE_DRAFT,
    IpcChannels.FLOOR_MAP_PUBLISH_PREVIEW,
    IpcChannels.FLOOR_MAP_PUBLISH_DRAFT,
    IpcChannels.FLOOR_MAP_DELETE_DRAFT,
    IpcChannels.FLOOR_MAP_LIST_VERSIONS,
    IpcChannels.FLOOR_MAP_RESTORE_VERSION,
    IpcChannels.FLOOR_MAP_VALIDATE_LAYOUT,
    IpcChannels.FLOOR_MAP_INVALIDATE_LOCATIONS,
    IpcChannels.FLOOR_MAP_EXPORT_PNG,
    IpcChannels.FLOOR_MAP_DRAFT_OVERVIEW,
  ] as const;
  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle(IpcChannels.APP_GET_BUILD_INFO, () => {
    try {
      const payload: AppBuildInfo = {
        appVersion: BUILD_INFO.appVersion,
        productName: BUILD_INFO.productName,
        gitCommit: BUILD_INFO.gitCommit,
        builtAt: BUILD_INFO.builtAt,
        electronVersion: process.versions.electron ?? null,
        chromeVersion: process.versions.chrome ?? null,
        nodeVersion: process.versions.node ?? null,
        schemaMigrations: listAppliedMigrations(getAppDatabase()),
      };
      return ipcSuccess(payload);
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_PICK_BACKGROUND_FILE, async () => {
    try {
      const picked = await dialog.showOpenDialog({
        title: nativeT("electron.dialog.importBackgroundImage"),
        properties: ["openFile"],
        filters: [filterImages()],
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
    IpcChannels.FLOOR_MAP_IMPORT_BACKGROUND,
    (_e, warehouseId: unknown, sourcePath: unknown, sessionToken: unknown) => {
      try {
        requireSession(sessionToken);
        return ipcSuccess(
          backgroundService().importBackground(
            asId(warehouseId),
            asString(sourcePath, "sourcePath must be a string"),
          ),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_DELETE_BACKGROUND,
    (_e, backgroundId: unknown, sessionToken: unknown) => {
      try {
        requireSession(sessionToken);
        return ipcSuccess(backgroundService().deleteBackground(asId(backgroundId)));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.FLOOR_MAP_LIST_BACKGROUNDS, (_e, warehouseId: unknown) => {
    try {
      return ipcSuccess(backgroundService().listBackgrounds(asId(warehouseId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_UPDATE_BACKGROUND_TRANSFORM,
    (_e, layoutId: unknown, transform: unknown, sessionToken: unknown) => {
      try {
        requireSession(sessionToken);
        return ipcSuccess(
          versionService().updateBackgroundTransform(asId(layoutId), asBackgroundTransform(transform)),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.FLOOR_MAP_BACKGROUND_DATA_URL, (_e, backgroundId: unknown) => {
    try {
      return ipcSuccess(backgroundService().getBackgroundDataUrl(asId(backgroundId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_PIN_STATUS, () => {
    try {
      return ipcSuccess({ configured: pinService().isPinConfigured() });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_VERIFY_PIN, (_e, pin: unknown) => {
    try {
      return ipcSuccess({ valid: pinService().verifyPin(asString(pin, "pin must be a string")) });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_SET_PIN,
    (_e, pin: unknown, sessionToken: unknown) => {
      try {
        const svc = pinService();
        if (svc.isPinConfigured()) {
          requireSession(sessionToken);
        }
        svc.setPin(asString(pin, "pin must be a string"));
        return ipcSuccess({ configured: true });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.FLOOR_MAP_START_EDIT_SESSION, (_e, pin: unknown) => {
    try {
      const svc = pinService();
      if (svc.isPinConfigured()) {
        const ok = svc.verifyPin(asString(pin, "pin must be a string"));
        if (!ok) {
          throw new ValidationError("Incorrect PIN");
        }
      }
      return ipcSuccess(svc.startSession());
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_END_EDIT_SESSION, (_e, sessionToken: unknown) => {
    try {
      pinService().endSession(asString(sessionToken, "sessionToken must be a string"));
      return ipcSuccess({ ended: true });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_GET_DRAFT,
    (_e, warehouseId: unknown, sessionToken: unknown) => {
      try {
        requireSession(sessionToken);
        return ipcSuccess(versionService().getOrCreateDraft(asId(warehouseId)));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_SAVE_DRAFT,
    (_e, layoutId: unknown, payload: unknown, sessionToken: unknown) => {
      try {
        requireSession(sessionToken);
        return ipcSuccess(versionService().saveDraft(asId(layoutId), asDraftPayload(payload)));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.FLOOR_MAP_PUBLISH_PREVIEW, (_e, warehouseId: unknown) => {
    try {
      return ipcSuccess(versionService().previewPublish(asId(warehouseId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_PUBLISH_DRAFT,
    (_e, warehouseId: unknown, opts: unknown, sessionToken: unknown) => {
      try {
        requireSession(sessionToken);
        const body = opts && typeof opts === "object" ? (opts as Record<string, unknown>) : {};
        return ipcSuccess(
          versionService().publishDraft(asId(warehouseId), {
            note: asOptionalString(body.note),
            createdBy: asOptionalString(body.createdBy),
          }),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_DELETE_DRAFT,
    (_e, draftLayoutId: unknown, sessionToken: unknown) => {
      try {
        requireSession(sessionToken);
        return ipcSuccess(versionService().deleteDraft(asId(draftLayoutId)));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.FLOOR_MAP_LIST_VERSIONS, (_e, warehouseId: unknown) => {
    try {
      return ipcSuccess(versionService().listVersions(asId(warehouseId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_RESTORE_VERSION,
    (_e, versionId: unknown, sessionToken: unknown) => {
      try {
        requireSession(sessionToken);
        return ipcSuccess(versionService().restoreVersion(asId(versionId)));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.FLOOR_MAP_VALIDATE_LAYOUT, (_e, layoutId: unknown) => {
    try {
      return ipcSuccess(validationService().validateLayoutForPublish(asId(layoutId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_INVALIDATE_LOCATIONS, (_e, locationIds: unknown) => {
    try {
      if (!Array.isArray(locationIds)) {
        throw new ValidationError("locationIds must be an array");
      }
      return ipcSuccess(floorMapService().invalidateLocations(locationIds as number[]));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_EXPORT_PNG,
    (_e, warehouseId: unknown, options: unknown) => {
      try {
        const body =
          options && typeof options === "object" ? (options as Record<string, unknown>) : {};
        return ipcSuccess(
          exportService().exportLayoutPng(asId(warehouseId), {
            includeBackground: body.includeBackground !== false,
            source: body.source === "DRAFT" ? "DRAFT" : "PUBLISHED",
          }),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_DRAFT_OVERVIEW,
    (_e, warehouseId: unknown, sessionToken: unknown) => {
      try {
        requireSession(sessionToken);
        return ipcSuccess(floorMapService().getDraftOverview(asId(warehouseId)));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );
}
