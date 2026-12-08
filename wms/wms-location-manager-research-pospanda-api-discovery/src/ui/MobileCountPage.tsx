import { useCallback, useEffect, useState } from "react";
import { formatDateTime } from "../i18n/translateCode.js";
import { useTranslation } from "../i18n/useTranslation.js";
import type { LanguageCode } from "../i18n/types.js";
import {
  getWarehouseMapClient,
  userFacingError,
} from "./wmsApiClient.js";
import type { MobileApiSettings } from "../services/mobile/mobileTypes.js";
import { DEFAULT_MOBILE_API_SETTINGS } from "../services/mobile/mobileTypes.js";
import type { MobileServerStatus } from "../services/mobile/MobileHttpServer.js";
import type {
  MobileReadinessReport,
  ReadinessLevel,
} from "../services/mobile/MobileReadinessService.js";
import type { IpcResult } from "../shared/ipc.js";

type DeviceRow = {
  id: number;
  device_id: string;
  device_name: string | null;
  last_app_version: string | null;
  last_seen_at: string | null;
  status: string;
  allow_use: number;
};

type QrResult = {
  payload: Record<string, unknown>;
  json: string;
  dataUrl: string;
  includesToken: boolean;
};

type MobilePageApi = ReturnType<typeof getWarehouseMapClient> & {
  mobileGetSettings: () => Promise<IpcResult<MobileApiSettings>>;
  mobileSaveSettings: (
    s: MobileApiSettings,
  ) => Promise<IpcResult<{ settings: MobileApiSettings; status: MobileServerStatus }>>;
  mobileGenerateToken: () => Promise<IpcResult<string>>;
  mobileServerStatus: () => Promise<IpcResult<MobileServerStatus>>;
  mobileServerRestart: () => Promise<IpcResult<MobileServerStatus>>;
  mobileQrPayload: (includeToken?: boolean) => Promise<IpcResult<QrResult>>;
  mobileReadiness: () => Promise<IpcResult<MobileReadinessReport>>;
  mobileListDevices: () => Promise<IpcResult<DeviceRow[]>>;
  mobileSetDeviceStatus: (input: unknown) => Promise<IpcResult<DeviceRow>>;
};

