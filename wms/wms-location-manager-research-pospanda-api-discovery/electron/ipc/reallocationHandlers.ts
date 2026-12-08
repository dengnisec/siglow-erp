/**
 * Stage 19.6 dynamic reallocation IPC handlers.
 */
import { ipcMain } from "electron";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  DynamicReallocationService,
  ReallocationDecisionService,
  ExecutionPatchService,
  assertNotLegacyReallocationBypass,
  assertReallocationPermission,
} from "../../src/services/reallocation/index.js";
import type {
  ReallocationDecisionType,
  ReallocationSourceType,
  ReallocationStrategyCode,
} from "../../src/services/reallocation/reallocationTypes.js";
import { getAppDatabase } from "../db/lifecycle.js";

function svc(): DynamicReallocationService {
  return new DynamicReallocationService(getAppDatabase());
}
function decisions(): ReallocationDecisionService {
  return new ReallocationDecisionService(getAppDatabase());
}
function patches(): ExecutionPatchService {
  return new ExecutionPatchService(getAppDatabase());
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("invalid payload");
  }
  return value as Record<string, unknown>;
}

function positiveInt(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(`${name} must be a positive integer`);
  }
  return value;
}

function reqString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new ValidationError(`${name} required`);
  return value.trim();
}

function roleOf(raw: Record<string, unknown>): string | null {
  return typeof raw.role === "string" ? raw.role : null;
}

