import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "../i18n/useTranslation.js";

export type AppPage =
  | "map"
  | "floorMap"
  | "audit"
  | "inventoryAudit"
  | "erpSync"
  | "products"
  | "productLocationLabels"
  | "import"
  | "inventoryImport"
  | "inbound"
  | "transfer"
  | "outboundOrders"
  | "pdaPicking"
  | "wavePicking"
  | "dynamicReallocation"
  | "shipmentConfirmation"
  | "inventoryAging"
  | "abcTurnover"
  | "smartPutaway"
  | "smartPicking"
  | "warehouseMapOps"
  | "cycleCount"
  | "replenishment"
  | "operationsDashboard"
  | "warehouseReports"
  | "pdaWavePicking"
  | "stocktake"
  | "mobileStocktake"
  | "mobileCount"
  | "layout"
  | "settings"
  | "userAdmin";

type NavGroupId =
  | "layout"
  | "master"
  | "inbound"
  | "inventory"
  | "outbound"
  | "analytics"
  | "system";

interface NavItemDef {
  id: AppPage;
  labelKey: string;
}

interface NavGroupDef {
  id: NavGroupId;
  labelKey: string;
  items: NavItemDef[];
}

const NAV_GROUPS: NavGroupDef[] = [
  {
    id: "layout",
    labelKey: "app.navGroupLayout",
    items: [
      { id: "map", labelKey: "app.navMap" },
      { id: "floorMap", labelKey: "app.navFloorMap" },
      { id: "layout", labelKey: "app.navLayout" },
      { id: "warehouseMapOps", labelKey: "app.navWarehouseMapOps" },
    ],
  },
  {
    id: "master",
    labelKey: "app.navGroupMaster",
    items: [
      { id: "products", labelKey: "app.navProducts" },
      { id: "import", labelKey: "app.navImport" },
      { id: "inventoryImport", labelKey: "app.navInventoryImport" },
      { id: "productLocationLabels", labelKey: "app.navProductLocationLabels" },
    ],
  },
  {
    id: "inbound",
    labelKey: "app.navGroupInbound",
    items: [
      { id: "inbound", labelKey: "app.navInbound" },
      { id: "smartPutaway", labelKey: "app.navSmartPutaway" },
    ],
  },
  {
    id: "inventory",
    labelKey: "app.navGroupInventory",
    items: [
      { id: "transfer", labelKey: "app.navTransfer" },
      { id: "replenishment", labelKey: "app.navReplenishment" },
      { id: "stocktake", labelKey: "app.navStocktake" },
      { id: "mobileStocktake", labelKey: "app.navMobileStocktake" },
      { id: "cycleCount", labelKey: "app.navCycleCount" },
    ],
  },
  {
    id: "outbound",
    labelKey: "app.navGroupOutbound",
    items: [
      { id: "outboundOrders", labelKey: "app.navOutboundOrders" },
      { id: "shipmentConfirmation", labelKey: "app.navShipmentConfirmation" },
      { id: "erpSync", labelKey: "app.navErpSync" },
      { id: "smartPicking", labelKey: "app.navSmartPicking" },
      { id: "pdaPicking", labelKey: "app.navPdaPicking" },
      { id: "wavePicking", labelKey: "app.navWavePicking" },
      { id: "pdaWavePicking", labelKey: "app.navPdaWavePicking" },
      { id: "dynamicReallocation", labelKey: "app.navDynamicReallocation" },
    ],
  },
  {
    id: "analytics",
    labelKey: "app.navGroupAnalytics",
    items: [
      { id: "operationsDashboard", labelKey: "app.navOperationsDashboard" },
      { id: "warehouseReports", labelKey: "app.navWarehouseReports" },
      { id: "inventoryAging", labelKey: "app.navInventoryAging" },
      { id: "abcTurnover", labelKey: "app.navAbcTurnover" },
      { id: "inventoryAudit", labelKey: "app.navInventoryAudit" },
      { id: "audit", labelKey: "app.navAudit" },
    ],
  },
  {
    id: "system",
    labelKey: "app.navGroupSystem",
    items: [
      { id: "settings", labelKey: "app.navSettings" },
      { id: "userAdmin", labelKey: "app.navUserAdmin" },
      { id: "mobileCount", labelKey: "app.navMobileCount" },
    ],
  },
];

function groupIdForPage(page: AppPage): NavGroupId {
  for (const group of NAV_GROUPS) {
    if (group.items.some((item) => item.id === page)) return group.id;
  }
  return "layout";
}

export interface AppNavProps {
  page: AppPage;
  onNavigate: (page: AppPage) => void;
  isSuperuser?: boolean;
}

export function AppNav({ page, onNavigate, isSuperuser = false }: AppNavProps) {
  const { t } = useTranslation();
  const activeGroupId = useMemo(() => groupIdForPage(page), [page]);
  const [openGroupId, setOpenGroupId] = useState<NavGroupId>(activeGroupId);

  useEffect(() => {
    setOpenGroupId(activeGroupId);
  }, [activeGroupId]);

  const openGroup =
    NAV_GROUPS.find((g) => g.id === openGroupId) ?? NAV_GROUPS[0]!;
  const openItems = openGroup.items.filter((item) => item.id !== "userAdmin" || isSuperuser);

  return (
    <nav className="app-nav" aria-label={t("app.navAria")}>
      <div className="app-nav__groups" role="tablist" aria-label={t("app.navGroupsAria")}>
        {NAV_GROUPS.map((group) => {
          const isOpen = group.id === openGroupId;
          const hasActivePage = group.id === activeGroupId;
          return (
            <button
              key={group.id}
              type="button"
              role="tab"
              aria-selected={isOpen}
              className={
                isOpen || hasActivePage
                  ? "app-nav__group is-active"
                  : "app-nav__group"
              }
              onClick={() => {
                setOpenGroupId(group.id);
                if (group.items.length === 1) {
                  onNavigate(group.items[0]!.id);
                }
              }}
            >
              {t(group.labelKey)}
            </button>
          );
        })}
      </div>
      <div className="app-nav__items" role="tabpanel">
        {openItems.map((item) => (
          <button
            key={item.id}
            type="button"
            className={
              page === item.id ? "app-nav__btn is-active" : "app-nav__btn"
            }
            onClick={() => onNavigate(item.id)}
          >
            {t(item.labelKey)}
          </button>
        ))}
      </div>
    </nav>
  );
}
