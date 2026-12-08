/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../src/i18n/index.js";
import type { IpcResult } from "../../src/shared/ipc.js";
import type { AppBuildInfo } from "../../src/shared/appBuildInfo.js";
import { SettingsPage } from "../../src/ui/SettingsPage";
import type { WarehouseMapClient } from "../../src/ui/wmsApiClient";

afterEach(() => {
  cleanup();
});

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data };
}

function buildInfo(overrides: Partial<AppBuildInfo> = {}): AppBuildInfo {
  return {
    appVersion: "0.2.0",
    productName: "WMS Location Manager",
    gitCommit: "abc1234",
    builtAt: "2026-07-21T00:00:00.000Z",
    electronVersion: "31.0.0",
    chromeVersion: "126.0.0",
    nodeVersion: "20.15.0",
    schemaMigrations: ["001_init", "018_warehouse_map_background_and_versions"],
    ...overrides,
  };
}

describe("SettingsPage About section", () => {
  it("shows build info fetched from getAppBuildInfo", async () => {
    const client = { getAppBuildInfo: vi.fn(async () => ok(buildInfo())) } as unknown as WarehouseMapClient;
    render(<SettingsPage client={client} />, { wrapper: I18nProvider });
    await waitFor(() => expect(screen.getByText("0.2.0")).toBeTruthy());
    expect(screen.getByText("abc1234")).toBeTruthy();
    expect(client.getAppBuildInfo).toHaveBeenCalled();
  });

  it("toggles the migrations list", async () => {
    const user = userEvent.setup();
    const client = { getAppBuildInfo: vi.fn(async () => ok(buildInfo())) } as unknown as WarehouseMapClient;
    render(<SettingsPage client={client} />, { wrapper: I18nProvider });
    await screen.findByText("0.2.0");
    expect(screen.queryByText("018_warehouse_map_background_and_versions")).toBeNull();
    await user.click(screen.getByText("查看迁移列表"));
    expect(screen.getByText("018_warehouse_map_background_and_versions")).toBeTruthy();
  });
});
