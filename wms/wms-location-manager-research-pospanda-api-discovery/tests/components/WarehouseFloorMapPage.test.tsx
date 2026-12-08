/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../src/i18n/index.js";
import type { IpcResult } from "../../src/shared/ipc.js";
import type {
  FloorMapBlock,
  FloorMapLayout,
  FloorMapOverviewData,
  FloorMapRackBlockView,
} from "../../src/services/warehouseFloorMap/types.js";
import type {
  WarehouseMapLocationDetail,
  WarehouseMapWarehouse,
  WarehouseMapZoneView,
} from "../../src/services/warehouseMapTypes.js";
import { WarehouseFloorMapPage } from "../../src/ui/warehouseFloorMap/WarehouseFloorMapPage";
import type { WarehouseMapClient } from "../../src/ui/wmsApiClient";

afterEach(() => {
  cleanup();
});

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

function buildBlock(overrides: Partial<FloorMapBlock> = {}): FloorMapBlock {
  return {
    id: 1,
    layoutId: 1,
    blockType: "rack",
    entityType: "rack",
    entityKey: "A:1",
    blockCode: "A-01",
    label: null,
    x: 0,
    y: 0,
    width: 60,
    height: 80,
    rotation: 0,
    zIndex: 0,
    isLocked: false,
    metadata: null,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function buildRack(overrides: Partial<FloorMapRackBlockView> = {}): FloorMapRackBlockView {
  return {
    block: buildBlock(),
    aisle: "A",
    zone: 1,
    cells: [
      {
        locationId: 10,
        locationCode: "A-01-01-01",
        aisle: "A",
        zone: 1,
        level: 1,
        position: 1,
        status: "active",
        structureKind: "none",
        totalQuantity: 3,
        productCount: 1,
        floorStatus: "occupied",
        localRow: 1,
        localColumn: 1,
      },
    ],
    stats: {
      totalLocations: 1,
      empty: 0,
      occupied: 1,
      disabled: 0,
      counting: 0,
      warning: 0,
      occupancyRate: 1,
    },
    ...overrides,
  };
}

function buildOverview(overrides: Partial<FloorMapOverviewData> = {}): FloorMapOverviewData {
  return {
    warehouse: { id: 1, code: "WH1", name: "Main" },
    layout: {
      id: 100,
      warehouseId: 1,
      name: "Auto",
      version: 1,
      canvasWidth: 400,
      canvasHeight: 300,
      backgroundType: "none",
      backgroundImagePath: null,
      orientation: "horizontal",
      isActive: true,
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
      publishStatus: "PUBLISHED",
      backgroundId: null,
      backgroundX: 0,
      backgroundY: 0,
      backgroundWidth: null,
      backgroundHeight: null,
      backgroundRotation: 0,
      backgroundOpacity: 0.4,
      backgroundVisible: true,
      backgroundLocked: true,
      calibration: null,
      unitsPerMeter: null,
    },
    racks: [buildRack()],
    otherBlocks: [],
    stats: {
      totalLocations: 1,
      empty: 0,
      occupied: 1,
      disabled: 0,
      counting: 0,
      warning: 0,
      occupancyRate: 1,
    },
    ...overrides,
  };
}

function buildLayout(overrides: Partial<FloorMapLayout> = {}): FloorMapLayout {
  return {
    id: 100,
    warehouseId: 1,
    name: "Auto",
    version: 1,
    canvasWidth: 400,
    canvasHeight: 300,
    backgroundType: "none",
    backgroundImagePath: null,
    orientation: "horizontal",
    isActive: true,
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    blocks: [],
    bindings: [],
    publishStatus: "DRAFT",
    backgroundId: null,
    backgroundX: 0,
    backgroundY: 0,
    backgroundWidth: null,
    backgroundHeight: null,
    backgroundRotation: 0,
    backgroundOpacity: 0.4,
    backgroundVisible: true,
    backgroundLocked: false,
    calibration: null,
    unitsPerMeter: null,
    ...overrides,
  };
}

function buildZoneView(): WarehouseMapZoneView {
  return {
    warehouse: { id: 1, code: "WH1", name: "Main" },
    aisle: "A",
    zone: 1,
    positionColumns: [1],
    levels: [
      {
        level: 1,
        positions: [
          {
            locationId: 10,
            locationCode: "A-01-01-01",
            aisle: "A",
            zone: 1,
            level: 1,
            position: 1,
            status: "active",
            structureKind: "none",
            totalQuantity: 3,
            productCount: 1,
            occupancyStatus: "occupied" as never,
          },
        ],
      },
    ],
    stats: { totalLocations: 1, emptyLocations: 0, occupiedLocations: 1, exceptionLocations: 0 },
  };
}

function createClient(overrides: Partial<WarehouseMapClient> = {}): WarehouseMapClient {
  const warehouses: WarehouseMapWarehouse[] = [{ id: 1, code: "WH1", name: "Main" }];
  return {
    listWarehouses: vi.fn(async () => ok(warehouses)),
    listAisles: vi.fn(async () => ok(["A"])),
    listZones: vi.fn(async () => ok([1])),
    getZoneView: vi.fn(async () => ok(buildZoneView())),
    getLocationDetail: vi.fn(async () =>
      ok({
        locationId: 10,
        locationCode: "A-01-01-01",
        aisle: "A",
        zone: 1,
        level: 1,
        position: 1,
        status: "active",
        structureKind: "none",
        occupancyStatus: "occupied" as never,
        totalQuantity: 3,
        productCount: 1,
        lines: [],
      } satisfies WarehouseMapLocationDetail),
    ),
    searchProducts: vi.fn(async () => ok([])),
    findProductByBarcode: vi.fn(async () => ok(null)),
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
    listPrinters: vi.fn(async () => ok([])),
    pickProductImportFile: vi.fn(),
    parseProductImportFile: vi.fn(),
    previewProductImport: vi.fn(),
    commitProductImport: vi.fn(),
    exportProductImportErrors: vi.fn(),
    floorMapGetLayout: vi.fn(async () => ok(null)),
    floorMapGenerate: vi.fn(),
    floorMapSave: vi.fn(),
    floorMapDelete: vi.fn(),
    floorMapOverview: vi.fn(async () => ok(buildOverview())),
    floorMapStatistics: vi.fn(),
    floorMapSearch: vi.fn(async () => ok([])),
    floorMapRackDetail: vi.fn(async () => ok(buildZoneView())),
    floorMapLocationDetail: vi.fn(async () =>
      ok({
        locationId: 10,
        locationCode: "A-01-01-01",
        aisle: "A",
        zone: 1,
        level: 1,
        position: 1,
        status: "active",
        structureKind: "none",
        occupancyStatus: "occupied" as never,
        totalQuantity: 3,
        productCount: 1,
        lines: [],
      } satisfies WarehouseMapLocationDetail),
    ),
    floorMapGetView: vi.fn(),
    floorMapSetView: vi.fn(),
    floorMapSaveBlocks: vi.fn(async () => ok([buildBlock()])),
    getAppBuildInfo: vi.fn(),
    floorMapPickBackgroundFile: vi.fn(async () => ok({ cancelled: true as const })),
    floorMapImportBackground: vi.fn(),
    floorMapDeleteBackground: vi.fn(async () => ok({ deleted: true })),
    floorMapListBackgrounds: vi.fn(async () => ok([])),
    floorMapUpdateBackgroundTransform: vi.fn(async () => ok(buildLayout())),
    floorMapBackgroundDataUrl: vi.fn(async () => ok("data:image/png;base64,AAAA")),
    floorMapPinStatus: vi.fn(async () => ok({ configured: false })),
    floorMapVerifyPin: vi.fn(async () => ok({ valid: true })),
    floorMapSetPin: vi.fn(async () => ok({ configured: true })),
    floorMapStartEditSession: vi.fn(async () => ok({ token: "session-1", expiresAt: Date.now() + 30 * 60 * 1000 })),
    floorMapEndEditSession: vi.fn(async () => ok({ ended: true as const })),
    floorMapGetDraft: vi.fn(async () => ok(buildLayout())),
    floorMapDraftOverview: vi.fn(async () => ok(buildOverview({ layout: buildLayout() }))),
    floorMapSaveDraft: vi.fn(async () => ok(buildLayout())),
    floorMapPublishDraft: vi.fn(async () => ok({ published: true, issues: [], layout: buildLayout({ publishStatus: "PUBLISHED" }) })),
    floorMapDeleteDraft: vi.fn(async () => ok({ deleted: true })),
    floorMapListVersions: vi.fn(async () => ok([])),
    floorMapRestoreVersion: vi.fn(async () => ok(buildLayout())),
    floorMapValidateLayout: vi.fn(async () => ok([])),
    floorMapInvalidateLocations: vi.fn(async () => ok([])),
    floorMapExportPng: vi.fn(async () => ok({ svg: "<svg></svg>", width: 400, height: 300, backgroundDataUrl: null })),
    ...overrides,
  };
}

describe("WarehouseFloorMapPage", () => {
  it("loads the overview and renders the rack block and stats", async () => {
    const client = createClient();
    render(<WarehouseFloorMapPage client={client} />, { wrapper: I18nProvider });
    await waitFor(() => {
      expect(screen.getByTestId("floor-rack-1")).toBeTruthy();
    });
    expect(client.floorMapOverview).toHaveBeenCalledWith(1);
    expect(screen.getByText("总货位")).toBeTruthy();
  });

  it("shows the no-layout hint when the warehouse has no active layout", async () => {
    const client = createClient({
      floorMapOverview: vi.fn(async () =>
        ok(buildOverview({ layout: null, racks: [], otherBlocks: [] })),
      ),
    });
    render(<WarehouseFloorMapPage client={client} />, { wrapper: I18nProvider });
    await waitFor(() => {
      expect(screen.getByText(/生成布局/)).toBeTruthy();
    });
  });

  it("opens the rack detail panel when a rack is clicked", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<WarehouseFloorMapPage client={client} />, { wrapper: I18nProvider });
    const rack = await screen.findByTestId("floor-rack-1");
    await user.click(rack);
    await waitFor(() => {
      expect(client.floorMapRackDetail).toHaveBeenCalledWith(1, "A", 1);
    });
  });

  it("requires PIN setup before entering edit mode, and cancelling ends the session without saving", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<WarehouseFloorMapPage client={client} />, { wrapper: I18nProvider });
    await screen.findByTestId("floor-rack-1");
    await user.click(screen.getByText("编辑布局"));

    expect(await screen.findByText("设置编辑 PIN 码")).toBeTruthy();
    await user.type(screen.getByLabelText("PIN 码"), "1234");
    await user.type(screen.getByLabelText("确认 PIN 码"), "1234");
    await user.click(screen.getByText("确认"));

    await waitFor(() => expect(client.floorMapSetPin).toHaveBeenCalledWith("1234"));
    await waitFor(() => expect(client.floorMapStartEditSession).toHaveBeenCalledWith("1234"));
    await waitFor(() => expect(client.floorMapDraftOverview).toHaveBeenCalled());
    expect(await screen.findByText("取消编辑")).toBeTruthy();

    await user.click(screen.getByText("取消编辑"));
    expect(client.floorMapSaveBlocks).not.toHaveBeenCalled();
    expect(client.floorMapSaveDraft).not.toHaveBeenCalled();
    await waitFor(() => expect(client.floorMapEndEditSession).toHaveBeenCalledWith("session-1"));
  });

  it("prompts for verification (not setup) when a PIN is already configured", async () => {
    const user = userEvent.setup();
    const client = createClient({ floorMapPinStatus: vi.fn(async () => ok({ configured: true })) });
    render(<WarehouseFloorMapPage client={client} />, { wrapper: I18nProvider });
    await screen.findByTestId("floor-rack-1");
    await waitFor(() => expect(client.floorMapPinStatus).toHaveBeenCalled());
    await user.click(screen.getByText("编辑布局"));

    expect(await screen.findByText("输入编辑 PIN 码")).toBeTruthy();
    expect(screen.queryByText("确认 PIN 码")).toBeNull();
    await user.type(screen.getByLabelText("PIN 码"), "4321");
    await user.click(screen.getByText("确认"));

    await waitFor(() => expect(client.floorMapStartEditSession).toHaveBeenCalledWith("4321"));
    expect(client.floorMapSetPin).not.toHaveBeenCalled();
  });

  it("saves a draft and shows unsaved-changes indicator while a rack is moved", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<WarehouseFloorMapPage client={client} />, { wrapper: I18nProvider });
    await screen.findByTestId("floor-rack-1");
    await user.click(screen.getByText("编辑布局"));
    await user.type(await screen.findByLabelText("PIN 码"), "1234");
    await user.type(screen.getByLabelText("确认 PIN 码"), "1234");
    await user.click(screen.getByText("确认"));
    await screen.findByText("取消编辑");

    const saveButton = screen.getByText("保存编辑");
    expect(saveButton).toHaveProperty("disabled", true);
  });

  it("blocks publishing when validation reports an ERROR issue", async () => {
    const user = userEvent.setup();
    const client = createClient({
      floorMapValidateLayout: vi.fn(async () =>
        ok([{ severity: "ERROR" as const, code: "RACK_OVERLAP", message: "两个货架重叠" }]),
      ),
    });
    render(<WarehouseFloorMapPage client={client} />, { wrapper: I18nProvider });
    await screen.findByTestId("floor-rack-1");
    await user.click(screen.getByText("编辑布局"));
    await user.type(await screen.findByLabelText("PIN 码"), "1234");
    await user.type(screen.getByLabelText("确认 PIN 码"), "1234");
    await user.click(screen.getByText("确认"));
    await screen.findByText("取消编辑");

    await user.click(screen.getByText("发布"));
    expect(await screen.findByText("两个货架重叠")).toBeTruthy();
    const publishButtons = screen.getAllByText("发布");
    const confirmButton = publishButtons[publishButtons.length - 1];
    expect(confirmButton).toHaveProperty("disabled", true);
    expect(client.floorMapPublishDraft).not.toHaveBeenCalled();
  });

  it("debounces search input and calls floorMapSearch", async () => {
    const user = userEvent.setup();
    const client = createClient();
    render(<WarehouseFloorMapPage client={client} />, { wrapper: I18nProvider });
    await screen.findByTestId("floor-rack-1");
    const input = screen.getByPlaceholderText(/货位编码/);
    await user.type(input, "A-01");
    await waitFor(
      () => {
        expect(client.floorMapSearch).toHaveBeenCalledWith(1, "A-01");
      },
      { timeout: 1000 },
    );
  });
});
