import type { SqliteDatabase } from "../../db/index.js";
import { ReportDefinitionService, ReportRunService } from "./ReportRunService.js";
import { ReportDatasetService } from "./ReportDatasetService.js";
import { ReportExportService, ReportSavedService } from "./ReportExportService.js";

export * from "./reportTypes.js";
export * from "./reportPermissions.js";
export * from "./reportRegistry.js";
export * from "./reportDateRange.js";

export class WarehouseReportsService {
  readonly definitions: ReportDefinitionService;
  readonly runs: ReportRunService;
  readonly datasets: ReportDatasetService;
  readonly exporter: ReportExportService;
  readonly saved: ReportSavedService;

  constructor(db: SqliteDatabase) {
    this.definitions = new ReportDefinitionService(db);
    this.runs = new ReportRunService(db);
    this.datasets = new ReportDatasetService(db);
    this.exporter = new ReportExportService(db);
    this.saved = new ReportSavedService(db);
    this.definitions.seedCatalog();
  }
}
