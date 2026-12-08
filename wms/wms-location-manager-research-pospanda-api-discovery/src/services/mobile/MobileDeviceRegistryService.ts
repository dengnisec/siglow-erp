import type { SqliteDatabase } from "../../db/connection.js";

export const MOBILE_MIN_SUPPORTED_APP_VERSION = "0.1.0";
export const MOBILE_RECOMMENDED_APP_VERSION = "1.0.0-rc.2";
export const MOBILE_LATEST_APP_VERSION = "1.0.0-rc.2";

export type MobileDeviceStatus =
  | "ACTIVE"
  | "DISABLED"
  | "OUTDATED"
  | "NEEDS_ATTENTION"
  | "UNREGISTERED";

export interface MobileDeviceRow {
  id: number;
  device_id: string;
  device_name: string | null;
  last_app_version: string | null;
  last_android_version: string | null;
  last_seen_at: string | null;
  last_catalog_version: string | null;
  last_upload_at: string | null;
  current_assignment_id: number | null;
  token_ok: number | null;
  status: MobileDeviceStatus | string;
  notes: string | null;
  allow_use: number;
  created_at: string;
  updated_at: string;
}

export interface MobileDeviceAuditRow {
  id: number;
  device_id: string;
  action: string;
  operator_name: string | null;
  note: string | null;
  created_at: string;
}

export interface DevicePingInput {
  deviceId: string;
  appVersion?: string | null;
  androidVersion?: string | null;
  catalogVersion?: string | null;
  deviceName?: string | null;
  tokenOk?: boolean | null;
}

export interface DeviceUploadInput {
  deviceId: string;
  appVersion?: string | null;
  androidVersion?: string | null;
  catalogVersion?: string | null;
  assignmentId?: number | null;
}

/** Compare dotted semver-like strings (major.minor.patch[+build]). Returns -1/0/1. */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string): number[] => {
    const core = v.trim().replace(/^v/i, "").split("+")[0]!.split("-")[0]!;
    const parts = core.split(".").map((p) => {
      const n = Number.parseInt(p, 10);
      return Number.isFinite(n) ? n : 0;
    });
    while (parts.length < 3) parts.push(0);
    return parts.slice(0, 3);
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i]! < pb[i]!) return -1;
    if (pa[i]! > pb[i]!) return 1;
  }
  return 0;
}

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Stage 16.6 PDA device registry (not MDM): soft registration on ping/upload.
 */
export class MobileDeviceRegistryService {
  constructor(private readonly db: SqliteDatabase) {}

  getByDeviceId(deviceId: string): MobileDeviceRow | null {
    const id = deviceId.trim();
    if (!id) return null;
    return (
      (this.db
        .prepare(`SELECT * FROM mobile_devices WHERE device_id = ?`)
        .get(id) as MobileDeviceRow | undefined) ?? null
    );
  }

  isAllowed(deviceId: string): boolean {
    const row = this.getByDeviceId(deviceId);
    if (!row) return true; // unknown: allow until soft-registered / admin disables
    return Number(row.allow_use) === 1 && row.status !== "DISABLED";
  }

  listDevices(): MobileDeviceRow[] {
    return this.db
      .prepare(
        `SELECT * FROM mobile_devices
         ORDER BY CASE WHEN last_seen_at IS NULL THEN 1 ELSE 0 END,
                  last_seen_at DESC, id DESC`,
      )
      .all() as MobileDeviceRow[];
  }

