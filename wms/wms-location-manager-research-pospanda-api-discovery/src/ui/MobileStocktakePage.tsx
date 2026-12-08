import { useTranslation } from "../i18n/useTranslation.js";
import { MobileCountJobsPanel } from "./MobileCountJobsPanel.js";

export function MobileStocktakePage() {
  const { t } = useTranslation();

  return (
    <div className="stocktake-page">
      <header className="stocktake-page__toolbar">
        <h2>{t("app.navMobileStocktake")}</h2>
      </header>
      <MobileCountJobsPanel />
    </div>
  );
}
