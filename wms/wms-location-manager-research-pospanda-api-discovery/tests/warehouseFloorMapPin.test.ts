import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openMemoryDatabase, ValidationError, type SqliteDatabase } from "../src/db/index.js";
import { WarehouseMapPinService } from "../src/services/warehouseFloorMap/index.js";

describe("WarehouseMapPinService", () => {
  let db: SqliteDatabase;
  let service: WarehouseMapPinService;

  beforeEach(() => {
    db = openMemoryDatabase();
    service = new WarehouseMapPinService(db);
    WarehouseMapPinService.clearAllSessionsForTests();
  });

  afterEach(() => {
    WarehouseMapPinService.clearAllSessionsForTests();
    vi.useRealTimers();
  });

  it("reports not configured before a PIN is set", () => {
    expect(service.isPinConfigured()).toBe(false);
  });

  it("sets a PIN and stores only a salted hash, never the plaintext", () => {
    service.setPin("1234");
    expect(service.isPinConfigured()).toBe(true);

    const row = db
      .prepare(`SELECT value FROM app_settings WHERE key = 'warehouse_map_admin_pin_hash'`)
      .get() as { value: string };
    expect(row.value).not.toContain("1234");
    expect(row.value).toMatch(/^[0-9a-f]+:[0-9a-f]+$/);
  });

  it("rejects PIN formats that are not 4-8 digits", () => {
    expect(() => service.setPin("123")).toThrow(ValidationError);
    expect(() => service.setPin("123456789")).toThrow(ValidationError);
    expect(() => service.setPin("abcd")).toThrow(ValidationError);
    expect(() => service.setPin("12 34")).toThrow(ValidationError);
  });

  it("verifies a correct PIN and rejects an incorrect one", () => {
    service.setPin("4321");
    expect(service.verifyPin("4321")).toBe(true);
    expect(service.verifyPin("0000")).toBe(false);
  });

  it("throws when verifying before any PIN is configured", () => {
    expect(() => service.verifyPin("1234")).toThrow(ValidationError);
  });

  it("clears the PIN so isPinConfigured returns false again", () => {
    service.setPin("1234");
    service.clearPin();
    expect(service.isPinConfigured()).toBe(false);
  });

  it("rate-limits after 5 failures within 15 minutes", () => {
    service.setPin("1234");
    for (let i = 0; i < 5; i += 1) {
      expect(service.verifyPin("9999")).toBe(false);
    }
    expect(() => service.verifyPin("1234")).toThrow(ValidationError);
  });

  it("resets the failure counter after a successful verification", () => {
    service.setPin("1234");
    service.verifyPin("9999");
    service.verifyPin("9999");
    expect(service.verifyPin("1234")).toBe(true);
    // Failure counter should now be reset — 5 more wrong attempts should be allowed again.
    for (let i = 0; i < 4; i += 1) {
      expect(service.verifyPin("9999")).toBe(false);
    }
    expect(() => service.verifyPin("1234")).not.toThrow();
  });

  it("clears the rate limit once the 15-minute window has elapsed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    service.setPin("1234");
    for (let i = 0; i < 5; i += 1) {
      service.verifyPin("9999");
    }
    expect(() => service.verifyPin("1234")).toThrow(ValidationError);

    vi.setSystemTime(new Date("2026-01-01T00:16:00.000Z"));
    expect(() => service.verifyPin("1234")).not.toThrow();
    expect(service.verifyPin("1234")).toBe(true);
  });

  it("starts a session, verifies it, and ends it", () => {
    const session = service.startSession();
    expect(typeof session.token).toBe("string");
    expect(service.verifySession(session.token)).toBe(true);

    service.endSession(session.token);
    expect(service.verifySession(session.token)).toBe(false);
  });

  it("rejects an unknown or empty session token", () => {
    expect(service.verifySession("not-a-real-token")).toBe(false);
    expect(service.verifySession(null)).toBe(false);
    expect(service.verifySession(undefined)).toBe(false);
  });

  it("expires a session after the 30-minute timeout", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const session = service.startSession();
    expect(service.verifySession(session.token)).toBe(true);

    vi.setSystemTime(new Date("2026-01-01T00:31:00.000Z"));
    expect(service.verifySession(session.token)).toBe(false);
  });

  it("touchSession extends a valid session's expiry", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const session = service.startSession();

    vi.setSystemTime(new Date("2026-01-01T00:25:00.000Z"));
    expect(service.touchSession(session.token)).toBe(true);

    vi.setSystemTime(new Date("2026-01-01T00:50:00.000Z"));
    expect(service.verifySession(session.token)).toBe(true);
  });

  it("shares sessions across service instances created for separate IPC calls", () => {
    const session = service.startSession();
    const otherInstance = new WarehouseMapPinService(db);
    expect(otherInstance.verifySession(session.token)).toBe(true);
  });

  it("never logs the plaintext PIN", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    service.setPin("5678");
    service.verifyPin("5678");
    service.verifyPin("0000");
    const allCalls = [...spy.mock.calls, ...errorSpy.mock.calls].flat();
    for (const call of allCalls) {
      expect(String(call)).not.toContain("5678");
    }
    spy.mockRestore();
    errorSpy.mockRestore();
  });
});
