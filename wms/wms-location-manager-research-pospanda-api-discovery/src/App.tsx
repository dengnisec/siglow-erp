import { useCallback, useState } from "react";
import { useTranslation } from "./i18n/useTranslation.js";
import type { AuditNavigationTarget } from "./services/audit/auditTypes.js";
import { AppNav, type AppPage } from "./ui/AppNav";
import { LabelPrintDialog, type LabelPrintSource } from "./ui/LabelPrintDialog";
import { ProductImportPage } from "./ui/ProductImportPage";
import { ProductDatabasePage } from "./ui/ProductDatabasePage";
import { InventoryImportPage } from "./ui/InventoryImportPage";
import { InboundPage } from "./ui/InboundPage";
import { TransferPage } from "./ui/TransferPage";
import { OutboundOrderCorePage } from "./ui/OutboundOrderCorePage";
import { PdaPickingPage } from "./ui/PdaPickingPage";
import { PdaWavePickingPage } from "./ui/PdaWavePickingPage";
import { WavePickingPage } from "./ui/WavePickingPage";
import { DynamicReallocationPage } from "./ui/DynamicReallocationPage";
import { ShipmentConfirmationPage } from "./ui/ShipmentConfirmationPage";
import { InventoryAgingPage } from "./ui/InventoryAgingPage";
import { AbcTurnoverPage } from "./ui/AbcTurnoverPage";
import { SmartPutawayPage } from "./ui/SmartPutawayPage";
import { SmartPickingPage } from "./ui/SmartPickingPage";
import { WarehouseMapOpsPage } from "./ui/WarehouseMapOpsPage";
import { CycleCountPage } from "./ui/CycleCountPage";
import { ReplenishmentPage } from "./ui/ReplenishmentPage";
import { OperationsDashboardPage } from "./ui/OperationsDashboardPage";
import { WarehouseReportsPage } from "./ui/WarehouseReportsPage";
import { StocktakePage } from "./ui/StocktakePage";
import { MobileStocktakePage } from "./ui/MobileStocktakePage";
import { MobileCountPage } from "./ui/MobileCountPage";
import { SettingsPage } from "./ui/SettingsPage";
import { WarehouseAuditPage } from "./ui/WarehouseAuditPage";
import { WarehouseDesignerPage } from "./ui/WarehouseDesignerPage";
import { WarehouseMapPage } from "./ui/WarehouseMapPage";
import { WarehouseFloorMapPage } from "./ui/warehouseFloorMap/WarehouseFloorMapPage";
import { ProductLocationLabelsPage } from "./ui/ProductLocationLabelsPage";
import { InventoryAuditPage } from "./ui/InventoryAuditPage";
import { ErpSyncPage } from "./ui/ErpSyncPage";
import type { InventoryAuditFilter } from "./services/inventoryAudit/inventoryAuditTypes.js";
import { useAuth } from "./auth/AuthContext.js";
import { LoginPage } from "./ui/LoginPage.js";
import { ChangePasswordDialog } from "./ui/ChangePasswordDialog.js";
import { UserAdminPage } from "./ui/UserAdminPage.js";

export type PendingAuditNavigation =
  | Extract<AuditNavigationTarget, { type: "location" }>
  | Extract<AuditNavigationTarget, { type: "product" }>
  | null;

