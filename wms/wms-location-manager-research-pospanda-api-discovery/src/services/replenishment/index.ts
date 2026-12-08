import type { SqliteDatabase } from "../../db/connection.js";
import { ReplenishmentExecutionService, ReplenishmentTaskService } from "./ReplenishmentExecutionService.js";
import { ReplenishmentMetricsService } from "./ReplenishmentMetricsService.js";
import { ReplenishmentPlanningService } from "./ReplenishmentPlanningService.js";
import { ReplenishmentPolicyService } from "./ReplenishmentPolicyService.js";
import { ReplenishmentDemandService } from "./ReplenishmentDemandService.js";

export class ReplenishmentService {
  readonly policies: ReplenishmentPolicyService;
  readonly demand: ReplenishmentDemandService;
  readonly planning: ReplenishmentPlanningService;
  readonly tasks: ReplenishmentTaskService;
  readonly execution: ReplenishmentExecutionService;
  readonly metrics: ReplenishmentMetricsService;

  constructor(db: SqliteDatabase) {
    this.policies = new ReplenishmentPolicyService(db);
    this.demand = new ReplenishmentDemandService(db);
    this.planning = new ReplenishmentPlanningService(db);
    this.tasks = new ReplenishmentTaskService(db);
    this.execution = new ReplenishmentExecutionService(db);
    this.metrics = new ReplenishmentMetricsService(db);
  }
}

export * from "./replenishmentTypes.js";
export * from "./replenishmentPermissions.js";
export {
  assertNotReplenishmentLegacyBypass,
  recordReplenishmentLegacyBypassAttempt,
} from "./legacyReplenishmentGuard.js";
export { ReplenishmentPolicyService } from "./ReplenishmentPolicyService.js";
export { ReplenishmentDemandService } from "./ReplenishmentDemandService.js";
export { ReplenishmentPlanningService } from "./ReplenishmentPlanningService.js";
export {
  ReplenishmentTaskService,
  ReplenishmentExecutionService,
} from "./ReplenishmentExecutionService.js";
export { ReplenishmentMetricsService } from "./ReplenishmentMetricsService.js";
