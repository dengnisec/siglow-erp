import type { AppErrorCode, AppErrorPayload, IpcResult } from "../shared/ipc.js";
import {
  InsufficientStockError,
  NotFoundError,
  ValidationError,
} from "../db/validation.js";
import { MobileApiError } from "../services/mobile/mobileTypes.js";
import { MobileConfigQrError } from "../services/mobile/MobileConfigQrService.js";

export function toAppError(error: unknown): AppErrorPayload {
  if (error instanceof ValidationError) {
    return { code: "VALIDATION_ERROR", message: error.message };
  }
  if (error instanceof NotFoundError) {
    return { code: "NOT_FOUND", message: error.message };
  }
  if (error instanceof InsufficientStockError) {
    return { code: "INSUFFICIENT_STOCK", message: error.message };
  }
  if (error instanceof MobileApiError) {
    const code =
      error.httpStatus === 404
        ? "NOT_FOUND"
        : error.code === "INSUFFICIENT_STOCK"
          ? "INSUFFICIENT_STOCK"
          : "VALIDATION_ERROR";
    return { code, message: error.message || error.code };
  }
  if (error instanceof MobileConfigQrError) {
    return { code: "VALIDATION_ERROR", message: error.message || error.code };
  }
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    String((error as { code: unknown }).code).startsWith("SQLITE_")
  ) {
    console.error("[wms] database error:", error);
    return {
      code: "DATABASE_ERROR",
      message: "Database operation failed. Please try again.",
    };
  }
  console.error("[wms] internal error:", error);
  return {
    code: "INTERNAL_ERROR",
    message: "An unexpected error occurred.",
  };
}

export function ipcSuccess<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

export function ipcFailure(error: unknown): IpcResult<never> {
  return { ok: false, error: toAppError(error) };
}

export function isAppErrorCode(code: string): code is AppErrorCode {
  return (
    code === "VALIDATION_ERROR" ||
    code === "NOT_FOUND" ||
    code === "DATABASE_ERROR" ||
    code === "INTERNAL_ERROR" ||
    code === "INSUFFICIENT_STOCK"
  );
}
