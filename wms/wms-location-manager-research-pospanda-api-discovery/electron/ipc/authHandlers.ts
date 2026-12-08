import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { AuthDataPurgeService, AuthService } from "../../src/services/auth/index.js";
import type { DataPurgeDomain, WmsUserRole } from "../../src/services/auth/authTypes.js";

function authService(): AuthService {
  return new AuthService(getAppDatabase());
}

function purgeService(): AuthDataPurgeService {
  return new AuthDataPurgeService(getAppDatabase(), authService());
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("invalid auth payload");
  }
  return value as Record<string, unknown>;
}

function optionalToken(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string") throw new ValidationError("sessionToken must be a string");
  const trimmed = value.trim();
  return trimmed || null;
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ValidationError(`${name} is required`);
  }
  return value.trim();
}

export function registerAuthIpcHandlers(): void {
  ipcMain.handle(IpcChannels.AUTH_LOGIN, async (_event, payload) => {
    try {
      const body = object(payload);
      const result = authService().login(
        requiredString(body.username, "username"),
        requiredString(body.password, "password"),
      );
      return ipcSuccess(result);
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.AUTH_LOGOUT, async (_event, payload) => {
    try {
      const body = object(payload);
      authService().logout(optionalToken(body.sessionToken));
      return ipcSuccess({ ok: true });
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.AUTH_SESSION, async (_event, payload) => {
    try {
      const body = object(payload);
      const session = authService().session(optionalToken(body.sessionToken));
      return ipcSuccess(session);
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.AUTH_CHANGE_PASSWORD, async (_event, payload) => {
    try {
      const body = object(payload);
      const user = authService().changePassword(
        optionalToken(body.sessionToken),
        requiredString(body.currentPassword, "currentPassword"),
        requiredString(body.newPassword, "newPassword"),
      );
      return ipcSuccess(user);
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.AUTH_USERS_LIST, async (_event, payload) => {
    try {
      const body = object(payload);
      const users = authService().listUsers(optionalToken(body.sessionToken));
      return ipcSuccess(users);
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.AUTH_USERS_CREATE, async (_event, payload) => {
    try {
      const body = object(payload);
      const role = requiredString(body.role, "role") as WmsUserRole;
      const user = authService().createUser(optionalToken(body.sessionToken), {
        username: requiredString(body.username, "username"),
        password: requiredString(body.password, "password"),
        displayName: requiredString(body.displayName, "displayName"),
        role,
      });
      return ipcSuccess(user);
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.AUTH_USERS_UPDATE, async (_event, payload) => {
    try {
      const body = object(payload);
      const userId = Number(body.userId);
      if (!Number.isInteger(userId) || userId < 1) {
        throw new ValidationError("userId must be a positive integer");
      }
      const updates: import("../../src/services/auth/authTypes.js").UpdateUserInput = { userId };
      if (typeof body.displayName === "string") updates.displayName = body.displayName;
      if (body.role === "superuser" || body.role === "operator") updates.role = body.role;
      if (typeof body.isActive === "boolean") updates.isActive = body.isActive;
      if (typeof body.password === "string") updates.password = body.password;
      const user = authService().updateUser(optionalToken(body.sessionToken), updates);
      return ipcSuccess(user);
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.AUTH_PURGE_DOMAINS_LIST, async (_event, payload) => {
    try {
      object(payload);
      authService().requireSuperuser(optionalToken((payload as Record<string, unknown>).sessionToken));
      return ipcSuccess(purgeService().listDomains());
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.AUTH_PURGE_EXECUTE, async (_event, payload) => {
    try {
      const body = object(payload);
      const domains = Array.isArray(body.domains)
        ? body.domains.filter((d): d is DataPurgeDomain => typeof d === "string")
        : [];
      const result = purgeService().purge(optionalToken(body.sessionToken), domains);
      return ipcSuccess(result);
    } catch (err) {
      return ipcFailure(err);
    }
  });
}
