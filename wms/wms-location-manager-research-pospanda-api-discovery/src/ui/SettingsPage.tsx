import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";
import type { LanguageCode } from "../i18n/types.js";
import type { AppBuildInfo } from "../shared/appBuildInfo.js";
import { WarehouseFloorMapBackupPanel } from "./warehouseFloorMap/WarehouseFloorMapBackupPanel";
import { WarehouseFloorMapPinDialog } from "./warehouseFloorMap/WarehouseFloorMapPinDialog";
import { getWarehouseMapClient, type WarehouseMapClient } from "./wmsApiClient.js";

interface SettingsPageProps {
  /** Injectable client for component tests. */
  client?: WarehouseMapClient;
}

export function SettingsPage({ client }: SettingsPageProps) {
  const { t, language, setLanguage } = useTranslation();
  const stableClient = useMemo(() => client ?? getWarehouseMapClient(), [client]);

  const [buildInfo, setBuildInfo] = useState<AppBuildInfo | null>(null);
  const [buildInfoError, setBuildInfoError] = useState<string | null>(null);
  const [showMigrations, setShowMigrations] = useState(false);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [pinDialogMode, setPinDialogMode] = useState<"setup" | "verify" | null>(null);
  const [pinConfigured, setPinConfigured] = useState<boolean | null>(null);

  useEffect(() => {
    if (!stableClient.getAppBuildInfo) return;
    void stableClient.getAppBuildInfo().then((result) => {
      if (result.ok) {
        setBuildInfo(result.data);
      } else {
        setBuildInfoError(result.error.message);
      }
    });
  }, [stableClient]);

  useEffect(() => {
    if (!stableClient.floorMapPinStatus) return;
    void stableClient.floorMapPinStatus().then((result) => {
      if (result.ok) setPinConfigured(result.data.configured);
    });
  }, [stableClient]);

  return (
    <div className="settings-page">
      <h1>{t("settings.title")}</h1>
      <label className="settings-page__field">
        {t("settings.language")}
        <select
          value={language}
          onChange={(e) => setLanguage(e.target.value as LanguageCode)}
        >
          <option value="zh-CN">{t("settings.languageZh")}</option>
          <option value="it-IT">{t("settings.languageIt")}</option>
        </select>
      </label>
      <p className="settings-page__hint muted">{t("settings.languageHint")}</p>

      <WarehouseFloorMapBackupPanel
        client={stableClient}
        sessionToken={sessionToken}
        onRequestSession={() => setPinDialogMode(pinConfigured ? "verify" : "setup")}
        t={t}
      />

      <section className="settings-page__about" aria-label={t("settings.about.title")}>
        <h2>{t("settings.about.title")}</h2>
        {buildInfo ? (
          <dl className="settings-page__about-grid">
            <dt>{t("settings.about.version")}</dt>
            <dd>{buildInfo.appVersion}</dd>
            <dt>{t("settings.about.gitCommit")}</dt>
            <dd>{buildInfo.gitCommit}</dd>
            <dt>{t("settings.about.builtAt")}</dt>
            <dd>{buildInfo.builtAt}</dd>
            <dt>{t("settings.about.electronVersion")}</dt>
            <dd>{buildInfo.electronVersion ?? "—"}</dd>
            <dt>{t("settings.about.chromeVersion")}</dt>
            <dd>{buildInfo.chromeVersion ?? "—"}</dd>
            <dt>{t("settings.about.nodeVersion")}</dt>
            <dd>{buildInfo.nodeVersion ?? "—"}</dd>
            <dt>{t("settings.about.schemaVersion")}</dt>
            <dd>
              {t("settings.about.migrationsApplied", { count: buildInfo.schemaMigrations.length })}{" "}
              <button type="button" onClick={() => setShowMigrations((prev) => !prev)}>
                {showMigrations ? t("settings.about.hideMigrations") : t("settings.about.showMigrations")}
              </button>
            </dd>
          </dl>
        ) : buildInfoError ? (
          <p className="settings-page__hint muted" role="alert">
            {buildInfoError}
          </p>
        ) : (
          <p className="settings-page__hint muted">{t("common.loading")}</p>
        )}
        {buildInfo && showMigrations ? (
          <ul className="settings-page__migrations">
            {buildInfo.schemaMigrations.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        ) : null}
      </section>

      {pinDialogMode ? (
        <WarehouseFloorMapPinDialog
          mode={pinDialogMode}
          client={stableClient}
          onClose={() => setPinDialogMode(null)}
          onSuccess={(newSession) => {
            setSessionToken(newSession.token);
            setPinConfigured(true);
            setPinDialogMode(null);
          }}
          t={t}
        />
      ) : null}
    </div>
  );
}