export function App() {
  const { t } = useTranslation();
  const { ready, session, user, logout, actor } = useAuth();
  const authEnabled = typeof window !== "undefined" && !!window.wmsApi?.authLogin;
  const [page, setPage] = useState<AppPage>(() =>
    typeof window !== "undefined" && window.wmsApi ? "map" : "smartPutaway",
  );
  const [outboundOrderJumpId, setOutboundOrderJumpId] = useState<number | null>(null);
  const [shipmentJumpOrderId, setShipmentJumpOrderId] = useState<number | null>(null);
  const [pdaTaskJumpId, setPdaTaskJumpId] = useState<number | null>(null);
  const [inventoryAuditFilter, setInventoryAuditFilter] =
    useState<InventoryAuditFilter>({});
  const [pendingAuditNav, setPendingAuditNav] =
    useState<PendingAuditNavigation>(null);
  const [printOpen, setPrintOpen] = useState(false);
  const [printSource, setPrintSource] = useState<LabelPrintSource | null>(null);
  const [labelProductIds, setLabelProductIds] = useState<number[] | undefined>(
    undefined,
  );

  const goInventoryAuditWithFilter = useCallback(
    (filter: InventoryAuditFilter) => {
      setInventoryAuditFilter(filter);
      setPage("inventoryAudit");
    },
    [],
  );
  const goProductLocationLabelsWithProducts = useCallback(
    (productIds: number[]) => {
      setLabelProductIds(productIds);
      setPage("productLocationLabels");
    },
    [],
  );
  const goPdaPicking = useCallback((taskId?: number) => {
    setPdaTaskJumpId(taskId ?? null);
    setPage("pdaPicking");
  }, []);
  const goOutboundOrderDetail = useCallback((outboundOrderId: number) => {
    setOutboundOrderJumpId(outboundOrderId);
    setPage("outboundOrders");
  }, []);
  const goShipmentConfirmation = useCallback((outboundOrderId: number) => {
    setShipmentJumpOrderId(outboundOrderId);
    setPage("shipmentConfirmation");
  }, []);

  const onNavigate = useCallback((next: AppPage) => {
    if (next === "productLocationLabels") setLabelProductIds(undefined);
    if (next === "inventoryAudit") setInventoryAuditFilter({});
    setPage(next);
  }, []);

  const onNavigateToLocation = useCallback(
    (target: Extract<AuditNavigationTarget, { type: "location" }>) => {
      setPendingAuditNav(target);
      setPage("map");
    },
    [],
  );

  const onNavigateToProduct = useCallback(
    (target: Extract<AuditNavigationTarget, { type: "product" }>) => {
      setPendingAuditNav(target);
      setPage("map");
    },
    [],
  );

  const onAuditNavConsumed = useCallback(() => {
    setPendingAuditNav(null);
  }, []);

  if (authEnabled && !ready) {
    return <div className="auth-login-page auth-login-page--loading">{t("auth.loading")}</div>;
  }

  if (authEnabled && !session) {
    return <LoginPage />;
  }

  return (
    <div className="app-root">
      <ChangePasswordDialog />
      <header className="app-header">
        <div className="app-header__brand">
          <h1>{t("app.title")}</h1>
          <p>{t("app.subtitle")}</p>
          {authEnabled && user ? (
            <div className="app-header__user">
              <span>
                {t("auth.loggedInAs", { name: actor, role: t(`auth.role.${user.role}`) })}
              </span>
              <button type="button" className="app-header__logout" onClick={() => void logout()}>
                {t("auth.logout")}
              </button>
            </div>
          ) : null}
        </div>
        <AppNav page={page} onNavigate={onNavigate} isSuperuser={user?.role === "superuser"} />
      </header>
      {page === "map" ? (
        <WarehouseMapPage
          pendingAuditNav={pendingAuditNav}
          onAuditNavConsumed={onAuditNavConsumed}
        />
      ) : page === "floorMap" ? (
        <WarehouseFloorMapPage />
      ) : page === "audit" ? (
        <WarehouseAuditPage
          onNavigateToLocation={onNavigateToLocation}
          onNavigateToProduct={onNavigateToProduct}
          onPrintLocation={(locationId) => {
            setPrintSource({ mode: "location_ids", locationIds: [locationId] });
            setPrintOpen(true);
          }}
        />
      ) : page === "inventoryAudit" ? (
        <InventoryAuditPage initialFilter={inventoryAuditFilter} />
      ) : page === "erpSync" ? (
        <ErpSyncPage onPromoted={goOutboundOrderDetail} />
      ) : page === "products" ? (
        <ProductDatabasePage
          onBatchPrintLabels={goProductLocationLabelsWithProducts}
          onViewInventoryHistory={(productId) =>
            goInventoryAuditWithFilter({ productId })
          }
        />
      ) : page === "productLocationLabels" ? (
        <ProductLocationLabelsPage
          {...(labelProductIds ? { initialProductIds: labelProductIds } : {})}
        />
      ) : page === "import" ? (
        <ProductImportPage />
      ) : page === "inventoryImport" ? (
        <InventoryImportPage />
      ) : page === "inbound" ? (
        <InboundPage
          onViewInventoryHistory={(sourceRef) =>
            goInventoryAuditWithFilter({
              sourceType: "inbound_order",
              sourceRef,
            })
          }
          onGoSmartPutaway={() => setPage("smartPutaway")}
        />
      ) : page === "transfer" ? (
        <TransferPage />
      ) : page === "outboundOrders" ? (
        <OutboundOrderCorePage
          initialOrderId={outboundOrderJumpId}
          onInitialOrderIdConsumed={() => setOutboundOrderJumpId(null)}
          onOpenPdaPicking={(taskId) => goPdaPicking(taskId)}
          onOpenShipmentConfirmation={(orderId) => goShipmentConfirmation(orderId)}
        />
      ) : page === "pdaPicking" ? (
        <PdaPickingPage initialTaskId={pdaTaskJumpId} />
      ) : page === "wavePicking" ? (
        <WavePickingPage />
      ) : page === "dynamicReallocation" ? (
        <DynamicReallocationPage />
      ) : page === "shipmentConfirmation" ? (
        <ShipmentConfirmationPage
          initialOutboundOrderId={shipmentJumpOrderId}
          onInitialOutboundOrderIdConsumed={() => setShipmentJumpOrderId(null)}
        />
      ) : page === "inventoryAging" ? (
        <InventoryAgingPage />
      ) : page === "abcTurnover" ? (
        <AbcTurnoverPage />
      ) : page === "smartPutaway" ? (
        <SmartPutawayPage />
      ) : page === "smartPicking" ? (
        <SmartPickingPage />
      ) : page === "warehouseMapOps" ? (
        <WarehouseMapOpsPage />
      ) : page === "cycleCount" ? (
        <CycleCountPage />
      ) : page === "replenishment" ? (
        <ReplenishmentPage />
      ) : page === "operationsDashboard" ? (
        <OperationsDashboardPage />
      ) : page === "warehouseReports" ? (
        <WarehouseReportsPage />
      ) : page === "pdaWavePicking" ? (
        <PdaWavePickingPage />
      ) : page === "stocktake" ? (
        <StocktakePage />
      ) : page === "mobileStocktake" ? (
        <MobileStocktakePage />
      ) : page === "mobileCount" ? (
        <MobileCountPage />
      ) : page === "layout" ? (
        <WarehouseDesignerPage />
      ) : page === "userAdmin" ? (
        <UserAdminPage />
      ) : (
        <SettingsPage />
      )}
      {printOpen && printSource ? (
        <LabelPrintDialog
          open={printOpen}
          source={printSource}
          defaultKind="location"
          onClose={() => {
            setPrintOpen(false);
            setPrintSource(null);
          }}
        />
      ) : null}
    </div>
  );
}
