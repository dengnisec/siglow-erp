import http from "node:http";
import { networkInterfaces } from "node:os";
import { randomUUID } from "node:crypto";
import type { SqliteDatabase } from "../../db/connection.js";
import { MobileCatalogService } from "./MobileCatalogService.js";
import { MobileCountJobService } from "./MobileCountJobService.js";
import { MobileCountUploadService } from "./MobileCountUploadService.js";
import { MobileDeviceRegistryService } from "./MobileDeviceRegistryService.js";
import { MobileLocationSyncService } from "./MobileLocationSyncService.js";
import { MobilePickingService } from "./MobilePickingService.js";
import { ErpCloudSyncService } from "./ErpCloudSyncService.js";
import {
  headerValue,
  MobileSettingsService,
} from "./MobileSettingsService.js";
import { MobileApiError, type MobileApiSettings } from "./mobileTypes.js";
import { PutawayPdaService, buildPutawayPdaPageHtml } from "../putaway/PutawayPdaService.js";
import { readFileSync } from "node:fs";
import path from "node:path";

function appVersion(): string {
  try {
    // Dynamically import only works async; use optional global from Electron when present.
    const electronApp = (
      globalThis as { __wmsElectronAppVersion__?: string }
    ).__wmsElectronAppVersion__;
    if (electronApp) return electronApp;
  } catch {
    // ignore
  }
  try {
    const pkgPath = path.resolve(process.cwd(), "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version ?? "0.1.0";
  } catch {
    return "0.1.0";
  }
}

export function listLanIPv4Addresses(): string[] {
  const nets = networkInterfaces();
  const result: string[] = [];
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === "IPv4" && !entry.internal) {
        result.push(entry.address);
      }
    }
  }
  return result;
}

export interface MobileServerStatus {
  running: boolean;
  enabled: boolean;
  listenHost: string;
  port: number;
  lanAddresses: string[];
  serverUrls: string[];
  tokenConfigured: boolean;
  requireToken: boolean;
  lastError: string | null;
  version: string;
}

export class MobileHttpServer {
  private server: http.Server | null = null;
  private settings: MobileApiSettings;
  private lastError: string | null = null;
  private readonly db: SqliteDatabase;
  private readonly settingsService: MobileSettingsService;
  private readonly uploadService: MobileCountUploadService;
  private readonly catalogService: MobileCatalogService;
  private readonly locationSyncService: MobileLocationSyncService;
  private readonly jobService: MobileCountJobService;
  private readonly deviceRegistry: MobileDeviceRegistryService;
  private readonly pickingService: MobilePickingService;
  private readonly erpCloudSync: ErpCloudSyncService;
  private cloudSyncTimer: NodeJS.Timeout | null = null;
  private readonly version = appVersion();

  constructor(_db: SqliteDatabase) {
    this.db = _db;
    this.settingsService = new MobileSettingsService(_db);
    this.uploadService = new MobileCountUploadService(_db);
    this.catalogService = new MobileCatalogService(_db);
    this.locationSyncService = new MobileLocationSyncService(_db);
    this.jobService = new MobileCountJobService(_db);
    this.deviceRegistry = new MobileDeviceRegistryService(_db);
    this.pickingService = new MobilePickingService(_db);
    this.erpCloudSync = new ErpCloudSyncService(_db);
    this.settings = this.settingsService.load();
  }

  getStatus(): MobileServerStatus {
    const lan = listLanIPv4Addresses();
    const urls =
      this.settings.listenHost === "0.0.0.0"
        ? [
            `http://127.0.0.1:${this.settings.port}`,
            ...lan.map((ip) => `http://${ip}:${this.settings.port}`),
          ]
        : [`http://${this.settings.listenHost}:${this.settings.port}`];
    return {
      running: this.server !== null && this.server.listening,
      enabled: this.settings.enabled,
      listenHost: this.settings.listenHost,
      port: this.settings.port,
      lanAddresses: lan,
      serverUrls: urls,
      tokenConfigured: Boolean(this.settings.apiToken.trim()),
      requireToken: this.settings.requireToken,
      lastError: this.lastError,
      version: this.version,
    };
  }

