import type { SqliteDatabase } from "../../db/connection.js";
import { CycleCountApprovalService } from "./CycleCountApprovalService.js";
import { CycleCountMetricsService } from "./CycleCountMetricsService.js";
import { CycleCountPlanService } from "./CycleCountPlanService.js";
import { CycleCountPolicyService } from "./CycleCountPolicyService.js";
import { CycleCountTaskService } from "./CycleCountTaskService.js";

export class CycleCountService {
  readonly policies: CycleCountPolicyService;
  readonly plans: CycleCountPlanService;
  readonly tasks: CycleCountTaskService;
  readonly approvals: CycleCountApprovalService;
  readonly metrics: CycleCountMetricsService;

  constructor(db: SqliteDatabase) {
    this.policies = new CycleCountPolicyService(db);
    this.plans = new CycleCountPlanService(db);
    this.tasks = new CycleCountTaskService(db);
    this.approvals = new CycleCountApprovalService(db);
    this.metrics = new CycleCountMetricsService(db);
  }
}

export * from "./cycleCountTypes.js";
export * from "./cycleCountPermissions.js";
export { CycleCountPolicyService } from "./CycleCountPolicyService.js";
export { CycleCountPlanService } from "./CycleCountPlanService.js";
export { CycleCountTaskService } from "./CycleCountTaskService.js";
export { CycleCountApprovalService } from "./CycleCountApprovalService.js";
export { CycleCountMetricsService } from "./CycleCountMetricsService.js";
export { CycleCountRiskService } from "./CycleCountRiskService.js";
export {
  CycleCountExportService,
  escapeExcelText,
} from "./CycleCountExportService.js";
