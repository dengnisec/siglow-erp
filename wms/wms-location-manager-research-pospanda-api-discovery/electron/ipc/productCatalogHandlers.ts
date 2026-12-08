/**
 * Product master-data catalog IPC (list / create / update / delete).
 */
import { ipcMain } from "electron";
import { ProductRepository } from "../../src/db/repositories/ProductRepository.js";
import { ValidationError } from "../../src/db/validation.js";
import type {
  CreateProductInput,
  UpdateProductInput,
} from "../../src/db/types.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { IpcChannels } from "../../src/shared/ipc.js";
import { getAppDatabase } from "../db/lifecycle.js";

function products(): ProductRepository {
  return new ProductRepository(getAppDatabase());
}

function asProductId(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError("Product id is invalid");
  }
  return value;
}

function asCreateInput(raw: unknown): CreateProductInput {
  if (!raw || typeof raw !== "object") {
    throw new ValidationError("Invalid product payload");
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.reference !== "string") {
    throw new ValidationError("Product reference is required");
  }
  if (typeof o.name !== "string") {
    throw new ValidationError("Product name is required");
  }
  const input: CreateProductInput = {
    reference: o.reference,
    name: o.name,
  };
  if (o.barcode === null || o.barcode === "") {
    input.barcode = null;
  } else if (typeof o.barcode === "string") {
    input.barcode = o.barcode;
  } else if (o.barcode !== undefined) {
    throw new ValidationError("Product barcode must be a string");
  }
  return input;
}

function asUpdateInput(raw: unknown): UpdateProductInput {
  if (!raw || typeof raw !== "object") {
    throw new ValidationError("Invalid product payload");
  }
  const o = raw as Record<string, unknown>;
  const input: UpdateProductInput = {};
  if (o.reference !== undefined) {
    if (typeof o.reference !== "string") {
      throw new ValidationError("Product reference must be a string");
    }
    input.reference = o.reference;
  }
  if (o.name !== undefined) {
    if (typeof o.name !== "string") {
      throw new ValidationError("Product name must be a string");
    }
    input.name = o.name;
  }
  if (o.barcode !== undefined) {
    if (o.barcode === null || o.barcode === "") {
      input.barcode = null;
    } else if (typeof o.barcode === "string") {
      input.barcode = o.barcode;
    } else {
      throw new ValidationError("Product barcode must be a string");
    }
  }
  if (
    input.reference === undefined &&
    input.name === undefined &&
    input.barcode === undefined
  ) {
    throw new ValidationError("No product fields to update");
  }
  return input;
}

function asArchiveInput(raw: unknown): { archivedBy?: string | null; reason?: string | null } {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object") {
    throw new ValidationError("Invalid archive payload");
  }
  const o = raw as Record<string, unknown>;
  const input: { archivedBy?: string | null; reason?: string | null } = {};
  if (o.archivedBy !== undefined) {
    if (o.archivedBy !== null && typeof o.archivedBy !== "string") {
      throw new ValidationError("archivedBy must be a string or null");
    }
    input.archivedBy = o.archivedBy;
  }
  if (o.reason !== undefined) {
    if (o.reason !== null && typeof o.reason !== "string") {
      throw new ValidationError("reason must be a string or null");
    }
    input.reason = o.reason;
  }
  return input;
}

export function registerProductCatalogIpcHandlers(): void {
  const channels = [
    IpcChannels.PRODUCTS_LIST,
    IpcChannels.PRODUCTS_CREATE,
    IpcChannels.PRODUCTS_UPDATE,
    IpcChannels.PRODUCTS_DELETE,
    IpcChannels.PRODUCTS_ARCHIVE,
  ];
  for (const ch of channels) {
    ipcMain.removeHandler(ch);
  }

  ipcMain.handle(IpcChannels.PRODUCTS_LIST, () => {
    try {
      return ipcSuccess(products().listAll());
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PRODUCTS_CREATE, (_event, raw: unknown) => {
    try {
      return ipcSuccess(products().create(asCreateInput(raw)));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.PRODUCTS_UPDATE,
    (_event, idRaw: unknown, raw: unknown) => {
      try {
        const id = asProductId(idRaw);
        return ipcSuccess(products().update(id, asUpdateInput(raw)));
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.PRODUCTS_DELETE, (_event, idRaw: unknown) => {
    try {
      const id = asProductId(idRaw);
      const repo = products();
      const existing = repo.findById(id);
      if (!existing) {
        throw new ValidationError(`Product not found: ${id}`);
      }
      const result = repo.deleteById(id);
      return ipcSuccess({
        deleted: result.deleted,
        reference: existing.reference,
        productLocationsRemoved: result.productLocationsRemoved,
      });
    } catch (error) {
      // ValidationError("PRODUCT_HAS_STOCK" | "PRODUCT_HAS_HISTORY" | "PRODUCT_HAS_BUSINESS_HISTORY")
      // already surfaces as a clear VALIDATION_ERROR IPC failure; renderer maps the code to
      // a localized message and offers archive as the alternative action.
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.PRODUCTS_ARCHIVE, (_event, idRaw: unknown, raw: unknown) => {
    try {
      const id = asProductId(idRaw);
      const repo = products();
      const existing = repo.findById(id);
      if (!existing) {
        throw new ValidationError(`Product not found: ${id}`);
      }
      const input = asArchiveInput(raw);
      const archived = repo.archiveProduct({
        id,
        archivedBy: input.archivedBy ?? null,
        reason: input.reason ?? null,
      });
      return ipcSuccess(archived);
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