  async applySettings(next: MobileApiSettings): Promise<MobileServerStatus> {
    this.settings = this.settingsService.save(next);
    await this.restart();
    return this.getStatus();
  }

  async startIfEnabled(): Promise<MobileServerStatus> {
    this.settings = this.settingsService.load();
    if (this.settings.enabled) {
      await this.start();
    }
    return this.getStatus();
  }

  async restart(): Promise<void> {
    await this.stop();
    this.settings = this.settingsService.load();
    if (this.settings.enabled) {
      await this.start();
    }
  }

  async start(): Promise<void> {
    if (this.server) return;
    this.lastError = null;
    const server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", (err: NodeJS.ErrnoException) => {
        this.lastError =
          err.code === "EADDRINUSE"
            ? `端口 ${this.settings.port} 已被占用`
            : err.message;
        this.server = null;
        reject(err);
      });
      server.listen(this.settings.port, this.settings.listenHost, () => {
        this.server = server;
          void this.erpCloudSync.syncPending();
          this.cloudSyncTimer = setInterval(() => {
            void this.erpCloudSync.syncPending();
          }, 30_000);
        console.log(
          `[mobile-api] listening on ${this.settings.listenHost}:${this.settings.port}`,
        );
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (this.cloudSyncTimer) clearInterval(this.cloudSyncTimer);
    this.cloudSyncTimer = null;
    const server = this.server;
    this.server = null;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }

  private requireAuth(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    requestId: string,
    logLabel: string,
    url?: URL,
  ): boolean {
    const token =
      this.settingsService.extractTokenFromHeaders(
        req.headers as Record<string, string | string[] | undefined>,
      ) ??
      url?.searchParams.get("token") ??
      url?.searchParams.get("apiToken");
    if (!this.settingsService.verifyToken(this.settings, token)) {
      console.warn(`[mobile-api] ${logLabel} unauthorized`);
      this.sendError(res, 401, {
        ok: false,
        code: "UNAUTHORIZED",
        message: "API Token 无效",
        requestId,
      });
      return false;
    }
    return true;
  }

  private async handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const requestId = `REQ-${randomUUID().slice(0, 8).toUpperCase()}`;
    res.setHeader("X-Request-Id", requestId);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-API-Token, X-Device-ID, Idempotency-Key",
    );
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      this.settings = this.settingsService.load();
      if (!this.settings.enabled) {
        this.sendError(res, 503, {
          ok: false,
          code: "UNAUTHORIZED",
          message: "移动端服务未启用",
          requestId,
        });
        return;
      }

      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      const pathName = url.pathname.replace(/\/+$/, "") || "/";

      if (req.method === "GET" && pathName === "/api/mobile/ping") {
        if (!this.requireAuth(req, res, requestId, "ping")) return;
        const now = new Date();
        const headers = req.headers as Record<
          string,
          string | string[] | undefined
        >;
        const deviceId = (
          url.searchParams.get("deviceId") ??
          headerValue(headers, "x-device-id") ??
          ""
        ).trim();
        const appVersionParam =
          url.searchParams.get("appVersion") ??
          url.searchParams.get("clientVersion");
        const androidVersion = url.searchParams.get("androidVersion");
        const catalogVersion = url.searchParams.get("catalogVersion");
        let device = null;
        if (deviceId) {
          device = this.deviceRegistry.upsertOnPing({
            deviceId,
            appVersion: appVersionParam,
            androidVersion,
            catalogVersion,
            tokenOk: true,
          });
        }
        const extras = this.deviceRegistry.buildPingExtras(device);
        this.sendJson(res, 200, {
          ok: true,
          server: "SIGLOW-WMS",
          version: this.version,
          apiVersion: "1",
          serverTime: now.toISOString(),
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          features: {
            quickCountUpload: true,
            catalogSync: true,
            locationSync: true,
            locationLabelPrint: true,
            configQr: true,
            mobileJobs: true,
            transactionUpload: true,
            productLookup: true,
            putawayScan: true,
            pdaPicking: true,
          },
          ...extras,
        });
        return;
      }

      if (req.method === "GET" && pathName === "/api/mobile/locations/manifest") {
        if (!this.requireAuth(req, res, requestId, "locations-manifest")) return;
        const warehouseRaw = url.searchParams.get("warehouseId");
        const warehouseId = warehouseRaw ? Number(warehouseRaw) : null;
        this.sendJson(
          res,
          200,
          this.locationSyncService.getManifest({
            warehouseId:
              warehouseId != null && Number.isFinite(warehouseId)
                ? warehouseId
                : null,
          }),
        );
        return;
      }

      if (req.method === "GET" && pathName === "/api/mobile/locations") {
        if (!this.requireAuth(req, res, requestId, "locations-list")) return;
        const warehouseRaw = url.searchParams.get("warehouseId");
        const warehouseId = warehouseRaw ? Number(warehouseRaw) : null;
        const limitRaw = url.searchParams.get("limit");
        const listArgs: {
          warehouseId?: number | null;
          cursor?: string | null;
          limit?: number;
        } = {
          warehouseId:
            warehouseId != null && Number.isFinite(warehouseId)
              ? warehouseId
              : null,
          cursor: url.searchParams.get("cursor"),
        };
        if (limitRaw) {
          const limit = Number(limitRaw);
          if (Number.isFinite(limit)) listArgs.limit = limit;
        }
        this.sendJson(res, 200, this.locationSyncService.listLocations(listArgs));
        return;
      }

      if (req.method === "GET" && pathName === "/api/mobile/catalog/manifest") {
        if (!this.requireAuth(req, res, requestId, "catalog-manifest")) return;
        const clientVersion =
          url.searchParams.get("clientVersion") ??
          url.searchParams.get("since") ??
          null;
        this.sendJson(res, 200, this.catalogService.getManifest({ clientVersion }));
        return;
      }

      if (req.method === "GET" && pathName === "/api/mobile/catalog/products") {
        if (!this.requireAuth(req, res, requestId, "catalog-products")) return;
        const modeParam = url.searchParams.get("mode");
        const listArgs: {
          mode?: "full" | "incremental";
          since?: string | null;
          cursor?: string | null;
          limit?: number;
        } = {
          since: url.searchParams.get("since"),
          cursor: url.searchParams.get("cursor"),
        };
        if (modeParam === "incremental" || modeParam === "full") {
          listArgs.mode = modeParam;
        }
        const limitRaw = url.searchParams.get("limit");
        if (limitRaw) {
          const limit = Number(limitRaw);
          if (Number.isFinite(limit)) listArgs.limit = limit;
        }
        this.sendJson(res, 200, this.catalogService.listProducts(listArgs));
        return;
      }

      if (req.method === "GET" && pathName === "/pda/putaway") {
        const warehouseRaw = url.searchParams.get("warehouseId");
        const warehouseId = warehouseRaw ? Number(warehouseRaw) : this.settings.defaultWarehouseId;
        this.sendHtml(
          res,
          buildPutawayPdaPageHtml({
            warehouseId:
              warehouseId != null && Number.isFinite(warehouseId) ? warehouseId : null,
            token: url.searchParams.get("token") ?? url.searchParams.get("apiToken"),
          }),
        );
        return;
      }

      if (req.method === "GET" && pathName === "/api/mobile/putaway/lookup") {
        if (!this.requireAuth(req, res, requestId, "putaway-lookup", url)) return;
        const q = (url.searchParams.get("q") ?? url.searchParams.get("scan") ?? "").trim();
        const warehouseRaw = url.searchParams.get("warehouseId");
        const warehouseId = warehouseRaw ? Number(warehouseRaw) : this.settings.defaultWarehouseId;
        const pda = new PutawayPdaService(this.db);
        this.sendJson(
          res,
          200,
          pda.lookup(
            q,
            warehouseId != null && Number.isFinite(warehouseId) ? warehouseId : null,
          ),
        );
        return;
      }

      if (req.method === "GET" && pathName === "/api/mobile/putaway/assignments") {
        if (!this.requireAuth(req, res, requestId, "putaway-assignments", url)) return;
        const warehouseRaw = url.searchParams.get("warehouseId");
        const warehouseId = warehouseRaw ? Number(warehouseRaw) : this.settings.defaultWarehouseId;
        if (warehouseId == null || !Number.isFinite(warehouseId)) {
          throw new MobileApiError("VALIDATION_ERROR", "缺少 warehouseId", 400);
        }
        const pda = new PutawayPdaService(this.db);
        this.sendJson(res, 200, { items: pda.list(warehouseId) });
        return;
      }

      if (req.method === "GET" && pathName === "/api/mobile/count-jobs") {
        if (!this.requireAuth(req, res, requestId, "count-jobs")) return;
        const deviceFromQuery = url.searchParams.get("deviceId");
        const deviceFromHeader = headerValue(
          req.headers as Record<string, string | string[] | undefined>,
          "x-device-id",
        );
        const deviceId = (deviceFromQuery ?? deviceFromHeader ?? "").trim();
        if (!deviceId) {
          throw new MobileApiError(
            "VALIDATION_ERROR",
            "缺少 deviceId",
            400,
            [{ field: "deviceId", message: "必填" }],
          );
        }
        const jobArgs: {
          deviceId: string;
          status?: string | null;
          cursor?: string | null;
          limit?: number;
        } = {
          deviceId,
          status: url.searchParams.get("status"),
          cursor: url.searchParams.get("cursor"),
        };
        const jobLimitRaw = url.searchParams.get("limit");
        if (jobLimitRaw) {
          const limit = Number(jobLimitRaw);
          if (Number.isFinite(limit)) jobArgs.limit = limit;
        }
        this.sendJson(res, 200, this.jobService.listJobsForDevice(jobArgs));
        return;
      }

      {
        const claimMatch = pathName.match(
          /^\/api\/mobile\/count-jobs\/([^/]+)\/assignments\/([^/]+)\/claim$/,
        );
        if (req.method === "POST" && claimMatch) {
          if (!this.requireAuth(req, res, requestId, "claim")) return;
          const jobUuid = decodeURIComponent(claimMatch[1]!);
          const assignmentUuid = decodeURIComponent(claimMatch[2]!);
          const bodyBuf = await this.readBody(req, this.settings.maxBodyBytes);
          let parsed: unknown;
          try {
            parsed = JSON.parse(bodyBuf.toString("utf8"));
          } catch {
            throw new MobileApiError(
              "VALIDATION_ERROR",
              "请求体不是有效 JSON",
              400,
            );
          }
          const o =
            parsed && typeof parsed === "object" && !Array.isArray(parsed)
              ? (parsed as Record<string, unknown>)
              : {};
          const deviceFromBody =
            typeof o.deviceId === "string" ? o.deviceId : null;
          const deviceFromHeader = headerValue(
            req.headers as Record<string, string | string[] | undefined>,
            "x-device-id",
          );
          const claimDeviceId = (deviceFromBody ?? deviceFromHeader ?? "").trim();
          console.log(
            `[mobile-api] claim start requestId=${requestId} job=${jobUuid} assignment=${assignmentUuid} device=${claimDeviceId || "-"}`,
          );
          if (claimDeviceId && !this.deviceRegistry.isAllowed(claimDeviceId)) {
            throw new MobileApiError(
              "DEVICE_DISABLED",
              "设备已被管理员禁用，无法领取任务",
              403,
            );
          }
          const result = this.jobService.claimAssignment({
            jobUuid,
            assignmentUuid,
            claimToken:
              typeof o.claimToken === "string" ? o.claimToken : "",
            deviceId: claimDeviceId,
            operatorName:
              typeof o.operatorName === "string" ? o.operatorName : null,
            appVersion:
              typeof o.appVersion === "string" ? o.appVersion : null,
            clientTime:
              typeof o.clientTime === "string" ? o.clientTime : null,
          });
          console.log(
            `[mobile-api] claim ok requestId=${requestId} claimId=${result.claimId} duplicate=${result.duplicate}`,
          );
          this.sendJson(res, 200, result);
          return;
        }
      }

      if (
        req.method === "GET" &&
        /^\/api\/mobile\/count-jobs\/[^/]+\/assignments\/[^/]+\/expected-lines$/.test(
          pathName,
        )
      ) {
        if (!this.requireAuth(req, res, requestId, "expected-lines")) return;
        const m = pathName.match(
          /^\/api\/mobile\/count-jobs\/([^/]+)\/assignments\/([^/]+)\/expected-lines$/,
        );
        const jobUuid = m?.[1] ?? "";
        const assignmentUuid = m?.[2] ?? "";
        const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
        const limit = Number(url.searchParams.get("limit") ?? "1000");
        const cursor = Number(url.searchParams.get("cursor") ?? "0");
        const result = this.jobService.getExpectedLinesForAssignment({
          jobUuid,
          assignmentUuid,
          limit: Number.isFinite(limit) ? limit : 1000,
          cursor: Number.isFinite(cursor) ? cursor : 0,
        });
        this.sendJson(res, 200, result);
        return;
      }

      if (req.method === "POST" && pathName === "/api/mobile/count-sessions") {
        if (!this.requireAuth(req, res, requestId, "upload")) return;

        const bodyBuf = await this.readBody(
          req,
          this.settings.maxBodyBytes,
        );
        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyBuf.toString("utf8"));
        } catch {
          throw new MobileApiError(
            "VALIDATION_ERROR",
            "请求体不是有效 JSON",
            400,
          );
        }

        const idem = headerValue(
          req.headers as Record<string, string | string[] | undefined>,
          "idempotency-key",
        );
        const device = headerValue(
          req.headers as Record<string, string | string[] | undefined>,
          "x-device-id",
        );

        console.log(
          `[mobile-api] upload start requestId=${requestId} device=${device ?? "-"}`,
        );
        const result = this.uploadService.upload(parsed, {
          settings: this.settings,
          idempotencyKey: idem ?? null,
          deviceHeader: device ?? null,
          requestId,
        });
        this.erpCloudSync.enqueueUpload(result.uploadId);
        void this.erpCloudSync.syncPending();

        const bodyObj =
          parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
        const uploadDeviceId = (
          device?.trim() ||
          (typeof bodyObj.deviceId === "string" ? bodyObj.deviceId : "") ||
          ""
        ).trim();
        if (uploadDeviceId) {
          this.deviceRegistry.upsertOnUpload({
            deviceId: uploadDeviceId,
            appVersion:
              typeof bodyObj.appVersion === "string"
                ? bodyObj.appVersion
                : null,
            catalogVersion:
              typeof bodyObj.catalogVersion === "string"
                ? bodyObj.catalogVersion
                : null,
          });
        }

        let responseBody: Record<string, unknown> = { ...result };
        if (uploadDeviceId && !this.deviceRegistry.isAllowed(uploadDeviceId)) {
          // Keep upload data; mark for review — do not discard local PDA data.
          const numeric = this.db
            .prepare(
              `SELECT id FROM mobile_count_uploads WHERE upload_uuid = ?`,
            )
            .get(result.uploadId) as { id: number } | undefined;
          if (numeric) {
            this.db
              .prepare(
                `UPDATE mobile_count_uploads
                 SET status = 'NEEDS_REVIEW', updated_at = ?
                 WHERE id = ?`,
              )
              .run(new Date().toISOString(), numeric.id);
          }
          const warnings = Array.isArray(result.warnings)
            ? [...result.warnings]
            : [];
          warnings.push({
            code: "DEVICE_DISABLED_REVIEW_REQUIRED",
            message: "设备已禁用：上传已接收但仍需人工审核，请勿丢弃本地数据",
          });
          responseBody = {
            ...result,
            status: "NEEDS_REVIEW",
            warnings,
          };
        }

        console.log(
          `[mobile-api] upload ok requestId=${requestId} uploadId=${result.uploadId} duplicate=${result.duplicate}`,
        );
        this.sendJson(res, 200, responseBody);
        return;
      }

      if (req.method === "GET" && pathName === "/api/mobile/picking/tasks") {
        if (!this.requireAuth(req, res, requestId, "picking-tasks", url)) return;
        const deviceId = (
          url.searchParams.get("deviceId") ??
          headerValue(
            req.headers as Record<string, string | string[] | undefined>,
            "x-device-id",
          ) ??
          ""
        ).trim();
        this.sendJson(res, 200, this.pickingService.listTasksForDevice(deviceId));
        return;
      }

      {
        const detailMatch = pathName.match(/^\/api\/mobile\/picking\/tasks\/(\d+)$/);
        if (req.method === "GET" && detailMatch) {
          if (!this.requireAuth(req, res, requestId, "picking-task-detail", url)) return;
          const taskId = Number(detailMatch[1]);
          this.sendJson(res, 200, {
            ok: true,
            ...this.pickingService.getDetail(taskId),
          });
          return;
        }
      }

      {
        const assignMatch = pathName.match(
          /^\/api\/mobile\/picking\/tasks\/(\d+)\/assign$/,
        );
        if (req.method === "POST" && assignMatch) {
          if (!this.requireAuth(req, res, requestId, "picking-assign", url)) return;
          const taskId = Number(assignMatch[1]);
          const bodyBuf = await this.readBody(req, this.settings.maxBodyBytes);
          let parsed: unknown;
          try {
            parsed = JSON.parse(bodyBuf.toString("utf8"));
          } catch {
            throw new MobileApiError("VALIDATION_ERROR", "请求体不是有效 JSON", 400);
          }
          const device = headerValue(
            req.headers as Record<string, string | string[] | undefined>,
            "x-device-id",
          );
          this.sendJson(
            res,
            200,
            this.pickingService.assign(taskId, parsed, device),
          );
          return;
        }
      }

      {
        const startMatch = pathName.match(
          /^\/api\/mobile\/picking\/tasks\/(\d+)\/start$/,
        );
        if (req.method === "POST" && startMatch) {
          if (!this.requireAuth(req, res, requestId, "picking-start", url)) return;
          const taskId = Number(startMatch[1]);
          const bodyBuf = await this.readBody(req, this.settings.maxBodyBytes);
          let parsed: unknown = {};
          if (bodyBuf.length > 0) {
            try {
              parsed = JSON.parse(bodyBuf.toString("utf8"));
            } catch {
              throw new MobileApiError("VALIDATION_ERROR", "请求体不是有效 JSON", 400);
            }
          }
          this.sendJson(res, 200, this.pickingService.start(taskId, parsed));
          return;
        }
      }

      {
        const completeMatch = pathName.match(
          /^\/api\/mobile\/picking\/tasks\/(\d+)\/complete$/,
        );
        if (req.method === "POST" && completeMatch) {
          if (!this.requireAuth(req, res, requestId, "picking-complete", url)) return;
          const taskId = Number(completeMatch[1]);
          const bodyBuf = await this.readBody(req, this.settings.maxBodyBytes);
          let parsed: unknown = {};
          if (bodyBuf.length > 0) {
            try {
              parsed = JSON.parse(bodyBuf.toString("utf8"));
            } catch {
              throw new MobileApiError("VALIDATION_ERROR", "请求体不是有效 JSON", 400);
            }
          }
          const device = headerValue(
            req.headers as Record<string, string | string[] | undefined>,
            "x-device-id",
          );
          this.sendJson(res, 200, this.pickingService.completeTask(taskId, parsed, device));
          return;
        }
      }

      if (req.method === "POST" && pathName === "/api/mobile/picking/scan-location") {
        if (!this.requireAuth(req, res, requestId, "picking-scan-location", url)) return;
        const bodyBuf = await this.readBody(req, this.settings.maxBodyBytes);
        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyBuf.toString("utf8"));
        } catch {
          throw new MobileApiError("VALIDATION_ERROR", "请求体不是有效 JSON", 400);
        }
        const device = headerValue(
          req.headers as Record<string, string | string[] | undefined>,
          "x-device-id",
        );
        this.sendJson(res, 200, this.pickingService.scanLocation(parsed, device));
        return;
      }

      if (req.method === "POST" && pathName === "/api/mobile/picking/scan-product") {
        if (!this.requireAuth(req, res, requestId, "picking-scan-product", url)) return;
        const bodyBuf = await this.readBody(req, this.settings.maxBodyBytes);
        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyBuf.toString("utf8"));
        } catch {
          throw new MobileApiError("VALIDATION_ERROR", "请求体不是有效 JSON", 400);
        }
        const device = headerValue(
          req.headers as Record<string, string | string[] | undefined>,
          "x-device-id",
        );
        this.sendJson(res, 200, this.pickingService.scanProduct(parsed, device));
        return;
      }

      if (req.method === "POST" && pathName === "/api/mobile/picking/confirm-quantity") {
        if (!this.requireAuth(req, res, requestId, "picking-confirm-qty", url)) return;
        const bodyBuf = await this.readBody(req, this.settings.maxBodyBytes);
        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyBuf.toString("utf8"));
        } catch {
          throw new MobileApiError("VALIDATION_ERROR", "请求体不是有效 JSON", 400);
        }
        const device = headerValue(
          req.headers as Record<string, string | string[] | undefined>,
          "x-device-id",
        );
        this.sendJson(res, 200, this.pickingService.confirmQuantity(parsed, device));
        return;
      }

      if (req.method === "POST" && pathName === "/api/mobile/picking/report-short") {
        if (!this.requireAuth(req, res, requestId, "picking-report-short", url)) return;
        const bodyBuf = await this.readBody(req, this.settings.maxBodyBytes);
        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyBuf.toString("utf8"));
        } catch {
          throw new MobileApiError("VALIDATION_ERROR", "请求体不是有效 JSON", 400);
        }
        const device = headerValue(
          req.headers as Record<string, string | string[] | undefined>,
          "x-device-id",
        );
        this.sendJson(res, 200, this.pickingService.reportShort(parsed, device));
        return;
      }

      if (req.method === "POST" && pathName === "/api/mobile/picking/complete-stop") {
        if (!this.requireAuth(req, res, requestId, "picking-complete-stop", url)) return;
        const bodyBuf = await this.readBody(req, this.settings.maxBodyBytes);
        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyBuf.toString("utf8"));
        } catch {
          throw new MobileApiError("VALIDATION_ERROR", "请求体不是有效 JSON", 400);
        }
        this.sendJson(res, 200, this.pickingService.completeStop(parsed));
        return;
      }

      this.sendError(res, 404, {
        ok: false,
        code: "VALIDATION_ERROR",
        message: "接口不存在",
        requestId,
      });
    } catch (err) {
      if (err instanceof MobileApiError) {
        if (err.code === "IDEMPOTENCY_CONFLICT") {
          console.warn(`[mobile-api] idempotency conflict requestId=${requestId}`);
        } else {
          console.warn(
            `[mobile-api] error requestId=${requestId} code=${err.code}`,
          );
        }
        this.sendError(res, err.httpStatus, {
          ok: false,
          code: err.code,
          message: err.message,
          details: err.details,
          requestId,
        });
        return;
      }
      console.error(`[mobile-api] internal error requestId=${requestId}`, err);
      this.sendError(res, 500, {
        ok: false,
        code: "INTERNAL_ERROR",
        message: "服务器内部错误，请稍后重试",
        requestId,
      });
    }
  }

  private readBody(
    req: http.IncomingMessage,
    maxBytes: number,
  ): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          reject(
            new MobileApiError(
              "PAYLOAD_TOO_LARGE",
              "请求体过大",
              413,
            ),
          );
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(chunks)));
      req.on("error", reject);
    });
  }

  private sendHtml(res: http.ServerResponse, html: string): void {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(html);
  }

  private sendJson(
    res: http.ServerResponse,
    status: number,
    body: unknown,
  ): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(payload),
    });
    res.end(payload);
  }

  private sendError(
    res: http.ServerResponse,
    status: number,
    body: {
      ok: false;
      code: string;
      message: string;
      details?: unknown;
      requestId: string;
    },
  ): void {
    this.sendJson(res, status, body);
  }
}

/** Process-wide singleton for Electron main. */
let singleton: MobileHttpServer | null = null;

export function getMobileHttpServer(db: SqliteDatabase): MobileHttpServer {
  if (!singleton) {
    singleton = new MobileHttpServer(db);
  }
  return singleton;
}

export function resetMobileHttpServerForTests(): void {
  singleton = null;
}
