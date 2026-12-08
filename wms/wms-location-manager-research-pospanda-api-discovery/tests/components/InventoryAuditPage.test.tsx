/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../src/i18n/index.js";
import type { IpcResult } from "../../src/shared/ipc.js";
import { InventoryAuditPage } from "../../src/ui/InventoryAuditPage";
import type { WarehouseMapClient } from "../../src/ui/wmsApiClient";
import type {
  AuditAnomaly,
  AuditAnomalyPage,
} from "../../src/services/inventoryAudit/inventoryAuditAnomalyTypes.js";
import type {
  ExternalEntityLink,
  IntegrationJob,
  IntegrationSource,
  IntegrationWriteback,
} from "../../src/services/integration/integrationTypes.js";

afterEach(() => {
  cleanup();
});

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

function emptyPage() {
  return { rows: [], page: 1, pageSize: 100, totalRows: 0, pageCount: 1 };
}

function sampleSources(): IntegrationSource[] {
  return [
    {
      id: 1,
      source_code: "MOCK-ERP",
      source_name: "Mock ERP",
      source_type: "erp",
      connection_mode: "mock",
      is_active: 1,
      adapter_code: null,
      config_json: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
  ];
}

function sampleAnomalyPage(): AuditAnomalyPage {
  const row: AuditAnomaly = {
    id: 1,
    scan_run_id: null,
    anomaly_type: "quantity_equation_broken",
    severity: "critical",
    status: "open",
    entity_type: null,
    entity_id: null,
    product_id: 1,
    warehouse_id: null,
    location_id: 1,
    batch_no: null,
    transaction_id: 5,
    source_type: "inbound_order",
    source_id: 1,
    source_ref: "IN-1",
    integration_source_id: null,
    external_ref: null,
    detected_at: "2026-01-01T00:00:00.000Z",
    first_detected_at: "2026-01-01T00:00:00.000Z",
    last_detected_at: "2026-01-01T00:00:00.000Z",
    details_json: null,
    recommended_action: "Investigate the ledger row.",
    resolved_at: null,
    resolution_note: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
  return {
    rows: [row],
    page: 1,
    pageSize: 100,
    totalRows: 1,
    pageCount: 1,
    nextCursor: null,
    prevCursor: null,
    hasMore: false,
  };
}

function sampleJobs(): IntegrationJob[] {
  return [
    {
      id: 1,
      job_no: "INTJOB-20260101-000001",
      source_id: 1,
      direction: "inbound",
      entity_type: "sales_order",
      trigger_type: "manual",
      status: "completed",
      started_at: "2026-01-01T00:00:00.000Z",
      completed_at: "2026-01-01T00:00:01.000Z",
      received_count: 1,
      created_count: 1,
      updated_count: 0,
      unchanged_count: 0,
      ignored_count: 0,
      conflict_count: 0,
      failed_count: 0,
      payload_hash: null,
      error_summary: null,
      created_by: null,
      created_at: "2026-01-01T00:00:00.000Z",
    },
  ];
}

function sampleLinks(): ExternalEntityLink[] {
  return [
    {
      id: 1,
      source_id: 1,
      external_entity_type: "sales_order",
      external_entity_id: "SO-1",
      external_ref: "SO-1",
      external_line_id: null,
      external_revision: null,
      external_status: null,
      wms_entity_type: "outbound_order",
      wms_entity_id: 1,
      wms_line_id: null,
      payload_hash: null,
      sync_status: "created",
      first_synced_at: "2026-01-01T00:00:00.000Z",
      last_synced_at: "2026-01-01T00:00:00.000Z",
      last_job_id: 1,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
  ];
}

function sampleWritebacks(): IntegrationWriteback[] {
  return [
    {
      id: 1,
      writeback_no: "INTWB-20260101-000001",
      source_id: 1,
      integration_job_id: null,
      external_entity_type: "sales_order",
      external_entity_id: "SO-1",
      external_ref: "SO-1",
      external_line_id: null,
      wms_entity_type: "outbound_order",
      wms_entity_id: 1,
      event_type: "status_update",
      status: "pending",
      attempt_count: 0,
      payload_hash: null,
      last_attempt_at: null,
      next_retry_at: null,
      acknowledged_at: null,
      last_error: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
  ];
}

function createClient(
  overrides: Partial<WarehouseMapClient> = {},
): WarehouseMapClient {
  return {
    listWarehouses: vi.fn(async () => ok([])),
    listAisles: vi.fn(),
    listZones: vi.fn(),
    getZoneView: vi.fn(),
    getLocationDetail: vi.fn(),
    searchProducts: vi.fn(),
    findProductByBarcode: vi.fn(),
    listProducts: vi.fn(async () => ok([])),
    createProduct: vi.fn(),
    updateProduct: vi.fn(),
    deleteProduct: vi.fn(),
    runWarehouseAudit: vi.fn(),
    exportWarehouseAuditCsv: vi.fn(),
    estimateLabels: vi.fn(),
    previewLabels: vi.fn(),
    exportLabelsPdf: vi.fn(),
    printLabels: vi.fn(),
    listPrinters: vi.fn(),
    pickProductImportFile: vi.fn(),
    parseProductImportFile: vi.fn(),
    previewProductImport: vi.fn(),
    commitProductImport: vi.fn(),
    exportProductImportErrors: vi.fn(),
    inventoryAuditFilterOptions: vi.fn(async () =>
      ok({
        warehouses: [],
        products: [{ id: 1, reference: "905008", name: "LED A60" }],
        locations: [{ id: 1, location_code: "A-01-01", warehouse_id: 1 }],
        transactionTypes: [],
        sourceTypes: [],
        operators: [],
      }),
    ),
    inventoryAuditTransactionsPage: vi.fn(async () => ok(emptyPage())),
    inventoryAuditEventsPage: vi.fn(async () => ok(emptyPage())),
    integrationSourcesList: vi.fn(async () => ok(sampleSources())),
    auditAnomalyScanList: vi.fn(async () => ok([])),
    auditAnomalyList: vi.fn(async () => ok(sampleAnomalyPage())),
    integrationJobsList: vi.fn(async () => ok(sampleJobs())),
    integrationLinksList: vi.fn(async () => ok(sampleLinks())),
    integrationWritebacksList: vi.fn(async () => ok(sampleWritebacks())),
    ...overrides,
  };
}

describe("InventoryAuditPage", () => {
  it("renders all six tabs", async () => {
    const client = createClient();
    render(<InventoryAuditPage client={client} />, { wrapper: I18nProvider });

    expect(screen.getByRole("tab", { name: "交易" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "事件" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "异常" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "集成任务" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "外部关联" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "回写" })).toBeTruthy();
  });

  it("loads and displays anomalies on the anomalies tab", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<InventoryAuditPage client={client} />, { wrapper: I18nProvider });

    await user.click(screen.getByRole("tab", { name: "异常" }));
    await waitFor(() => {
      expect(client.auditAnomalyList).toHaveBeenCalled();
    });
    await screen.findByText("IN-1");
    expect(screen.getAllByText("严重").length).toBeGreaterThan(0);
  });

  it("loads and displays integration jobs on the jobs tab", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<InventoryAuditPage client={client} />, { wrapper: I18nProvider });

    await user.click(screen.getByRole("tab", { name: "集成任务" }));
    await waitFor(() => {
      expect(client.integrationJobsList).toHaveBeenCalled();
    });
    await screen.findByText("INTJOB-20260101-000001");
  });

  it("loads and displays external links on the links tab", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<InventoryAuditPage client={client} />, { wrapper: I18nProvider });

    await user.click(screen.getByRole("tab", { name: "外部关联" }));
    await waitFor(() => {
      expect(client.integrationLinksList).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.getAllByText("SO-1").length).toBeGreaterThan(0);
    });
  });

  it("loads and displays writebacks on the writebacks tab", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<InventoryAuditPage client={client} />, { wrapper: I18nProvider });

    await user.click(screen.getByRole("tab", { name: "回写" }));
    await waitFor(() => {
      expect(client.integrationWritebacksList).toHaveBeenCalled();
    });
    await screen.findByText("INTWB-20260101-000001");
  });
});
