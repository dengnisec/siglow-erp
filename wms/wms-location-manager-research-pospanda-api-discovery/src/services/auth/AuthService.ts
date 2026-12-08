import { randomUUID } from "node:crypto";
import type { SqliteDatabase } from "../../db/connection.js";
import { NotFoundError, ValidationError } from "../../db/validation.js";
import { hashPassword, verifyPassword } from "./passwordHash.js";
import type {
  AuthSession,
  CreateUserInput,
  LoginResult,
  UpdateUserInput,
  WmsUser,
  WmsUserRole,
} from "./authTypes.js";

const SESSION_TIMEOUT_MS = 12 * 60 * 60 * 1000;
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{2,32}$/;

interface StoredSession {
  token: string;
  userId: number;
  expiresAt: number;
}

/** Process-scoped login sessions (desktop single-user workstation model). */
const sessions = new Map<string, StoredSession>();

function nowIso(): string {
  return new Date().toISOString();
}

function mapUser(row: Record<string, unknown>): WmsUser {
  return {
    id: Number(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    role: String(row.role) as WmsUserRole,
    isActive: Number(row.is_active) === 1,
    mustChangePassword: Number(row.must_change_password) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class AuthService {
  constructor(private readonly db: SqliteDatabase) {}

  static clearAllSessionsForTests(): void {
    sessions.clear();
  }

  login(username: string, password: string): LoginResult {
    const loginName = username.trim();
    if (!loginName || !password) {
      throw new ValidationError("AUTH_INVALID_CREDENTIALS");
    }
    const row = this.db
      .prepare(`SELECT * FROM wms_users WHERE username = ? COLLATE NOCASE`)
      .get(loginName) as Record<string, unknown> | undefined;
    if (!row || Number(row.is_active) !== 1) {
      throw new ValidationError("AUTH_INVALID_CREDENTIALS");
    }
    if (!verifyPassword(password, String(row.password_hash))) {
      throw new ValidationError("AUTH_INVALID_CREDENTIALS");
    }
    return this.startSession(mapUser(row));
  }

  logout(token: string | null | undefined): void {
    if (!token?.trim()) return;
    sessions.delete(token.trim());
  }

  session(token: string | null | undefined): AuthSession | null {
    if (!token?.trim()) return null;
    this.cleanupExpiredSessions();
    const stored = sessions.get(token.trim());
    if (!stored || Date.now() > stored.expiresAt) {
      sessions.delete(token.trim());
      return null;
    }
    const row = this.db
      .prepare(`SELECT * FROM wms_users WHERE id = ?`)
      .get(stored.userId) as Record<string, unknown> | undefined;
    if (!row || Number(row.is_active) !== 1) {
      sessions.delete(token.trim());
      return null;
    }
    return {
      token: stored.token,
      user: mapUser(row),
      expiresAt: stored.expiresAt,
    };
  }

  requireSession(token: string | null | undefined): AuthSession {
    const session = this.session(token);
    if (!session) throw new ValidationError("AUTH_SESSION_EXPIRED");
    return session;
  }

  requireSuperuser(token: string | null | undefined): AuthSession {
    const session = this.requireSession(token);
    if (session.user.role !== "superuser") {
      throw new ValidationError("AUTH_FORBIDDEN");
    }
    return session;
  }

  changePassword(
    token: string | null | undefined,
    currentPassword: string,
    newPassword: string,
  ): WmsUser {
    const session = this.requireSession(token);
    this.assertPasswordStrength(newPassword);
    const row = this.db
      .prepare(`SELECT * FROM wms_users WHERE id = ?`)
      .get(session.user.id) as Record<string, unknown>;
    if (!verifyPassword(currentPassword, String(row.password_hash))) {
      throw new ValidationError("AUTH_INVALID_CREDENTIALS");
    }
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE wms_users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?`,
      )
      .run(hashPassword(newPassword), ts, session.user.id);
    return this.getUserById(session.user.id)!;
  }

  listUsers(token: string | null | undefined): WmsUser[] {
    this.requireSuperuser(token);
    const rows = this.db
      .prepare(`SELECT * FROM wms_users ORDER BY username COLLATE NOCASE`)
      .all() as Array<Record<string, unknown>>;
    return rows.map(mapUser);
  }

  createUser(token: string | null | undefined, input: CreateUserInput): WmsUser {
    this.requireSuperuser(token);
    const username = input.username.trim();
    const displayName = input.displayName.trim();
    if (!USERNAME_PATTERN.test(username)) {
      throw new ValidationError("AUTH_INVALID_USERNAME");
    }
    if (!displayName) throw new ValidationError("AUTH_DISPLAY_NAME_REQUIRED");
    this.assertPasswordStrength(input.password);
    if (input.role !== "superuser" && input.role !== "operator") {
      throw new ValidationError("AUTH_INVALID_ROLE");
    }
    const ts = nowIso();
    try {
      const info = this.db
        .prepare(
          `INSERT INTO wms_users (
             username, password_hash, display_name, role, is_active, must_change_password, created_at, updated_at
           ) VALUES (?, ?, ?, ?, 1, 0, ?, ?)`,
        )
        .run(username, hashPassword(input.password), displayName, input.role, ts, ts);
      return this.getUserById(Number(info.lastInsertRowid))!;
    } catch (err) {
      if (String(err).includes("UNIQUE")) {
        throw new ValidationError("AUTH_USERNAME_EXISTS");
      }
      throw err;
    }
  }

  updateUser(token: string | null | undefined, input: UpdateUserInput): WmsUser {
    const session = this.requireSuperuser(token);
    const user = this.getUserById(input.userId);
    if (!user) throw new NotFoundError("AUTH_USER_NOT_FOUND");
    if (user.id === session.user.id && input.isActive === false) {
      throw new ValidationError("AUTH_CANNOT_DEACTIVATE_SELF");
    }
    const ts = nowIso();
    const displayName = input.displayName?.trim() ?? user.displayName;
    const role = input.role ?? user.role;
    const isActive = input.isActive ?? user.isActive;
    if (!displayName) throw new ValidationError("AUTH_DISPLAY_NAME_REQUIRED");
    if (role !== "superuser" && role !== "operator") {
      throw new ValidationError("AUTH_INVALID_ROLE");
    }
    let passwordHash: string | null = null;
    if (input.password != null && input.password !== "") {
      this.assertPasswordStrength(input.password);
      passwordHash = hashPassword(input.password);
    }
    if (passwordHash) {
      this.db
        .prepare(
          `UPDATE wms_users SET display_name = ?, role = ?, is_active = ?, password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?`,
        )
        .run(displayName, role, isActive ? 1 : 0, passwordHash, ts, user.id);
    } else {
      this.db
        .prepare(
          `UPDATE wms_users SET display_name = ?, role = ?, is_active = ?, updated_at = ? WHERE id = ?`,
        )
        .run(displayName, role, isActive ? 1 : 0, ts, user.id);
    }
    return this.getUserById(user.id)!;
  }

  permissionRole(user: WmsUser): "supervisor" | "operator" {
    return user.role === "superuser" ? "supervisor" : "operator";
  }

  actorLabel(user: WmsUser): string {
    return user.displayName.trim() || user.username;
  }

  private startSession(user: WmsUser): LoginResult {
    this.cleanupExpiredSessions();
    const token = randomUUID();
    const expiresAt = Date.now() + SESSION_TIMEOUT_MS;
    sessions.set(token, { token, userId: user.id, expiresAt });
    return { token, expiresAt, user };
  }

  private getUserById(id: number): WmsUser | null {
    const row = this.db.prepare(`SELECT * FROM wms_users WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapUser(row) : null;
  }

  private cleanupExpiredSessions(): void {
    const now = Date.now();
    for (const [token, session] of sessions) {
      if (now > session.expiresAt) sessions.delete(token);
    }
  }

  private assertPasswordStrength(password: string): void {
    if (typeof password !== "string" || password.length < 4 || password.length > 64) {
      throw new ValidationError("AUTH_WEAK_PASSWORD");
    }
  }
}
