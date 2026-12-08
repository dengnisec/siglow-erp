/**
 * Stage 11 layout designer IPC handlers.
 */
import { dialog, ipcMain } from "electron";
import fs from "node:fs";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { LayoutService } from "../../src/services/layout/index.js";
import type { GenerateLocationsInput } from "../../src/services/locationGenerationTypes.js";
import {
  validatePositiveInt,
  ValidationError,
} from "../../src/db/validation.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { emitInventoryChanged } from "./inventoryChangedBroadcast.js";
import { filterCsv, nativeT } from "../nativeUiText.js";

function layout(): LayoutService {
  return new LayoutService(getAppDatabase());
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asGenerateInput(value: unknown): GenerateLocationsInput {
  const body = asObject(value, "generate input");
  const status =
    body.status === "inactive" || body.status === "blocked" || body.status === "active"
      ? body.status
      : undefined;
  return {
    warehouseId: validatePositiveInt("warehouseId", Number(body.warehouseId)),
    aisleStart: String(body.aisleStart ?? ""),
    aisleEnd: String(body.aisleEnd ?? ""),
    zoneStart: Number(body.zoneStart),
    zoneEnd: Number(body.zoneEnd),
    levelStart: Number(body.levelStart),
    levelEnd: Number(body.levelEnd),
    positionStart: Number(body.positionStart),
    positionEnd: Number(body.positionEnd),
    ...(status !== undefined ? { status } : {}),
  };
}

function asStructureKind(value: unknown): "none" | "pillar" | "passage" {
  if (value === "pillar" || value === "passage" || value === "none") {
    return value;
  }
  throw new ValidationError("INVALID_STRUCTURE_KIND");
}

function asStructureRangeInput(value: unknown) {
  const body = asObject(value, "structure range");
  return {
    warehouseId: validatePositiveInt("warehouseId", Number(body.warehouseId)),
    kind: asStructureKind(body.kind),
    aisleStart: String(body.aisleStart ?? ""),
    aisleEnd: String(body.aisleEnd ?? ""),
    zoneStart: Number(body.zoneStart),
    zoneEnd: Number(body.zoneEnd),
    levelStart: Number(body.levelStart),
    levelEnd: Number(body.levelEnd),
    positionStart: Number(body.positionStart),
    positionEnd: Number(body.positionEnd),
  };
}

function asStructureByIdsInput(value: unknown) {
  const body = asObject(value, "structure by ids");
  const locationIds = Array.isArray(body.locationIds)
    ? body.locationIds.map((id) => Number(id))
    : [];
  return {
    warehouseId: validatePositiveInt("warehouseId", Number(body.warehouseId)),
    kind: asStructureKind(body.kind),
    locationIds,
    ...(body.expandPillarLevels === false
      ? { expandPillarLevels: false as const }
      : {}),
  };
}

export function registerLayoutIpcHandlers(): void {
  const channels = [
    IpcChannels.LAYOUT_WAREHOUSES,
    IpcChannels.LAYOUT_WAREHOUSE_CREATE,
    IpcChannels.LAYOUT_WAREHOUSE_UPDATE,
    IpcChannels.LAYOUT_WAREHOUSE_DELETE_PREVIEW,
    IpcChannels.LAYOUT_WAREHOUSE_DELETE_COMMIT,
    IpcChannels.LAYOUT_STRUCTURE,
    IpcChannels.LAYOUT_AISLE_CREATE,
    IpcChannels.LAYOUT_AISLE_RENAME_PREVIEW,
    IpcChannels.LAYOUT_AISLE_RENAME_COMMIT,
    IpcChannels.LAYOUT_AISLE_DELETE_PREVIEW,
    IpcChannels.LAYOUT_AISLE_DELETE_COMMIT,
    IpcChannels.LAYOUT_AISLE_REORDER,
    IpcChannels.LAYOUT_GENERATE_PREVIEW,
    IpcChannels.LAYOUT_GENERATE_COMMIT,
    IpcChannels.LAYOUT_STATUS_PREVIEW,
    IpcChannels.LAYOUT_STATUS_COMMIT,
    IpcChannels.LAYOUT_STRUCTURE_RANGE_PREVIEW,
    IpcChannels.LAYOUT_STRUCTURE_RANGE_COMMIT,
    IpcChannels.LAYOUT_STRUCTURE_IDS_PREVIEW,
    IpcChannels.LAYOUT_STRUCTURE_IDS_COMMIT,
    IpcChannels.LAYOUT_DELETE_LOCATIONS_PREVIEW,
    IpcChannels.LAYOUT_DELETE_LOCATIONS_COMMIT,
    IpcChannels.LAYOUT_CLEAR_ASSOCIATIONS_PREVIEW,
    IpcChannels.LAYOUT_CLEAR_ASSOCIATIONS_COMMIT,
    IpcChannels.LAYOUT_TEMPLATE_LIST,
    IpcChannels.LAYOUT_TEMPLATE_SAVE,
    IpcChannels.LAYOUT_TEMPLATE_DELETE,
    IpcChannels.LAYOUT_EXPORT_CSV,
  ] as const;

  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle(IpcChannels.LAYOUT_WAREHOUSES, () => {
    try {
      return ipcSuccess(layout().listWarehouses());
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.LAYOUT_WAREHOUSE_CREATE, (_e, raw: unknown) => {
    try {
      const body = asObject(raw, "warehouse");
      return ipcSuccess(
        layout().createWarehouse({
          code: String(body.code ?? ""),
          name: String(body.name ?? ""),
          remark:
            body.remark === null || body.remark === undefined
              ? null
              : String(body.remark),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.LAYOUT_WAREHOUSE_UPDATE, (_e, raw: unknown) => {
    try {
      const body = asObject(raw, "warehouse update");
      const id = validatePositiveInt("id", Number(body.id));
      return ipcSuccess(
        layout().updateWarehouse(id, {
          ...(body.code !== undefined ? { code: String(body.code) } : {}),
          ...(body.name !== undefined ? { name: String(body.name) } : {}),
          ...(body.remark !== undefined
            ? {
                remark:
                  body.remark === null ? null : String(body.remark),
              }
            : {}),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.LAYOUT_WAREHOUSE_DELETE_PREVIEW,
    (_e, warehouseId: unknown) => {
      try {
        return ipcSuccess(
          layout().previewDeleteWarehouse(
            validatePositiveInt("warehouseId", Number(warehouseId)),
          ),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LAYOUT_WAREHOUSE_DELETE_COMMIT,
    (_e, warehouseId: unknown) => {
      try {
        layout().commitDeleteWarehouse(
          validatePositiveInt("warehouseId", Number(warehouseId)),
        );
        return ipcSuccess({ ok: true });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.LAYOUT_STRUCTURE, (_e, raw: unknown) => {
    try {
      const body = asObject(raw, "structure query");
      const warehouseId = validatePositiveInt(
        "warehouseId",
        Number(body.warehouseId),
      );
      const aisle =
        typeof body.aisle === "string" && body.aisle.trim() !== ""
          ? body.aisle
          : undefined;
      return ipcSuccess(layout().getStructure(warehouseId, aisle));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.LAYOUT_AISLE_CREATE, (_e, raw: unknown) => {
    try {
      const body = asObject(raw, "aisle create");
      return ipcSuccess(
        layout().createAisle(
          validatePositiveInt("warehouseId", Number(body.warehouseId)),
          String(body.aisle ?? ""),
        ),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.LAYOUT_AISLE_RENAME_PREVIEW,
    (_e, raw: unknown) => {
      try {
        const body = asObject(raw, "aisle rename");
        return ipcSuccess(
          layout().previewRenameAisle({
            warehouseId: validatePositiveInt(
              "warehouseId",
              Number(body.warehouseId),
            ),
            fromAisle: String(body.fromAisle ?? ""),
            toAisle: String(body.toAisle ?? ""),
          }),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LAYOUT_AISLE_RENAME_COMMIT,
    (_e, raw: unknown) => {
      try {
        const body = asObject(raw, "aisle rename");
        layout().commitRenameAisle({
          warehouseId: validatePositiveInt(
            "warehouseId",
            Number(body.warehouseId),
          ),
          fromAisle: String(body.fromAisle ?? ""),
          toAisle: String(body.toAisle ?? ""),
        });
        return ipcSuccess({ ok: true });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LAYOUT_AISLE_DELETE_PREVIEW,
    (_e, raw: unknown) => {
      try {
        const body = asObject(raw, "aisle delete");
        return ipcSuccess(
          layout().previewDeleteAisle(
            validatePositiveInt("warehouseId", Number(body.warehouseId)),
            String(body.aisle ?? ""),
          ),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LAYOUT_AISLE_DELETE_COMMIT,
    (_e, raw: unknown) => {
      try {
        const body = asObject(raw, "aisle delete");
        layout().commitDeleteAisle(
          validatePositiveInt("warehouseId", Number(body.warehouseId)),
          String(body.aisle ?? ""),
        );
        return ipcSuccess({ ok: true });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.LAYOUT_AISLE_REORDER, (_e, raw: unknown) => {
    try {
      const body = asObject(raw, "aisle reorder");
      const order = Array.isArray(body.aisleOrder)
        ? body.aisleOrder.map((a) => String(a))
        : [];
      layout().reorderAisles(
        validatePositiveInt("warehouseId", Number(body.warehouseId)),
        order,
      );
      return ipcSuccess({ ok: true });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.LAYOUT_GENERATE_PREVIEW, (_e, raw: unknown) => {
    try {
      return ipcSuccess(layout().previewGenerate(asGenerateInput(raw)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.LAYOUT_GENERATE_COMMIT, (_e, raw: unknown) => {
    try {
      return ipcSuccess(layout().commitGenerate(asGenerateInput(raw)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.LAYOUT_STATUS_PREVIEW, (_e, raw: unknown) => {
    try {
      const body = asObject(raw, "status change");
      const locationIds = Array.isArray(body.locationIds)
        ? body.locationIds.map((id) => Number(id))
        : [];
      return ipcSuccess(
        layout().previewStatusChange({
          warehouseId: validatePositiveInt(
            "warehouseId",
            Number(body.warehouseId),
          ),
          locationIds,
          status:
            body.status === "inactive" || body.status === "blocked"
              ? body.status
              : "active",
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.LAYOUT_STATUS_COMMIT, (_e, raw: unknown) => {
    try {
      const body = asObject(raw, "status change");
      const locationIds = Array.isArray(body.locationIds)
        ? body.locationIds.map((id) => Number(id))
        : [];
      const updated = layout().commitStatusChange({
        warehouseId: validatePositiveInt(
          "warehouseId",
          Number(body.warehouseId),
        ),
        locationIds,
        status:
          body.status === "inactive" || body.status === "blocked"
            ? body.status
            : "active",
      });
      return ipcSuccess({ updated });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.LAYOUT_STRUCTURE_RANGE_PREVIEW,
    (_e, raw: unknown) => {
      try {
        return ipcSuccess(
          layout().previewStructureByRange(asStructureRangeInput(raw)),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LAYOUT_STRUCTURE_RANGE_COMMIT,
    (_e, raw: unknown) => {
      try {
        const updated = layout().commitStructureByRange(
          asStructureRangeInput(raw),
        );
        return ipcSuccess({ updated });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LAYOUT_STRUCTURE_IDS_PREVIEW,
    (_e, raw: unknown) => {
      try {
        return ipcSuccess(
          layout().previewStructureByIds(asStructureByIdsInput(raw)),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LAYOUT_STRUCTURE_IDS_COMMIT,
    (_e, raw: unknown) => {
      try {
        const updated = layout().commitStructureByIds(
          asStructureByIdsInput(raw),
        );
        return ipcSuccess({ updated });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LAYOUT_DELETE_LOCATIONS_PREVIEW,
    (_e, raw: unknown) => {
      try {
        const body = asObject(raw, "delete locations");
        const locationIds = Array.isArray(body.locationIds)
          ? body.locationIds.map((id) => Number(id))
          : [];
        return ipcSuccess(
          layout().previewDeleteLocations({
            warehouseId: validatePositiveInt(
              "warehouseId",
              Number(body.warehouseId),
            ),
            locationIds,
          }),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LAYOUT_DELETE_LOCATIONS_COMMIT,
    (_e, raw: unknown) => {
      try {
        const body = asObject(raw, "delete locations");
        const locationIds = Array.isArray(body.locationIds)
          ? body.locationIds.map((id) => Number(id))
          : [];
        const deleted = layout().commitDeleteLocations({
          warehouseId: validatePositiveInt(
            "warehouseId",
            Number(body.warehouseId),
          ),
          locationIds,
        });
        return ipcSuccess({ deleted });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LAYOUT_CLEAR_ASSOCIATIONS_PREVIEW,
    (_e, raw: unknown) => {
      try {
        const body = asObject(raw, "clear associations");
        const locationIds = Array.isArray(body.locationIds)
          ? body.locationIds.map((id) => Number(id))
          : [];
        return ipcSuccess(
          layout().previewClearAssociations({
            warehouseId: validatePositiveInt(
              "warehouseId",
              Number(body.warehouseId),
            ),
            locationIds,
          }),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.LAYOUT_CLEAR_ASSOCIATIONS_COMMIT,
    (_e, raw: unknown) => {
      try {
        const body = asObject(raw, "clear associations");
        const locationIds = Array.isArray(body.locationIds)
          ? body.locationIds.map((id) => Number(id))
          : [];
        const result = layout().commitClearAssociations({
          warehouseId: validatePositiveInt(
            "warehouseId",
            Number(body.warehouseId),
          ),
          locationIds,
        });
        if (result.quantityCleared > 0) {
          emitInventoryChanged();
        }
        return ipcSuccess(result);
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.LAYOUT_TEMPLATE_LIST, () => {
    try {
      return ipcSuccess(layout().listTemplates());
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.LAYOUT_TEMPLATE_SAVE, (_e, raw: unknown) => {
    try {
      const body = asObject(raw, "template");
      return ipcSuccess(
        layout().saveTemplate({
          name: String(body.name ?? ""),
          levels: Number(body.levels),
          positions: Number(body.positions),
          defaultStatus:
            body.defaultStatus === "inactive" ||
            body.defaultStatus === "blocked"
              ? body.defaultStatus
              : "active",
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.LAYOUT_TEMPLATE_DELETE, (_e, id: unknown) => {
    try {
      return ipcSuccess({
        deleted: layout().deleteTemplate(
          validatePositiveInt("id", Number(id)),
        ),
      });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.LAYOUT_EXPORT_CSV, async (_e, raw: unknown) => {
    try {
      const body = asObject(raw, "export");
      const warehouseId = validatePositiveInt(
        "warehouseId",
        Number(body.warehouseId),
      );
      const csv = layout().buildStructureCsv(warehouseId);
      const save = await dialog.showSaveDialog({
        title: nativeT("electron.dialog.exportWarehouseStructure"),
        defaultPath: `warehouse-layout-${warehouseId}.csv`,
        filters: [filterCsv()],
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
  });
}
