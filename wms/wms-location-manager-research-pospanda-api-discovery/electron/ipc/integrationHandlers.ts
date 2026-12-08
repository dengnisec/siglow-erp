import { app, dialog, ipcMain } from "electron";
import fs from "node:fs";
import { IpcChannels } from "../../src/shared/ipc.js";
import { ipcFailure, ipcSuccess } from "../../src/shared/appError.js";
import { ValidationError } from "../../src/db/validation.js";
import {
  IntegrationService,
  type ExternalLinkSyncStatus,
  type IntegrationJobStatus,
  type IntegrationWritebackStatus,
  type MockErpSalesOrderSyncInput,
} from "../../src/services/integration/index.js";
import { inventoryAuditCsvLine } from "../../src/services/inventoryAudit/InventoryAuditService.js";
import { getAppDatabase } from "../db/lifecycle.js";
import { filterCsv, nativeT } from "../nativeUiText.js";

function assertDevFixtureAllowed(): void {
  if (app.isPackaged) {
    throw new ValidationError("integration mock fixtures are disabled in production builds");
  }
}

function writeCsvAtomically(filePath: string, lines: Iterable<string>): number {
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  let handle: number | undefined;
  let bytesWritten = 0;
  try {
    handle = fs.openSync(tempPath, "wx");
    for (const line of lines) {
      const bytes = Buffer.from(line, "utf8");
      fs.writeSync(handle, bytes);
      bytesWritten += bytes.length;
    }
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = undefined;
    fs.renameSync(tempPath, filePath);
    return bytesWritten;
  } catch (error) {
    if (handle !== undefined) fs.closeSync(handle);
    try {
      fs.unlinkSync(tempPath);
    } catch {
      // ignore cleanup failure
    }
    throw error;
  }
}

function service(): IntegrationService {
  return new IntegrationService(getAppDatabase());
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("invalid integration payload");
  }
  return value as Record<string, unknown>;
}

function positiveInt(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(`${name} must be a positive integer`);
  }
  return value;
}

function optionalPositiveInt(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  return positiveInt(value, name);
}

function optionalString(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ValidationError(`${name} must be a string`);
  return value;
}

function asMockSyncInput(raw: Record<string, unknown>): MockErpSalesOrderSyncInput {
  if (!Array.isArray(raw.lines)) {
    throw new ValidationError("lines must be an array");
  }
  const sourceCode = optionalString(raw.sourceCode, "sourceCode");
  return {
    ...(sourceCode !== undefined ? { sourceCode } : {}),
    createdBy: optionalString(raw.createdBy, "createdBy") ?? null,
    lines: raw.lines as MockErpSalesOrderSyncInput["lines"],
  };
}