export function MobileCountPage() {
  const { t, language, setLanguage } = useTranslation();
  // Double-cast so required typed methods win over WarehouseMapClient's optional unknown stubs.
  const api = getWarehouseMapClient() as unknown as MobilePageApi;

  const [settings, setSettings] = useState<MobileApiSettings>(
    DEFAULT_MOBILE_API_SETTINGS,
  );
  const [status, setStatus] = useState<MobileServerStatus | null>(null);
  const [message, setMessage] = useState("");
  const [qr, setQr] = useState<QrResult | null>(null);
  const [includeTokenInQr, setIncludeTokenInQr] = useState(false);
  const [warehouses, setWarehouses] = useState<
    Array<{ id: number; code: string; name: string }>
  >([]);
  const [readiness, setReadiness] = useState<MobileReadinessReport | null>(
    null,
  );
  const [devices, setDevices] = useState<DeviceRow[]>([]);

  const refresh = useCallback(async () => {
    const [sRes, stRes, wRes, rRes, dRes] = await Promise.all([
      api.mobileGetSettings(),
      api.mobileServerStatus(),
      api.listWarehouses(),
      api.mobileReadiness(),
      api.mobileListDevices(),
    ]);
    if (sRes.ok) setSettings(sRes.data as MobileApiSettings);
    if (stRes.ok) setStatus(stRes.data as MobileServerStatus);
    if (wRes.ok) {
      setWarehouses(
        wRes.data.map((w) => ({ id: w.id, code: w.code, name: w.name })),
      );
    }
    if (rRes.ok) setReadiness(rRes.data as MobileReadinessReport);
    if (dRes.ok) setDevices(dRes.data as DeviceRow[]);
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function saveSettings() {
    setMessage("");
    const res = await api.mobileSaveSettings(settings);
    if (!res.ok) {
      setMessage(userFacingError(res));
      return;
    }
    const data = res.data as {
      settings: MobileApiSettings;
      status: MobileServerStatus;
    };
    setSettings(data.settings);
    setStatus(data.status);
    setMessage(t("mobileCount.saved"));
  }

  async function genToken() {
    const res = await api.mobileGenerateToken();
    if (res.ok) {
      setSettings((s) => ({ ...s, apiToken: res.data as string }));
    }
  }

  async function loadQr() {
    const res = await api.mobileQrPayload(includeTokenInQr);
    if (res.ok) setQr(res.data as QrResult);
    else setMessage(userFacingError(res));
  }

  function copyQrJson() {
    if (!qr?.json) return;
    void navigator.clipboard.writeText(qr.json);
    setMessage(t("mobileCount.qrCopied"));
  }

  function downloadQrPng() {
    if (!qr?.dataUrl) return;
    const a = document.createElement("a");
    a.href = qr.dataUrl;
    a.download = "siglow-quickcount-config.png";
    a.click();
  }

  function printQr() {
    if (!qr?.dataUrl) return;
    const w = window.open("", "_blank", "width=420,height=520");
    if (!w) return;
    w.document.write(
      `<html><head><title>QR</title></head><body style="text-align:center;font-family:sans-serif">
       <h2>SIGLOW QuickCount</h2>
       <img src="${qr.dataUrl}" style="width:280px;height:280px" />
       <p style="font-size:12px;word-break:break-all">${qr.payload.serverUrl ?? ""}</p>
       </body></html>`,
    );
    w.document.close();
    w.focus();
    w.print();
  }

  const primaryUrl =
    status?.serverUrls.find((u) => !u.includes("127.0.0.1")) ??
    status?.serverUrls[0] ??
    "";

  function readinessColor(level: ReadinessLevel): string {
    if (level === "ok") return "#1b7f3a";
    if (level === "warn") return "#a67c00";
    return "#b00020";
  }

  function readinessLabel(level: ReadinessLevel): string {
    if (level === "ok") return t("mobileCount.readinessOk");
    if (level === "warn") return t("mobileCount.readinessWarn");
    return t("mobileCount.readinessBlock");
  }

  async function setDeviceStatus(
    deviceId: string,
    action: "disable" | "enable",
  ) {
    setMessage("");
    const res = await api.mobileSetDeviceStatus({ deviceId, action });
    if (!res.ok) {
      setMessage(userFacingError(res));
      return;
    }
    setMessage(
      action === "disable"
        ? t("mobileCount.deviceDisabled")
        : t("mobileCount.deviceEnabled"),
    );
    await refresh();
  }

  function checkLabel(id: string): string {
    return t(`mobileCount.check_${id}`);
  }

  return (
    <div className="mobile-count-page" style={{ padding: 16 }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 12,
          flexWrap: "wrap",
        }}
      >
        <h1 style={{ margin: 0 }}>{t("mobileCount.title")}</h1>
        <label>
          {t("mobileCount.language")}{" "}
          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value as LanguageCode)}
          >
            <option value="zh-CN">{t("settings.languageZh")}</option>
            <option value="it-IT">{t("settings.languageIt")}</option>
          </select>
        </label>
      </div>
      {message ? <p className="muted">{message}</p> : null}

      {readiness ? (
        <section
          style={{
            border: `2px solid ${readinessColor(readiness.overall)}`,
            borderRadius: 8,
            padding: 16,
            marginBottom: 16,
            marginTop: 16,
          }}
        >
          <h2 style={{ marginTop: 0 }}>
            {t("mobileCount.readinessTitle")}{" "}
            <span style={{ color: readinessColor(readiness.overall) }}>
              [{readinessLabel(readiness.overall)}]
            </span>
          </h2>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
              gap: 8,
              fontSize: 14,
            }}
          >
            <div>
              {t("mobileCount.readinessService")}：
              {readiness.enabled
                ? readiness.running
                  ? t("mobileCount.running")
                  : t("mobileCount.stopped")
                : t("mobileCount.readinessDisabled")}
            </div>
            <div>
              {t("mobileCount.listenHost")}：
              <code>
                {readiness.listenHost}:{readiness.port}
              </code>
            </div>
            <div>
              {t("mobileCount.readinessToken")}：
              {readiness.tokenConfigured
                ? t("mobileCount.yes")
                : t("mobileCount.no")}{" "}
              <span style={{ color: readinessColor(readiness.tokenStrength) }}>
                ({readinessLabel(readiness.tokenStrength)},{" "}
                {t("mobileCount.readinessTokenLen", {
                  value: String(readiness.tokenLength),
                })}
                )
              </span>
            </div>
            <div>
              {t("mobileCount.readinessCatalog")}：
              <code>{readiness.catalogVersion || "—"}</code>
              {readiness.catalogLastMutationAt
                ? ` · ${t("mobileCount.readinessLastMutation")}: ${readiness.catalogLastMutationAt}`
                : ""}
            </div>
            <div>
              {t("mobileCount.readinessCatalogCounts", {
                products: String(readiness.catalogProductCount),
                barcodes: String(readiness.catalogBarcodeCount),
              })}
            </div>
            <div>
              {t("mobileCount.readinessOpenConflicts")}：
              <strong
                style={{
                  color: readinessColor(
                    readiness.openConflictsCount > 0 ? "block" : "ok",
                  ),
                }}
              >
                {readiness.openConflictsCount}
              </strong>
            </div>
            <div>
              {t("mobileCount.readinessIncomplete")}：
              <strong
                style={{
                  color: readinessColor(
                    readiness.incompleteAssignmentsCount > 0 ? "warn" : "ok",
                  ),
                }}
              >
                {readiness.incompleteAssignmentsCount}
              </strong>
            </div>
          </div>
          <ul style={{ marginBottom: 8, paddingLeft: 18 }}>
            {readiness.checks
              .filter((c) => c.id !== "firewall_hint")
              .map((c) => (
                <li key={c.id} style={{ color: readinessColor(c.level) }}>
                  [{readinessLabel(c.level)}] {checkLabel(c.id)}
                  {c.detail != null && c.detail !== ""
                    ? ` — ${String(c.detail)}`
                    : ""}
                </li>
              ))}
          </ul>
          <p className="muted" style={{ marginBottom: 0, fontSize: 13 }}>
            {t("mobileCount.readinessFirewallHint", {
              port: String(readiness.firewallHintPort),
            })}
          </p>
          <p className="muted" style={{ marginTop: 6, fontSize: 12 }}>
            {t("mobileCount.readinessTables")}：
            {readiness.mobileTablesPresent.join(", ") || "—"}
          </p>
        </section>
      ) : null}

      <section
        style={{
          border: "1px solid #444",
          borderRadius: 8,
          padding: 16,
          marginBottom: 16,
        }}
      >
        <h2 style={{ marginTop: 0 }}>{t("mobileCount.devicesTitle")}</h2>
        {devices.length === 0 ? (
          <p className="muted">{t("mobileCount.devicesEmpty")}</p>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr>
                <th style={{ textAlign: "left", padding: "4px 6px" }}>
                  {t("mobileCount.deviceId")}
                </th>
                <th style={{ textAlign: "left", padding: "4px 6px" }}>
                  {t("mobileCount.deviceAppVersion")}
                </th>
                <th style={{ textAlign: "left", padding: "4px 6px" }}>
                  {t("mobileCount.deviceLastSeen")}
                </th>
                <th style={{ textAlign: "left", padding: "4px 6px" }}>
                  {t("mobileCount.deviceStatus")}
                </th>
                <th style={{ textAlign: "left", padding: "4px 6px" }}>
                  {t("mobileCount.colActions")}
                </th>
              </tr>
            </thead>
            <tbody>
              {devices.map((d) => (
                <tr key={d.id} style={{ borderTop: "1px solid #333" }}>
                  <td style={{ padding: "6px" }}>
                    <code>{d.device_id}</code>
                    {d.device_name?.trim() && d.device_name.trim() !== d.device_id ? (
                      <span className="muted"> · {d.device_name}</span>
                    ) : null}
                  </td>
                  <td style={{ padding: "6px" }}>
                    {d.last_app_version || "—"}
                  </td>
                  <td style={{ padding: "6px" }}>
                    {d.last_seen_at
                      ? formatDateTime(d.last_seen_at, language) || d.last_seen_at
                      : "—"}
                  </td>
                  <td style={{ padding: "6px" }}>{d.status}</td>
                  <td style={{ padding: "6px" }}>
                    {d.status === "DISABLED" || Number(d.allow_use) === 0 ? (
                      <button
                        type="button"
                        onClick={() => void setDeviceStatus(d.device_id, "enable")}
                      >
                        {t("mobileCount.deviceEnable")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          void setDeviceStatus(d.device_id, "disable")
                        }
                      >
                        {t("mobileCount.deviceDisable")}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section
        style={{
          border: "1px solid #444",
          borderRadius: 8,
          padding: 16,
          marginBottom: 16,
          marginTop: readiness ? 0 : 16,
        }}
      >
        <h2>{t("mobileCount.serviceSettings")}</h2>
        <p>
          {t("mobileCount.status")}：
          <strong>
            {status?.running
              ? t("mobileCount.running")
              : t("mobileCount.stopped")}
            {status?.lastError ? `（${status.lastError}）` : ""}
          </strong>
        </p>
        <p>
          {t("mobileCount.serverUrl")}：<code>{primaryUrl || "—"}</code>{" "}
          <button
            type="button"
            onClick={() => {
              if (primaryUrl) void navigator.clipboard.writeText(primaryUrl);
            }}
          >
            {t("mobileCount.copyUrl")}
          </button>
        </p>
        <p>
          {t("mobileCount.lanIp")}：
          {(status?.lanAddresses ?? []).join(", ") || t("mobileCount.lanIpNone")}
        </p>
        <label style={{ display: "block", marginBottom: 8 }}>
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(e) =>
              setSettings((s) => ({ ...s, enabled: e.target.checked }))
            }
          />{" "}
          {t("mobileCount.enableService")}
        </label>
        <label style={{ display: "block", marginBottom: 8 }}>
          {t("mobileCount.listenHost")}{" "}
          <select
            value={settings.listenHost}
            onChange={(e) =>
              setSettings((s) => ({
                ...s,
                listenHost: e.target.value as "127.0.0.1" | "0.0.0.0",
              }))
            }
          >
            <option value="127.0.0.1">{t("mobileCount.listenLocalhost")}</option>
            <option value="0.0.0.0">{t("mobileCount.listenLan")}</option>
          </select>
        </label>
        <label style={{ display: "block", marginBottom: 8 }}>
          {t("mobileCount.port")}{" "}
          <input
            type="number"
            value={settings.port}
            onChange={(e) =>
              setSettings((s) => ({ ...s, port: Number(e.target.value) || 8080 }))
            }
          />
        </label>
        <label style={{ display: "block", marginBottom: 8 }}>
          {t("mobileCount.defaultWarehouse")}{" "}
          <select
            value={settings.defaultWarehouseId ?? ""}
            onChange={(e) =>
              setSettings((s) => ({
                ...s,
                defaultWarehouseId: e.target.value
                  ? Number(e.target.value)
                  : null,
              }))
            }
          >
            <option value="">{t("mobileCount.warehouseAuto")}</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.code} — {w.name}
              </option>
            ))}
          </select>
        </label>
        <label style={{ display: "block", marginBottom: 8 }}>
          <input
            type="checkbox"
            checked={settings.requireToken}
            onChange={(e) =>
              setSettings((s) => ({ ...s, requireToken: e.target.checked }))
            }
          />{" "}
          {t("mobileCount.requireToken")}
        </label>
        <label style={{ display: "block", marginBottom: 8 }}>
          {t("mobileCount.apiToken")}{" "}
          <input
            style={{ width: "60%" }}
            value={settings.apiToken}
            onChange={(e) =>
              setSettings((s) => ({ ...s, apiToken: e.target.value }))
            }
          />{" "}
          <button type="button" onClick={() => void genToken()}>
            {t("mobileCount.regenerateToken")}
          </button>
        </label>
        <p className="muted">
          {t("mobileCount.tokenConfigured", {
            value: status?.tokenConfigured
              ? t("mobileCount.yes")
              : t("mobileCount.no"),
          })}
          {t("mobileCount.tokenLogHint")}
        </p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" onClick={() => void saveSettings()}>
            {t("mobileCount.saveRestart")}
          </button>
          <button
            type="button"
            onClick={async () => {
              const res = await api.mobileServerRestart();
              if (res.ok) setStatus(res.data as MobileServerStatus);
            }}
          >
            {t("mobileCount.restart")}
          </button>
          <button type="button" onClick={() => void refresh()}>
            {t("mobileCount.refreshStatus")}
          </button>
        </div>
        <div style={{ marginTop: 12 }}>
          <label>
            <input
              type="checkbox"
              checked={includeTokenInQr}
              onChange={(e) => setIncludeTokenInQr(e.target.checked)}
            />{" "}
            {t("mobileCount.qrIncludeToken")}
          </label>
          {includeTokenInQr || qr?.includesToken ? (
            <p className="muted" style={{ color: "#c45c26" }}>
              {t("mobileCount.qrTokenWarning")}
            </p>
          ) : null}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
            <button type="button" onClick={() => void loadQr()}>
              {t("mobileCount.showQr")}
            </button>
            {qr ? (
              <>
                <button type="button" onClick={copyQrJson}>
                  {t("mobileCount.qrCopyJson")}
                </button>
                <button type="button" onClick={downloadQrPng}>
                  {t("mobileCount.qrDownloadPng")}
                </button>
                <button type="button" onClick={printQr}>
                  {t("mobileCount.qrPrint")}
                </button>
              </>
            ) : null}
          </div>
          {qr ? (
            <img
              src={qr.dataUrl}
              alt={t("mobileCount.qrAlt")}
              style={{ marginTop: 8, background: "#fff", padding: 8 }}
            />
          ) : null}
        </div>
      </section>

    </div>
  );
}