  listAudit(deviceId?: string, limit = 100): MobileDeviceAuditRow[] {
    if (deviceId?.trim()) {
      return this.db
        .prepare(
          `SELECT * FROM mobile_device_audit
           WHERE device_id = ?
           ORDER BY id DESC LIMIT ?`,
        )
        .all(deviceId.trim(), limit) as MobileDeviceAuditRow[];
    }
    return this.db
      .prepare(
        `SELECT * FROM mobile_device_audit ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as MobileDeviceAuditRow[];
  }

  upsertOnPing(input: DevicePingInput): MobileDeviceRow {
    const deviceId = input.deviceId.trim();
    if (!deviceId) {
      throw new Error("deviceId required");
    }
    const ts = nowIso();
    const existing = this.getByDeviceId(deviceId);
    const appVersion = input.appVersion?.trim() || null;
    const androidVersion = input.androidVersion?.trim() || null;
    const catalogVersion = input.catalogVersion?.trim() || null;
    const deviceName = input.deviceName?.trim() || null;
    const tokenOk =
      typeof input.tokenOk === "boolean" ? (input.tokenOk ? 1 : 0) : null;

    let status: MobileDeviceStatus;
    if (existing?.status === "DISABLED" || Number(existing?.allow_use) === 0) {
      status = "DISABLED";
    } else if (!appVersion) {
      status = existing?.status === "ACTIVE" ? "ACTIVE" : "UNREGISTERED";
    } else if (
      compareSemver(appVersion, MOBILE_RECOMMENDED_APP_VERSION) < 0
    ) {
      status = "OUTDATED";
    } else {
      status = "ACTIVE";
    }

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO mobile_devices (
             device_id, device_name, last_app_version, last_android_version,
             last_seen_at, last_catalog_version, last_upload_at,
             current_assignment_id, token_ok, status, notes, allow_use,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, 1, ?, ?)`,
        )
        .run(
          deviceId,
          deviceName,
          appVersion,
          androidVersion,
          ts,
          catalogVersion,
          tokenOk,
          status,
          ts,
          ts,
        );
      this.writeAudit(deviceId, "REGISTER", null, "auto on ping");
    } else {
      const allowUse = status === "DISABLED" ? 0 : Number(existing.allow_use);
      this.db
        .prepare(
          `UPDATE mobile_devices SET
             device_name = COALESCE(?, device_name),
             last_app_version = COALESCE(?, last_app_version),
             last_android_version = COALESCE(?, last_android_version),
             last_seen_at = ?,
             last_catalog_version = COALESCE(?, last_catalog_version),
             token_ok = COALESCE(?, token_ok),
             status = ?,
             allow_use = ?,
             updated_at = ?
           WHERE device_id = ?`,
        )
        .run(
          deviceName,
          appVersion,
          androidVersion,
          ts,
          catalogVersion,
          tokenOk,
          status,
          allowUse,
          ts,
          deviceId,
        );
      if (existing.status !== status) {
        this.writeAudit(
          deviceId,
          "STATUS_CHANGE",
          null,
          `${existing.status} → ${status} (ping)`,
        );
      }
    }
    return this.getByDeviceId(deviceId)!;
  }

  upsertOnUpload(input: DeviceUploadInput): MobileDeviceRow {
    const deviceId = input.deviceId.trim();
    if (!deviceId) {
      throw new Error("deviceId required");
    }
    const ts = nowIso();
    const existing = this.getByDeviceId(deviceId);
    if (!existing) {
      const pingInput: DevicePingInput = {
        deviceId,
        tokenOk: true,
      };
      if (input.appVersion != null) pingInput.appVersion = input.appVersion;
      if (input.androidVersion != null) {
        pingInput.androidVersion = input.androidVersion;
      }
      if (input.catalogVersion != null) {
        pingInput.catalogVersion = input.catalogVersion;
      }
      this.upsertOnPing(pingInput);
    }
    const appVersion = input.appVersion?.trim() || null;
    const androidVersion = input.androidVersion?.trim() || null;
    const catalogVersion = input.catalogVersion?.trim() || null;
    const assignmentId =
      typeof input.assignmentId === "number" &&
      Number.isFinite(input.assignmentId)
        ? input.assignmentId
        : null;

    const row = this.getByDeviceId(deviceId)!;
    let status = row.status as MobileDeviceStatus;
    if (status !== "DISABLED" && Number(row.allow_use) !== 0) {
      if (
        appVersion &&
        compareSemver(appVersion, MOBILE_RECOMMENDED_APP_VERSION) < 0
      ) {
        status = "OUTDATED";
      } else if (appVersion) {
        status = status === "UNREGISTERED" ? "ACTIVE" : status;
        if (status === "OUTDATED") status = "ACTIVE";
      }
    } else {
      status = "DISABLED";
    }

    this.db
      .prepare(
        `UPDATE mobile_devices SET
           last_app_version = COALESCE(?, last_app_version),
           last_android_version = COALESCE(?, last_android_version),
           last_catalog_version = COALESCE(?, last_catalog_version),
           last_seen_at = ?,
           last_upload_at = ?,
           current_assignment_id = COALESCE(?, current_assignment_id),
           token_ok = 1,
           status = ?,
           updated_at = ?
         WHERE device_id = ?`,
      )
      .run(
        appVersion,
        androidVersion,
        catalogVersion,
        ts,
        ts,
        assignmentId,
        status,
        ts,
        deviceId,
      );
    return this.getByDeviceId(deviceId)!;
  }

  setStatus(
    deviceId: string,
    action: "disable" | "enable",
    opts?: { operatorName?: string | null; note?: string | null },
  ): MobileDeviceRow {
    const id = deviceId.trim();
    const existing = this.getByDeviceId(id);
    if (!existing) {
      throw new Error(`device not found: ${id}`);
    }
    const ts = nowIso();
    const status: MobileDeviceStatus =
      action === "disable" ? "DISABLED" : "ACTIVE";
    const allowUse = action === "disable" ? 0 : 1;
    this.db
      .prepare(
        `UPDATE mobile_devices SET
           status = ?, allow_use = ?, updated_at = ?
         WHERE device_id = ?`,
      )
      .run(status, allowUse, ts, id);
    this.writeAudit(
      id,
      action === "disable" ? "DISABLE" : "ENABLE",
      opts?.operatorName ?? null,
      opts?.note ?? null,
    );
    return this.getByDeviceId(id)!;
  }

  buildPingExtras(device: MobileDeviceRow | null): {
    minimumSupportedAppVersion: string;
    recommendedAppVersion: string;
    latestAppVersion: string;
    deviceStatus: MobileDeviceStatus | string;
    warnings: Array<{ code: string; message: string }>;
  } {
    const warnings: Array<{ code: string; message: string }> = [];
    const deviceStatus = device?.status ?? "UNREGISTERED";
    if (deviceStatus === "DISABLED") {
      warnings.push({
        code: "DEVICE_DISABLED",
        message: "设备已被管理员禁用",
      });
    }
    if (
      device?.last_app_version &&
      compareSemver(device.last_app_version, MOBILE_RECOMMENDED_APP_VERSION) <
        0
    ) {
      warnings.push({
        code: "APP_VERSION_OUTDATED",
        message: `建议升级到 ${MOBILE_RECOMMENDED_APP_VERSION} 或更高版本`,
      });
    }
    return {
      minimumSupportedAppVersion: MOBILE_MIN_SUPPORTED_APP_VERSION,
      recommendedAppVersion: MOBILE_RECOMMENDED_APP_VERSION,
      latestAppVersion: MOBILE_LATEST_APP_VERSION,
      deviceStatus,
      warnings,
    };
  }

  private writeAudit(
    deviceId: string,
    action: string,
    operatorName: string | null,
    note: string | null,
  ): void {
    this.db
      .prepare(
        `INSERT INTO mobile_device_audit (device_id, action, operator_name, note, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(deviceId, action, operatorName, note, nowIso());
  }
}
