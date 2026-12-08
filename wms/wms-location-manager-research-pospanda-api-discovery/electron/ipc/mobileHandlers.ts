import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import { getAppDatabase } from "../db/lifecycle.js";
import {
  DEFAULT_MOBILE_API_SETTINGS,
  generateConfigQr,
  getMobileHttpServer,
  MobileCatalogService,
  MobileCountJobService,
  MobileCountUploadService,
  createMobileConflictService,
  MobileSettingsService,
  type MobileApiSettings,
  type MobileResolutionAction,
  type ConflictResolutionType,
  MobileReadinessService,
  MobileDeviceRegistryService,
} from "../../src/services/mobile/index.js";

function asSettings(value: unknown): MobileApiSettings {
  if (!value || typeof value !== "object") {
    throw new ValidationError("settings must be an object");
  }
  const o = value as Record<string, unknown>;
  const base = { ...DEFAULT_MOBILE_API_SETTINGS };
  if (typeof o.enabled === "boolean") base.enabled = o.enabled;
  if (o.listenHost === "0.0.0.0" || o.listenHost === "127.0.0.1") {
    base.listenHost = o.listenHost;
  }
  if (typeof o.port === "number" && Number.isInteger(o.port)) base.port = o.port;
  if (typeof o.apiToken === "string") base.apiToken = o.apiToken;
  if (typeof o.requireToken === "boolean") base.requireToken = o.requireToken;
  if (o.defaultWarehouseId === null) base.defaultWarehouseId = null;
  if (typeof o.defaultWarehouseId === "number") {
    base.defaultWarehouseId = o.defaultWarehouseId;
  }
  if (typeof o.maxBodyBytes === "number") base.maxBodyBytes = o.maxBodyBytes;
  if (typeof o.maxItems === "number") base.maxItems = o.maxItems;
  if (typeof o.requestTimeoutMs === "number") {
    base.requestTimeoutMs = o.requestTimeoutMs;
  }
  if (Array.isArray(o.allowedDeviceIds)) {
    base.allowedDeviceIds = o.allowedDeviceIds.filter(
      (x): x is string => typeof x === "string",
    );
  }
  return base;
}

