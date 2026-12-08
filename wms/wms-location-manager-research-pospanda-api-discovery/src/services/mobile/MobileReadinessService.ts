import type { SqliteDatabase } from "../../db/connection.js";
import { MobileCatalogService } from "./MobileCatalogService.js";
import { MobileSettingsService } from "./MobileSettingsService.js";
import { getMobileHttpServer } from "./MobileHttpServer.js";

export type ReadinessLevel = "ok" | "warn" | "block";

export interface ReadinessCheck {
  id: string;
  level: ReadinessLevel;
  detail?: string | number | null;
}

export interface MobileReadinessReport {
  overall: ReadinessLevel;
  enabled: boolean;
  running: boolean;
  listenHost: string;
  port: number;
  tokenConfigured: boolean;
  tokenLength: number;
  tokenStrength: ReadinessLevel;
  requireToken: boolean;
  catalogVersion: string;
  catalogProductCount: number;
  catalogBarcodeCount: number;
  catalogLocationCount: number;
  catalogLastMutationAt: string | null;
  openConflictsCount: number;
  incompleteAssignmentsCount: number;
  checks: ReadinessCheck[];
  mobileTablesPresent: string[];
  firewallHintPort: number;
}

const MOBILE_TABLES = [
  "mobile_count_uploads",
  "mobile_count_upload_items",
  "mobile_count_upload_transactions",
  "mobile_barcode_resolutions",
  "catalog_tombstones",
  "catalog_sync_meta",
  "mobile_count_jobs",
  "mobile_count_job_assignments",
  "mobile_count_job_uploads",
  "mobile_assignment_claim_audit",
  "mobile_count_conflicts",
  "mobile_count_conflict_audit",
  "mobile_devices",
  "mobile_device_audit",
] as const;

function worst(a: ReadinessLevel, b: ReadinessLevel): ReadinessLevel {
  const rank: Record<ReadinessLevel, number> = { ok: 0, warn: 1, block: 2 };
  return rank[a] >= rank[b] ? a : b;
}

export class MobileReadinessService {
  constructor(private readonly db: SqliteDatabase) {}

  getReport(): MobileReadinessReport {
    const settings = new MobileSettingsService(this.db).load();
    const status = getMobileHttpServer(this.db).getStatus();
    const catalog = new MobileCatalogService(this.db).getManifest();
    const lastMutation = this.readCatalogLastMutation();
    const openConflictsCount = this.countOpenConflicts();
    const incompleteAssignmentsCount = this.countIncompleteAssignments();
    const mobileTablesPresent = this.listPresentMobileTables();
    const tokenLength = settings.apiToken?.trim().length ?? 0;
    const tokenConfigured = tokenLength > 0 || status.tokenConfigured;

    let tokenStrength: ReadinessLevel = "ok";
    if (tokenLength === 0) {
      tokenStrength =
        settings.listenHost === "0.0.0.0" || status.listenHost === "0.0.0.0"
          ? "block"
          : "warn";
    } else if (tokenLength < 16) {
      tokenStrength = "warn";
    }

    const checks: ReadinessCheck[] = [];

    if (!settings.enabled) {
      checks.push({ id: "service_disabled", level: "warn" });
    } else if (!status.running) {
      checks.push({
        id: "service_not_running",
        level: "block",
        detail: status.lastError,
      });
    } else {
      checks.push({ id: "service_running", level: "ok" });
    }

    if (settings.listenHost === "127.0.0.1") {
      checks.push({ id: "listen_localhost", level: "warn" });
    } else {
      checks.push({
        id: "listen_lan",
        level: "ok",
        detail: `${settings.listenHost}:${settings.port}`,
      });
    }

    checks.push({
      id: "token_strength",
      level: tokenStrength,
      detail: tokenLength,
    });

    if (settings.requireToken && tokenLength === 0) {
      checks.push({ id: "require_token_empty", level: "block" });
    }

    if (!settings.defaultWarehouseId) {
      checks.push({ id: "no_default_warehouse", level: "warn" });
    } else {
      checks.push({
        id: "default_warehouse",
        level: "ok",
        detail: settings.defaultWarehouseId,
      });
    }

    checks.push({
      id: "catalog",
      level: catalog.productCount > 0 ? "ok" : "warn",
      detail: catalog.catalogVersion,
    });

    checks.push({
      id: "open_conflicts",
      level: openConflictsCount > 0 ? "block" : "ok",
      detail: openConflictsCount,
    });

    checks.push({
      id: "incomplete_assignments",
      level: incompleteAssignmentsCount > 0 ? "warn" : "ok",
      detail: incompleteAssignmentsCount,
    });

    checks.push({
      id: "firewall_hint",
      level: "warn",
      detail: settings.port,
    });

    let overall: ReadinessLevel = "ok";
    for (const c of checks) {
      if (c.id === "firewall_hint") continue; // hint only, never drives overall
      overall = worst(overall, c.level);
    }

    return {
      overall,
      enabled: settings.enabled,
      running: status.running,
      listenHost: settings.listenHost,
      port: settings.port,
      tokenConfigured,
      tokenLength,
      tokenStrength,
      requireToken: settings.requireToken,
      catalogVersion: catalog.catalogVersion,
      catalogProductCount: catalog.productCount,
      catalogBarcodeCount: catalog.barcodeCount,
      catalogLocationCount: catalog.locationCount,
      catalogLastMutationAt: lastMutation,
      openConflictsCount,
      incompleteAssignmentsCount,
      checks,
      mobileTablesPresent,
      firewallHintPort: settings.port,
    };
  }

  private readCatalogLastMutation(): string | null {
    try {
      const row = this.db
        .prepare(
          `SELECT value FROM catalog_sync_meta WHERE key = 'last_mutation_at'`,
        )
        .get() as { value: string } | undefined;
      return row?.value ?? null;
    } catch {
      return null;
    }
  }

  private countOpenConflicts(): number {
    try {
      const row = this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM mobile_count_conflicts WHERE status = 'OPEN'`,
        )
        .get() as { c: number };
      return Number(row?.c ?? 0);
    } catch {
      return 0;
    }
  }

  private countIncompleteAssignments(): number {
    try {
      const row = this.db
        .prepare(
          `SELECT COUNT(*) AS c FROM mobile_count_job_assignments
           WHERE status NOT IN ('UPLOADED', 'CANCELLED')`,
        )
        .get() as { c: number };
      return Number(row?.c ?? 0);
    } catch {
      return 0;
    }
  }

  private listPresentMobileTables(): string[] {
    const present: string[] = [];
    for (const name of MOBILE_TABLES) {
      try {
        const row = this.db
          .prepare(
            `SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`,
          )
          .get(name) as { ok: number } | undefined;
        if (row) present.push(name);
      } catch {
        // ignore
      }
    }
    return present;
  }
}

export { MOBILE_TABLES };
