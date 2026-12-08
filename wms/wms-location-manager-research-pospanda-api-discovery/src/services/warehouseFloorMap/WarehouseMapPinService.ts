import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import type { SqliteDatabase } from "../../db/connection.js";
import { ValidationError } from "../../db/validation.js";

const SETTINGS_PIN_HASH_KEY = "warehouse_map_admin_pin_hash";
const SETTINGS_FAIL_COUNT_KEY = "warehouse_map_admin_pin_fail_count";
const SETTINGS_FAIL_WINDOW_KEY = "warehouse_map_admin_pin_fail_window_started_at";

const MAX_FAILURES_PER_WINDOW = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const SESSION_TIMEOUT_MS = 30 * 60 * 1000;

const PIN_PATTERN = /^\d{4,8}$/;
const SCRYPT_KEY_LENGTH = 64;

interface EditSession {
  token: string;
  createdAt: number;
  expiresAt: number;
}

/**
 * In-memory edit sessions. Deliberately module-scoped (not a class field) so
 * every WarehouseMapPinService instance in this process — including the one
 * freshly constructed per IPC call — shares the same session table.
 * Sessions are never persisted; a main-process restart requires a new PIN
 * verification, which is the desired behavior for this admin gate.
 */
const editSessions = new Map<string, EditSession>();

function hashPin(pin: string, salt: Buffer): string {
  const derived = scryptSync(pin, salt, SCRYPT_KEY_LENGTH);
  return `${salt.toString("hex")}:${derived.toString("hex")}`;
}

function verifyPinHash(pin: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(":");
  if (!saltHex || !hashHex) return false;
  const salt = Buffer.from(saltHex, "hex");
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(pin, salt, expected.length);
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

/**
 * Stage 17.2: PIN-gated warehouse map editing.
 * The PIN is never stored, logged, or returned in plaintext — only a
 * salted scrypt hash lives in app_settings. Never pass raw pin values to
 * console/log statements in this file.
 */
export class WarehouseMapPinService {
  constructor(private readonly db: SqliteDatabase) {}

  isPinConfigured(): boolean {
    return this.getSetting(SETTINGS_PIN_HASH_KEY) !== null;
  }

  setPin(pin: string): void {
    this.assertValidPinFormat(pin);
    const salt = randomBytes(16);
    const hash = hashPin(pin, salt);
    this.putSetting(SETTINGS_PIN_HASH_KEY, hash);
    this.resetFailures();
  }

  clearPin(): void {
    this.db.prepare(`DELETE FROM app_settings WHERE key = ?`).run(SETTINGS_PIN_HASH_KEY);
    this.resetFailures();
  }

  verifyPin(pin: string): boolean {
    if (typeof pin !== "string") {
      throw new ValidationError("pin must be a string");
    }
    this.assertNotRateLimited();

    const stored = this.getSetting(SETTINGS_PIN_HASH_KEY);
    if (!stored) {
      throw new ValidationError("No PIN has been configured yet");
    }

    const ok = verifyPinHash(pin, stored);
    if (ok) {
      this.resetFailures();
    } else {
      this.recordFailure();
    }
    return ok;
  }

  /** Throws if the rate limit is currently exceeded (5 failures / 15 min). */
  assertNotRateLimited(): void {
    const { count, windowStartedAt } = this.readFailureState();
    const now = Date.now();
    if (windowStartedAt !== null && now - windowStartedAt < FAILURE_WINDOW_MS) {
      if (count >= MAX_FAILURES_PER_WINDOW) {
        throw new ValidationError(
          "Too many incorrect PIN attempts. Please try again later.",
        );
      }
    }
  }

  startSession(): { token: string; expiresAt: number } {
    this.cleanupExpiredSessions();
    const token = randomUUID();
    const createdAt = Date.now();
    const expiresAt = createdAt + SESSION_TIMEOUT_MS;
    editSessions.set(token, { token, createdAt, expiresAt });
    return { token, expiresAt };
  }

  verifySession(token: string | null | undefined): boolean {
    if (!token) return false;
    this.cleanupExpiredSessions();
    const session = editSessions.get(token);
    if (!session) return false;
    if (Date.now() > session.expiresAt) {
      editSessions.delete(token);
      return false;
    }
    return true;
  }

  /** Sliding expiry: extends a still-valid session by another timeout window. */
  touchSession(token: string): boolean {
    if (!this.verifySession(token)) return false;
    const session = editSessions.get(token)!;
    session.expiresAt = Date.now() + SESSION_TIMEOUT_MS;
    return true;
  }

  endSession(token: string): void {
    editSessions.delete(token);
  }

  /** Test-only helper to reset shared in-memory session state between test files. */
  static clearAllSessionsForTests(): void {
    editSessions.clear();
  }

  private cleanupExpiredSessions(): void {
    const now = Date.now();
    for (const [token, session] of editSessions) {
      if (now > session.expiresAt) {
        editSessions.delete(token);
      }
    }
  }

  private assertValidPinFormat(pin: string): void {
    if (typeof pin !== "string" || !PIN_PATTERN.test(pin)) {
      throw new ValidationError("PIN must be 4 to 8 digits");
    }
  }

  private readFailureState(): { count: number; windowStartedAt: number | null } {
    const countRaw = this.getSetting(SETTINGS_FAIL_COUNT_KEY);
    const windowRaw = this.getSetting(SETTINGS_FAIL_WINDOW_KEY);
    const count = countRaw ? Number(countRaw) : 0;
    const windowStartedAt = windowRaw ? Number(windowRaw) : null;
    return {
      count: Number.isFinite(count) ? count : 0,
      windowStartedAt: Number.isFinite(windowStartedAt) ? windowStartedAt : null,
    };
  }

  private recordFailure(): void {
    const now = Date.now();
    const { count, windowStartedAt } = this.readFailureState();
    if (windowStartedAt === null || now - windowStartedAt >= FAILURE_WINDOW_MS) {
      this.putSetting(SETTINGS_FAIL_COUNT_KEY, "1");
      this.putSetting(SETTINGS_FAIL_WINDOW_KEY, String(now));
      return;
    }
    this.putSetting(SETTINGS_FAIL_COUNT_KEY, String(count + 1));
  }

  private resetFailures(): void {
    this.db
      .prepare(`DELETE FROM app_settings WHERE key IN (?, ?)`)
      .run(SETTINGS_FAIL_COUNT_KEY, SETTINGS_FAIL_WINDOW_KEY);
  }

  private getSetting(key: string): string | null {
    const row = this.db
      .prepare(`SELECT value FROM app_settings WHERE key = ?`)
      .get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  private putSetting(key: string, value: string): void {
    const ts = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, ts);
  }
}