export function registerMobileIpcHandlers(): void {
  ipcMain.handle(IpcChannels.MOBILE_SETTINGS_GET, () => {
    try {
      const svc = new MobileSettingsService(getAppDatabase());
      return ipcSuccess(svc.load());
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_SETTINGS_SAVE, async (_e, raw) => {
    try {
      const settings = asSettings(raw);
      const server = getMobileHttpServer(getAppDatabase());
      const status = await server.applySettings(settings);
      return ipcSuccess({ settings, status });
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_TOKEN_GENERATE, () => {
    try {
      const svc = new MobileSettingsService(getAppDatabase());
      return ipcSuccess(svc.generateToken());
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_SERVER_STATUS, () => {
    try {
      return ipcSuccess(getMobileHttpServer(getAppDatabase()).getStatus());
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_SERVER_RESTART, async () => {
    try {
      const server = getMobileHttpServer(getAppDatabase());
      await server.restart();
      return ipcSuccess(server.getStatus());
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_UPLOADS_LIST, (_e, filter) => {
    try {
      const svc = new MobileCountUploadService(getAppDatabase());
      return ipcSuccess(
        svc.listUploads(
          filter && typeof filter === "object"
            ? (filter as {
                status?: string;
                deviceId?: string;
                search?: string;
              })
            : undefined,
        ),
      );
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_UPLOAD_GET, (_e, id) => {
    try {
      if (typeof id !== "number") throw new ValidationError("id required");
      const svc = new MobileCountUploadService(getAppDatabase());
      const detail = svc.getUpload(id);
      if (!detail) throw new ValidationError("UPLOAD_NOT_FOUND");
      return ipcSuccess(detail);
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_UPLOAD_RESOLVE, (_e, raw) => {
    try {
      if (!raw || typeof raw !== "object") {
        throw new ValidationError("payload required");
      }
      const o = raw as Record<string, unknown>;
      const svc = new MobileCountUploadService(getAppDatabase());
      const upload = svc.resolveItem({
        uploadId: Number(o.uploadId),
        itemId: Number(o.itemId),
        action: o.action as MobileResolutionAction,
        productId:
          typeof o.productId === "number" ? o.productId : null,
        operatorName:
          typeof o.operatorName === "string" ? o.operatorName : null,
        note: typeof o.note === "string" ? o.note : null,
        addAsAlias: o.addAsAlias === true,
      });
      return ipcSuccess(upload);
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_QR_PAYLOAD, async (_e, includeToken) => {
    try {
      const server = getMobileHttpServer(getAppDatabase());
      const status = server.getStatus();
      const settings = new MobileSettingsService(getAppDatabase()).load();
      const url =
        status.serverUrls.find((u) => !u.includes("127.0.0.1")) ??
        status.serverUrls[0] ??
        `http://127.0.0.1:${settings.port}`;
      const result = await generateConfigQr({
        serverUrl: url,
        serverName: "SIGLOW-WMS",
        includeToken: includeToken === true,
        token: settings.apiToken,
      });
      console.log(`[mobile-qr] generated ${result.logSafeJson}`);
      return ipcSuccess({
        payload: result.payload,
        json: result.json,
        dataUrl: result.dataUrl,
        includesToken: result.includesToken,
      });
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_PRODUCT_SEARCH, (_e, query) => {
    try {
      if (typeof query !== "string") throw new ValidationError("query required");
      const svc = new MobileCatalogService(getAppDatabase());
      return ipcSuccess(svc.searchProducts(query));
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_JOBS_LIST, (_e, filter) => {
    try {
      const svc = new MobileCountJobService(getAppDatabase());
      return ipcSuccess(
        svc.listJobs(
          filter && typeof filter === "object"
            ? (filter as { status?: string })
            : undefined,
        ),
      );
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_JOB_CREATE, (_e, raw) => {
    try {
      if (!raw || typeof raw !== "object") {
        throw new ValidationError("payload required");
      }
      const o = raw as Record<string, unknown>;
      if (!Array.isArray(o.assignments)) {
        throw new ValidationError("assignments required");
      }
      const svc = new MobileCountJobService(getAppDatabase());
      return ipcSuccess(
        svc.createJob({
          jobName: String(o.jobName ?? ""),
          warehouseId: Number(o.warehouseId),
          scopeNote: typeof o.scopeNote === "string" ? o.scopeNote : null,
          allowMultiDevice: o.allowMultiDevice === true,
          startsAt: typeof o.startsAt === "string" ? o.startsAt : null,
          dueAt: typeof o.dueAt === "string" ? o.dueAt : null,
          createdBy: typeof o.createdBy === "string" ? o.createdBy : null,
          assignments: o.assignments.map((a) => {
            const row = (a ?? {}) as Record<string, unknown>;
            return {
              zoneName: String(row.zoneName ?? ""),
              locationFrom:
                typeof row.locationFrom === "string" ? row.locationFrom : null,
              locationTo:
                typeof row.locationTo === "string" ? row.locationTo : null,
              assignedDeviceId:
                typeof row.assignedDeviceId === "string"
                  ? row.assignedDeviceId
                  : null,
              assignedOperator:
                typeof row.assignedOperator === "string"
                  ? row.assignedOperator
                  : null,
            };
          }),
        }),
      );
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_JOB_PUBLISH, (_e, jobId) => {
    try {
      if (typeof jobId !== "number") throw new ValidationError("jobId required");
      const svc = new MobileCountJobService(getAppDatabase());
      return ipcSuccess(svc.publishJob(jobId));
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_JOB_GET, (_e, jobId) => {
    try {
      if (typeof jobId !== "number") throw new ValidationError("jobId required");
      const svc = new MobileCountJobService(getAppDatabase());
      const detail = svc.getJob(jobId);
      if (!detail) throw new ValidationError("JOB_NOT_FOUND");
      return ipcSuccess(detail);
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_JOB_CAN_ENTER_REVIEW, (_e, jobId) => {
    try {
      if (typeof jobId !== "number") throw new ValidationError("jobId required");
      const svc = new MobileCountJobService(getAppDatabase());
      return ipcSuccess(svc.canEnterReview(jobId));
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_JOB_ISSUE_CLAIM_TOKEN, (_e, raw) => {
    try {
      if (!raw || typeof raw !== "object") {
        throw new ValidationError("payload required");
      }
      const o = raw as Record<string, unknown>;
      if (typeof o.assignmentId !== "number") {
        throw new ValidationError("assignmentId required");
      }
      const svc = new MobileCountJobService(getAppDatabase());
      const opts: {
        ttlHours?: number;
        oneTime?: boolean;
        operator?: string | null;
      } = {};
      if (typeof o.ttlHours === "number") opts.ttlHours = o.ttlHours;
      if (o.oneTime !== undefined) opts.oneTime = o.oneTime === true;
      if (typeof o.operator === "string") opts.operator = o.operator;
      return ipcSuccess(svc.issueClaimToken(o.assignmentId, opts));
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_JOB_REVOKE_CLAIM_TOKEN, (_e, raw) => {
    try {
      if (!raw || typeof raw !== "object") {
        throw new ValidationError("payload required");
      }
      const o = raw as Record<string, unknown>;
      if (typeof o.assignmentId !== "number") {
        throw new ValidationError("assignmentId required");
      }
      const svc = new MobileCountJobService(getAppDatabase());
      return ipcSuccess(
        svc.revokeClaimToken(o.assignmentId, {
          operator: typeof o.operator === "string" ? o.operator : null,
          note: typeof o.note === "string" ? o.note : null,
        }),
      );
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_JOB_RELEASE_ASSIGNMENT, (_e, raw) => {
    try {
      if (!raw || typeof raw !== "object") {
        throw new ValidationError("payload required");
      }
      const o = raw as Record<string, unknown>;
      if (typeof o.assignmentId !== "number") {
        throw new ValidationError("assignmentId required");
      }
      const svc = new MobileCountJobService(getAppDatabase());
      return ipcSuccess(
        svc.releaseAssignment(o.assignmentId, {
          force: o.force === true,
          operator: typeof o.operator === "string" ? o.operator : null,
          note: typeof o.note === "string" ? o.note : null,
        }),
      );
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_JOB_ASSIGNMENT_QR, async (_e, raw) => {
    try {
      if (!raw || typeof raw !== "object") {
        throw new ValidationError("payload required");
      }
      const o = raw as Record<string, unknown>;
      if (typeof o.assignmentId !== "number") {
        throw new ValidationError("assignmentId required");
      }
      const server = getMobileHttpServer(getAppDatabase());
      const status = server.getStatus();
      const settings = new MobileSettingsService(getAppDatabase()).load();
      const serverUrl =
        typeof o.serverUrl === "string" && o.serverUrl.trim()
          ? o.serverUrl.trim()
          : (status.serverUrls.find((u) => !u.includes("127.0.0.1")) ??
            status.serverUrls[0] ??
            `http://127.0.0.1:${settings.port}`);
      const svc = new MobileCountJobService(getAppDatabase());
      const result = await svc.buildAssignmentQrPayload(
        o.assignmentId,
        serverUrl,
      );
      return ipcSuccess({
        payload: result.payload,
        json: result.json,
        dataUrl: result.dataUrl,
        logSafeJson: result.logSafeJson,
      });
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_CONFLICTS_LIST, (_e, jobId) => {
    try {
      if (typeof jobId !== "number") throw new ValidationError("jobId required");
      const jobs = new MobileCountJobService(getAppDatabase());
      const svc = createMobileConflictService(getAppDatabase(), jobs);
      return ipcSuccess(svc.listForJob(jobId));
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_CONFLICT_RESOLVE, (_e, raw) => {
    try {
      if (!raw || typeof raw !== "object") {
        throw new ValidationError("payload required");
      }
      const o = raw as Record<string, unknown>;
      if (typeof o.conflictId !== "number") {
        throw new ValidationError("conflictId required");
      }
      if (typeof o.resolutionType !== "string") {
        throw new ValidationError("resolutionType required");
      }
      const jobs = new MobileCountJobService(getAppDatabase());
      const svc = createMobileConflictService(getAppDatabase(), jobs);
      const resolveInput: {
        conflictId: number;
        resolutionType: ConflictResolutionType;
        selectedUploadIds?: number[];
        excludedUploadIds?: number[];
        operator?: string | null;
        note?: string | null;
        confirmSumWarning?: boolean;
      } = {
        conflictId: o.conflictId,
        resolutionType: o.resolutionType as ConflictResolutionType,
        confirmSumWarning: o.confirmSumWarning === true,
      };
      if (Array.isArray(o.selectedUploadIds)) {
        resolveInput.selectedUploadIds = o.selectedUploadIds.map(Number);
      }
      if (Array.isArray(o.excludedUploadIds)) {
        resolveInput.excludedUploadIds = o.excludedUploadIds.map(Number);
      }
      if (typeof o.operator === "string") resolveInput.operator = o.operator;
      if (typeof o.note === "string") resolveInput.note = o.note;
      return ipcSuccess(svc.resolve(resolveInput));
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_READINESS, () => {
    try {
      const svc = new MobileReadinessService(getAppDatabase());
      return ipcSuccess(svc.getReport());
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_DEVICES_LIST, () => {
    try {
      const svc = new MobileDeviceRegistryService(getAppDatabase());
      return ipcSuccess(svc.listDevices());
    } catch (e) {
      return ipcFailure(e);
    }
  });

  ipcMain.handle(IpcChannels.MOBILE_DEVICE_SET_STATUS, (_e, raw) => {
    try {
      if (!raw || typeof raw !== "object") {
        throw new ValidationError("payload required");
      }
      const o = raw as Record<string, unknown>;
      if (typeof o.deviceId !== "string" || !o.deviceId.trim()) {
        throw new ValidationError("deviceId required");
      }
      if (o.action !== "disable" && o.action !== "enable") {
        throw new ValidationError("action must be disable or enable");
      }
      const svc = new MobileDeviceRegistryService(getAppDatabase());
      return ipcSuccess(
        svc.setStatus(o.deviceId, o.action, {
          operatorName:
            typeof o.operatorName === "string" ? o.operatorName : null,
          note: typeof o.note === "string" ? o.note : null,
        }),
      );
    } catch (e) {
      return ipcFailure(e);
    }
  });
}
