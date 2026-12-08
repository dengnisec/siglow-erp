/**
 * Stage 17.1 warehouse floor overview IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { WarehouseFloorMapService } from "../../src/services/warehouseFloorMap/index.js";
import type {
  FloorMapBlockEditInput,
  FloorMapEditOptions,
  FloorMapLayoutDraft,
  FloorMapOrientation,
  FloorMapViewState,
  GenerateFloorMapOptions,
} from "../../src/services/warehouseFloorMap/index.js";
import { getAppDatabase } from "../db/lifecycle.js";

function floorMapService(): WarehouseFloorMapService {
  return new WarehouseFloorMapService(getAppDatabase());
}

function asId(value: unknown, code = "INVALID_ID"): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(code);
  }
  return value;
}

function asOrientation(value: unknown): FloorMapOrientation {
  return value === "vertical" ? "vertical" : "horizontal";
}

function asGenerateOptions(raw: unknown): GenerateFloorMapOptions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const body = raw as Record<string, unknown>;
  const options: GenerateFloorMapOptions = {};
  if (body.orientation !== undefined) options.orientation = asOrientation(body.orientation);
  if (typeof body.aisleGap === "number") options.aisleGap = body.aisleGap;
  if (typeof body.zoneGap === "number") options.zoneGap = body.zoneGap;
  if (typeof body.cellWidth === "number") options.cellWidth = body.cellWidth;
  if (typeof body.cellHeight === "number") options.cellHeight = body.cellHeight;
  if (typeof body.name === "string") options.name = body.name;
  return options;
}

function asLayoutDraft(raw: unknown): FloorMapLayoutDraft {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("layout payload must be an object");
  }
  return raw as FloorMapLayoutDraft;
}

function asBlockEdits(raw: unknown): FloorMapBlockEditInput[] {
  if (!Array.isArray(raw)) {
    throw new ValidationError("blocks must be an array");
  }
  return raw as FloorMapBlockEditInput[];
}

function asEditOptions(raw: unknown): FloorMapEditOptions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const body = raw as Record<string, unknown>;
  return typeof body.allowEdit === "boolean" ? { allowEdit: body.allowEdit } : {};
}

function asViewState(raw: unknown): FloorMapViewState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ValidationError("view state payload must be an object");
  }
  const body = raw as Record<string, unknown>;
  return {
    scale: typeof body.scale === "number" ? body.scale : NaN,
    offsetX: typeof body.offsetX === "number" ? body.offsetX : NaN,
    offsetY: typeof body.offsetY === "number" ? body.offsetY : NaN,
  };
}

export function registerWarehouseFloorMapIpcHandlers(): void {
  const channels = [
    IpcChannels.FLOOR_MAP_GET_LAYOUT,
    IpcChannels.FLOOR_MAP_GENERATE,
    IpcChannels.FLOOR_MAP_SAVE,
    IpcChannels.FLOOR_MAP_DELETE,
    IpcChannels.FLOOR_MAP_OVERVIEW,
    IpcChannels.FLOOR_MAP_STATISTICS,
    IpcChannels.FLOOR_MAP_SEARCH,
    IpcChannels.FLOOR_MAP_RACK_DETAIL,
    IpcChannels.FLOOR_MAP_LOCATION_DETAIL,
    IpcChannels.FLOOR_MAP_GET_VIEW,
    IpcChannels.FLOOR_MAP_SET_VIEW,
    IpcChannels.FLOOR_MAP_SAVE_BLOCKS,
  ] as const;

  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle(IpcChannels.FLOOR_MAP_GET_LAYOUT, (_e, warehouseId: unknown) => {
    try {
      return ipcSuccess(floorMapService().getActiveLayout(asId(warehouseId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_GENERATE,
    (_e, warehouseId: unknown, options: unknown) => {
      try {
        return ipcSuccess(
          floorMapService().generatePreview(asId(warehouseId), asGenerateOptions(options)),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_SAVE,
    (_e, warehouseId: unknown, payload: unknown) => {
      try {
        return ipcSuccess(
          floorMapService().saveLayout(asId(warehouseId), asLayoutDraft(payload)),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.FLOOR_MAP_DELETE, (_e, layoutId: unknown) => {
    try {
      return ipcSuccess(floorMapService().deleteLayout(asId(layoutId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_OVERVIEW, (_e, warehouseId: unknown) => {
    try {
      return ipcSuccess(floorMapService().getOverviewData(asId(warehouseId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.FLOOR_MAP_STATISTICS, (_e, warehouseId: unknown) => {
    try {
      return ipcSuccess(floorMapService().getStatistics(asId(warehouseId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_SEARCH,
    (_e, warehouseId: unknown, query: unknown) => {
      try {
        const id =
          warehouseId === null || warehouseId === undefined
            ? null
            : asId(warehouseId);
        return ipcSuccess(floorMapService().search(id, query));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_RACK_DETAIL,
    (_e, warehouseId: unknown, aisle: unknown, zone: unknown) => {
      try {
        const id = asId(warehouseId);
        if (typeof aisle !== "string") {
          throw new ValidationError("aisle must be a string");
        }
        const zoneNumber = asId(zone, "INVALID_ZONE");
        return ipcSuccess(floorMapService().getRackDetail(id, aisle, zoneNumber));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_LOCATION_DETAIL,
    (_e, locationId: unknown) => {
      try {
        return ipcSuccess(floorMapService().getLocationDetails(asId(locationId)));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.FLOOR_MAP_GET_VIEW, (_e, warehouseId: unknown) => {
    try {
      return ipcSuccess(floorMapService().getViewState(asId(warehouseId)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_SET_VIEW,
    (_e, warehouseId: unknown, state: unknown) => {
      try {
        return ipcSuccess(
          floorMapService().setViewState(asId(warehouseId), asViewState(state)),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.FLOOR_MAP_SAVE_BLOCKS,
    (_e, layoutId: unknown, blocks: unknown, opts: unknown) => {
      try {
        return ipcSuccess(
          floorMapService().saveEditedBlocks(
            asId(layoutId),
            asBlockEdits(blocks),
            asEditOptions(opts),
          ),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );
}
