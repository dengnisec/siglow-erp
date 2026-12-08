import { describe, expect, it } from "vitest";
import { ipcFailure, toAppError } from "../src/shared/appError.js";
import {
  NotFoundError,
  ValidationError,
} from "../src/db/validation.js";

describe("appError / IPC mapping", () => {
  it("maps ValidationError and NotFoundError codes", () => {
    expect(toAppError(new ValidationError("bad")).code).toBe(
      "VALIDATION_ERROR",
    );
    expect(toAppError(new NotFoundError("missing")).code).toBe("NOT_FOUND");
  });

  it("hides raw sqlite details behind DATABASE_ERROR", () => {
    const mapped = toAppError({
      code: "SQLITE_ERROR",
      message: "no such table: secrets at /tmp/wms.sqlite",
    });
    expect(mapped.code).toBe("DATABASE_ERROR");
    expect(mapped.message).not.toContain("sqlite");
    expect(mapped.message).not.toContain("/tmp");
  });

  it("returns serializable ipc failure payload", () => {
    const result = ipcFailure(new ValidationError("warehouseId invalid"));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual({
        code: "VALIDATION_ERROR",
        message: "warehouseId invalid",
      });
    }
  });
});