export function registerIntegrationIpcHandlers(): void {
  const channels = [
    IpcChannels.INTEGRATION_SOURCES_LIST,
    IpcChannels.INTEGRATION_JOBS_LIST,
    IpcChannels.INTEGRATION_JOB_GET,
    IpcChannels.INTEGRATION_JOB_EVENTS,
    IpcChannels.INTEGRATION_LINKS_LIST,
    IpcChannels.INTEGRATION_WRITEBACKS_LIST,
    IpcChannels.INTEGRATION_EXPORT_JOBS,
    IpcChannels.INTEGRATION_EXPORT_LINKS,
    IpcChannels.INTEGRATION_EXPORT_WRITEBACKS,
    IpcChannels.INTEGRATION_MOCK_SALES_ORDER_SYNC,
    IpcChannels.INTEGRATION_MOCK_WRITEBACK_RUN,
    IpcChannels.INTEGRATION_MOCK_SET_FIXTURE_STATUS,
  ] as const;
  for (const channel of channels) ipcMain.removeHandler(channel);

  ipcMain.handle(IpcChannels.INTEGRATION_SOURCES_LIST, () => {
    try {
      return ipcSuccess(service().listSources());
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INTEGRATION_JOBS_LIST, (_event, value: unknown) => {
    try {
      const raw = object(value ?? {});
      const sourceId = optionalPositiveInt(raw.sourceId, "sourceId");
      const status = optionalString(raw.status, "status") as IntegrationJobStatus | undefined;
      return ipcSuccess(
        service().listJobs({
          ...(sourceId !== undefined ? { sourceId } : {}),
          ...(status !== undefined ? { status } : {}),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INTEGRATION_JOB_GET, (_event, value: unknown) => {
    try {
      return ipcSuccess(service().getJob(positiveInt(value, "jobId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INTEGRATION_JOB_EVENTS, (_event, value: unknown) => {
    try {
      return ipcSuccess(service().listEvents(positiveInt(value, "jobId")));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INTEGRATION_LINKS_LIST, (_event, value: unknown) => {
    try {
      const raw = object(value ?? {});
      const sourceId = optionalPositiveInt(raw.sourceId, "sourceId");
      const syncStatus = optionalString(raw.syncStatus, "syncStatus") as
        | ExternalLinkSyncStatus
        | undefined;
      const wmsEntityType = optionalString(raw.wmsEntityType, "wmsEntityType");
      const wmsEntityId = optionalPositiveInt(raw.wmsEntityId, "wmsEntityId");
      return ipcSuccess(
        service().listExternalLinks({
          ...(sourceId !== undefined ? { sourceId } : {}),
          ...(syncStatus !== undefined ? { syncStatus } : {}),
          ...(wmsEntityType !== undefined ? { wmsEntityType } : {}),
          ...(wmsEntityId !== undefined ? { wmsEntityId } : {}),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INTEGRATION_WRITEBACKS_LIST, (_event, value: unknown) => {
    try {
      const raw = object(value ?? {});
      const sourceId = optionalPositiveInt(raw.sourceId, "sourceId");
      const status = optionalString(raw.status, "status") as
        | IntegrationWritebackStatus
        | undefined;
      return ipcSuccess(
        service().listWritebacks({
          ...(sourceId !== undefined ? { sourceId } : {}),
          ...(status !== undefined ? { status } : {}),
        }),
      );
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INTEGRATION_MOCK_SALES_ORDER_SYNC, (_event, value: unknown) => {
    try {
      assertDevFixtureAllowed();
      return ipcSuccess(service().runMockErpSalesOrderSync(asMockSyncInput(object(value))));
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(
    IpcChannels.INTEGRATION_MOCK_WRITEBACK_RUN,
    (_event, writebackId: unknown, outcome: unknown, errorMessage: unknown) => {
      try {
        assertDevFixtureAllowed();
        const id = positiveInt(writebackId, "writebackId");
        const resolvedOutcome = outcome === "failed" ? "failed" : "success";
        return ipcSuccess(
          service().executeMockWriteback(
            id,
            resolvedOutcome,
            optionalString(errorMessage, "errorMessage"),
          ),
        );
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(
    IpcChannels.INTEGRATION_MOCK_SET_FIXTURE_STATUS,
    (_event, externalRef: unknown, fixtureStatus: unknown) => {
      try {
        assertDevFixtureAllowed();
        if (typeof externalRef !== "string" || externalRef.trim() === "") {
          throw new ValidationError("externalRef is required");
        }
        if (typeof fixtureStatus !== "string" || fixtureStatus.trim() === "") {
          throw new ValidationError("fixtureStatus is required");
        }
        service().setFixtureOrderStatus(externalRef, fixtureStatus);
        return ipcSuccess({ ok: true as const });
      } catch (error) {
        return ipcFailure(error);
      }
    },
  );

  ipcMain.handle(IpcChannels.INTEGRATION_EXPORT_JOBS, async () => {
    try {
      const result = await dialog.showSaveDialog({
        title: nativeT("electron.dialog.exportIntegrationJobs"),
        defaultPath: "integration-jobs.csv",
        filters: [filterCsv()],
      });
      if (result.canceled || !result.filePath) {
        return ipcSuccess({ canceled: true as const });
      }
      const jobs = service().listJobs();
      const lines: string[] = [
        "\uFEFF",
        inventoryAuditCsvLine([
          "Job No", "Source Id", "Direction", "Entity Type", "Trigger", "Status",
          "Started At", "Completed At", "Received", "Created", "Updated",
          "Unchanged", "Conflict", "Failed", "Error Summary",
        ]),
      ];
      for (const job of jobs) {
        lines.push(
          inventoryAuditCsvLine([
            job.job_no, job.source_id, job.direction, job.entity_type,
            job.trigger_type, job.status, job.started_at, job.completed_at,
            job.received_count, job.created_count, job.updated_count,
            job.unchanged_count, job.conflict_count, job.failed_count,
            job.error_summary,
          ]),
        );
      }
      const bytes = writeCsvAtomically(result.filePath, lines);
      return ipcSuccess({ canceled: false as const, path: result.filePath, bytes, rows: jobs.length });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INTEGRATION_EXPORT_LINKS, async () => {
    try {
      const result = await dialog.showSaveDialog({
        title: nativeT("electron.dialog.exportExternalEntityLinks"),
        defaultPath: "external-entity-links.csv",
        filters: [filterCsv()],
      });
      if (result.canceled || !result.filePath) {
        return ipcSuccess({ canceled: true as const });
      }
      const links = service().listExternalLinks();
      const lines: string[] = [
        "\uFEFF",
        inventoryAuditCsvLine([
          "Source Id", "External Type", "External Id", "External Ref", "External Line",
          "Revision", "External Status", "WMS Type", "WMS Id", "Sync Status",
          "First Synced", "Last Synced",
        ]),
      ];
      for (const link of links) {
        lines.push(
          inventoryAuditCsvLine([
            link.source_id, link.external_entity_type, link.external_entity_id,
            link.external_ref, link.external_line_id, link.external_revision,
            link.external_status, link.wms_entity_type, link.wms_entity_id,
            link.sync_status, link.first_synced_at, link.last_synced_at,
          ]),
        );
      }
      const bytes = writeCsvAtomically(result.filePath, lines);
      return ipcSuccess({ canceled: false as const, path: result.filePath, bytes, rows: links.length });
    } catch (error) {
      return ipcFailure(error);
    }
  });

  ipcMain.handle(IpcChannels.INTEGRATION_EXPORT_WRITEBACKS, async () => {
    try {
      const result = await dialog.showSaveDialog({
        title: nativeT("electron.dialog.exportWritebacks"),
        defaultPath: "integration-writebacks.csv",
        filters: [filterCsv()],
      });
      if (result.canceled || !result.filePath) {
        return ipcSuccess({ canceled: true as const });
      }
      const rows = service().listWritebacks();
      const lines: string[] = [
        "\uFEFF",
        inventoryAuditCsvLine([
          "Writeback No", "Source Id", "External Type", "External Id", "External Ref",
          "Event Type", "Status", "Attempts", "Last Attempt", "Next Retry", "Last Error",
        ]),
      ];
      for (const row of rows) {
        lines.push(
          inventoryAuditCsvLine([
            row.writeback_no, row.source_id, row.external_entity_type,
            row.external_entity_id, row.external_ref, row.event_type, row.status,
            row.attempt_count, row.last_attempt_at, row.next_retry_at, row.last_error,
          ]),
        );
      }
      const bytes = writeCsvAtomically(result.filePath, lines);
      return ipcSuccess({ canceled: false as const, path: result.filePath, bytes, rows: rows.length });
    } catch (error) {
      return ipcFailure(error);
    }
  });
}
