import type { SqliteDatabase } from "../../db/index.js";
import { OperationsPolicyService } from "./OperationsPolicyService.js";
import { OperationsAlertEngine } from "./OperationsAlertEngine.js";
import { OperationsAlertRunService } from "./OperationsAlertRunService.js";
import { OperationsAlertWorkflowService } from "./OperationsAlertWorkflowService.js";
import { OperationsMetricsService } from "./OperationsMetricsService.js";
import { OperationsExportService } from "./OperationsExportService.js";

export * from "./operationsTypes.js";
export * from "./operationsPermissions.js";

export class OperationsDashboardService {
  readonly policies: OperationsPolicyService;
  readonly engine: OperationsAlertEngine;
  readonly runs: OperationsAlertRunService;
  readonly alerts: OperationsAlertWorkflowService;
  readonly metrics: OperationsMetricsService;
  readonly exporter: OperationsExportService;

  constructor(db: SqliteDatabase) {
    this.policies = new OperationsPolicyService(db);
    this.engine = new OperationsAlertEngine(db);
    this.runs = new OperationsAlertRunService(db);
    this.alerts = new OperationsAlertWorkflowService(db);
    this.metrics = new OperationsMetricsService(db);
    this.exporter = new OperationsExportService(db);
  }
}