export function registerReallocationIpcHandlers(): void {
  ipcMain.handle(IpcChannels.REALLOCATION_REQUEST_CREATE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertReallocationPermission("reallocation.request", { role: roleOf(input) });
      assertNotLegacyReallocationBypass(typeof input.source === "string" ? input.source : "reallocation_request");
      return ipcSuccess(
        svc().createRequest({
          sourceType: reqString(input.sourceType, "sourceType") as ReallocationSourceType,
          sourceId: input.sourceId == null ? null : positiveInt(input.sourceId, "sourceId"),
          outboundOrderId: positiveInt(input.outboundOrderId, "outboundOrderId"),
          outboundOrderLineId: positiveInt(input.outboundOrderLineId, "outboundOrderLineId"),
          pickingTaskId: input.pickingTaskId == null ? null : positiveInt(input.pickingTaskId, "pickingTaskId"),
          pickingTaskItemId:
            input.pickingTaskItemId == null ? null : positiveInt(input.pickingTaskItemId, "pickingTaskItemId"),
          waveId: input.waveId == null ? null : positiveInt(input.waveId, "waveId"),
          waveItemId: input.waveItemId == null ? null : positiveInt(input.waveItemId, "waveItemId"),
          originalAllocationId: positiveInt(input.originalAllocationId, "originalAllocationId"),
          reasonCode: typeof input.reasonCode === "string" ? input.reasonCode : null,
          allowBatchSubstitution: input.allowBatchSubstitution === true,
          strategyCode: (typeof input.strategyCode === "string"
            ? input.strategyCode
            : "SAME_BATCH_FIRST") as ReallocationStrategyCode,
          actor: typeof input.actor === "string" ? input.actor : null,
          source: typeof input.source === "string" ? input.source : "reallocation_request",
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REALLOCATION_REQUESTS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertReallocationPermission("reallocation.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().page({
          warehouseId: input.warehouseId == null ? null : positiveInt(input.warehouseId, "warehouseId"),
          status: typeof input.status === "string" ? input.status : null,
          limit: typeof input.limit === "number" ? input.limit : 50,
          cursor: input.cursor == null ? null : positiveInt(input.cursor, "cursor"),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REALLOCATION_REQUEST_DETAIL, (_e, requestId: unknown) => {
    try {
      assertReallocationPermission("reallocation.view");
      return ipcSuccess(svc().getDetail(positiveInt(requestId, "requestId")));
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REALLOCATION_PREVIEW, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertReallocationPermission("reallocation.preview", { role: roleOf(input) });
      return ipcSuccess(
        svc().preview({
          requestId: positiveInt(input.requestId, "requestId"),
          ...(typeof input.strategyCode === "string"
            ? { strategyCode: input.strategyCode as ReallocationStrategyCode }
            : {}),
          allowBatchSubstitution: input.allowBatchSubstitution === true,
          actor: typeof input.actor === "string" ? input.actor : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REALLOCATION_APPROVE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertReallocationPermission("reallocation.approve", { role: roleOf(input) });
      return ipcSuccess(
        svc().decide({
          requestId: positiveInt(input.requestId, "requestId"),
          decisionType: (typeof input.decisionType === "string"
            ? input.decisionType
            : "approve_recommended") as ReallocationDecisionType,
          runId: input.runId == null ? null : positiveInt(input.runId, "runId"),
          ...(Array.isArray(input.selectedCandidateIds)
            ? {
                selectedCandidateIds: input.selectedCandidateIds.map((id, i) =>
                  positiveInt(id, `selectedCandidateIds[${i}]`),
                ),
              }
            : {}),
          approvedQuantity:
            input.approvedQuantity == null ? null : positiveInt(input.approvedQuantity, "approvedQuantity"),
          allowBatchSubstitution: input.allowBatchSubstitution === true,
          reason: typeof input.reason === "string" ? input.reason : null,
          actor: reqString(input.actor, "actor"),
          role: roleOf(input),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REALLOCATION_APPROVE_PARTIAL, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertReallocationPermission("reallocation.approve", { role: roleOf(input) });
      return ipcSuccess(
        svc().decide({
          requestId: positiveInt(input.requestId, "requestId"),
          decisionType: "approve_partial",
          runId: input.runId == null ? null : positiveInt(input.runId, "runId"),
          selectedCandidateIds: Array.isArray(input.selectedCandidateIds)
            ? input.selectedCandidateIds.map((id, i) => positiveInt(id, `selectedCandidateIds[${i}]`))
            : [],
          approvedQuantity: positiveInt(input.approvedQuantity, "approvedQuantity"),
          allowBatchSubstitution: input.allowBatchSubstitution === true,
          reason: typeof input.reason === "string" ? input.reason : null,
          actor: reqString(input.actor, "actor"),
          role: roleOf(input),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REALLOCATION_REJECT, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertReallocationPermission("reallocation.reject", { role: roleOf(input) });
      return ipcSuccess(
        svc().decide({
          requestId: positiveInt(input.requestId, "requestId"),
          decisionType: "reject",
          reason: typeof input.reason === "string" ? input.reason : null,
          actor: reqString(input.actor, "actor"),
          role: roleOf(input),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REALLOCATION_ACCEPT_SHORTAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertReallocationPermission("reallocation.accept-shortage", { role: roleOf(input) });
      return ipcSuccess(
        svc().decide({
          requestId: positiveInt(input.requestId, "requestId"),
          decisionType: "accept_permanent_shortage",
          permanentShortageQuantity:
            input.permanentShortageQuantity == null
              ? null
              : positiveInt(input.permanentShortageQuantity, "permanentShortageQuantity"),
          reason: reqString(input.reason, "reason"),
          actor: reqString(input.actor, "actor"),
          role: roleOf(input),
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REALLOCATION_APPLY, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertReallocationPermission("reallocation.supervise", { role: roleOf(input) });
      return ipcSuccess(
        decisions().apply({
          requestId: positiveInt(input.requestId, "requestId"),
          snapshotToken: typeof input.snapshotToken === "string" ? input.snapshotToken : null,
          actor: typeof input.actor === "string" ? input.actor : null,
          clientApplyId: typeof input.clientApplyId === "string" ? input.clientApplyId : null,
        }),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REALLOCATION_EVENTS_PAGE, (_e, raw: unknown) => {
    try {
      const input = object(raw);
      assertReallocationPermission("reallocation.view", { role: roleOf(input) });
      return ipcSuccess(
        svc().eventsPage(
          positiveInt(input.requestId, "requestId"),
          input.cursor == null ? null : positiveInt(input.cursor, "cursor"),
          typeof input.limit === "number" ? input.limit : 50,
        ),
      );
    } catch (err) {
      return ipcFailure(err);
    }
  });

  ipcMain.handle(IpcChannels.REALLOCATION_EXECUTION_PATCH_DETAIL, (_e, patchSetId: unknown) => {
    try {
      assertReallocationPermission("reallocation.view");
      return ipcSuccess(patches().getPatchDetail(positiveInt(patchSetId, "patchSetId")));
    } catch (err) {
      return ipcFailure(err);
    }
  });
}
