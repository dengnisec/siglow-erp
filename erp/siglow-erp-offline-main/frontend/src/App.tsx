import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  ArrowRightLeft,
  BadgeEuro,
  Banknote,
  BarChart3,
  BellRing,
  BookOpenCheck,
  Boxes,
  Building2,
  ChevronDown,
  CircleDollarSign,
  ClipboardCheck,
  ClipboardList,
  Clock3,
  Container,
  Database,
  Factory,
  FileInput,
  FileSpreadsheet,
  FileText,
  Flag,
  Handshake,
  Languages,
  Landmark,
  LayoutDashboard,
  LockKeyhole,
  LogOut,
  Mail,
  MapPin,
  Megaphone,
  PackageCheck,
  PackageSearch,
  PlugZap,
  ReceiptText,
  RefreshCcw,
  RotateCcw,
  Route,
  ScanLine,
  ScrollText,
  Send,
  Settings2,
  ShieldCheck,
  ShoppingCart,
  Tags,
  Truck,
  UserCog,
  Users,
  WalletCards,
  Warehouse,
} from "lucide-react";
import { api, forceApiRefresh, login, Page } from "./api";
import { labelOf } from "./labels";
import GoalsPanel from "./components/GoalsPanel";
import WorldClockWeather from "./components/WorldClockWeather";
import ExchangeRateTicker from "./components/ExchangeRateTicker";
import { navLabel, type Locale } from "./i18n";
import { LocalizedSurface } from "./localization/I18nProvider";
import OrdersPage from "./pages/OrdersPage";

const CatalogPage = lazy(() => import("./pages/CatalogPage"));
const ImportsPage = lazy(() => import("./pages/ImportsPage"));
const InventoryPage = lazy(() => import("./pages/InventoryPage"));
const WarehousePage = lazy(() => import("./pages/WarehousePage"));
const DeliveryPage = lazy(() => import("./pages/DeliveryPage"));
const ReplenishmentPage = lazy(() => import("./pages/ReplenishmentPage"));
const InventoryAgingPage = lazy(() => import("./pages/InventoryAgingPage"));
const InboundPage = lazy(() => import("./pages/InboundPage"));
const PurchaseOrdersPage = lazy(() => import("./pages/PurchaseOrdersPage"));
const InventoryCountPage = lazy(() => import("./pages/InventoryCountPage"));
const InventoryTransferPage = lazy(() => import("./pages/InventoryTransferPage"));
const InventoryHoldPage = lazy(() => import("./pages/InventoryHoldPage"));
const SalesReturnPage = lazy(() => import("./pages/SalesReturnPage"));
const QuotationPage = lazy(() => import("./pages/QuotationPage"));
const QuotationEditorPage = lazy(() => import("./pages/QuotationEditorPage"));
const ContractPage = lazy(() => import("./pages/ContractPage"));
const CommercialInvoicePage = lazy(() => import("./pages/CommercialInvoicePage"));
const PackingListPage = lazy(() => import("./pages/PackingListPage"));
const InvoicePage = lazy(() => import("./pages/InvoicePage"));
const ReceivablesPage = lazy(() => import("./pages/ReceivablesPage"));
const CreditNotePage = lazy(() => import("./pages/CreditNotePage"));
const ProformaPage = lazy(() => import("./pages/ProformaPage"));
const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const ApprovalPage = lazy(() => import("./pages/ApprovalPage"));
const SystemControlPage = lazy(() => import("./pages/SystemControlPage"));
const WarehouseScannerPage = lazy(() => import("./pages/WarehouseScannerPage"));
const StorageBinPage = lazy(() => import("./pages/StorageBinPage"));
const PriceListPage = lazy(() => import("./pages/PriceListPage"));
const CreditControlPage = lazy(() => import("./pages/CreditControlPage"));
const LandedCostPage = lazy(() => import("./pages/LandedCostPage"));
const BankReconciliationPage = lazy(() => import("./pages/BankReconciliationPage"));
const CustomerStatementPage = lazy(() => import("./pages/CustomerStatementPage"));
const ExchangeRatePage = lazy(() => import("./pages/ExchangeRatePage"));
const UserRolePage = lazy(() => import("./pages/UserRolePage"));
const ProductCategoryPage = lazy(() => import("./pages/ProductCategoryPage"));
const PromotionPage = lazy(() => import("./pages/PromotionPage"));
const PayablesPage = lazy(() => import("./pages/PayablesPage"));
const CashbookPage = lazy(() => import("./pages/CashbookPage"));
const GeneralLedgerPage = lazy(() => import("./pages/GeneralLedgerPage"));
const FixedAssetPage = lazy(() => import("./pages/FixedAssetPage"));
const CommissionSettlementPage = lazy(() => import("./pages/CommissionSettlementPage"));
const AlertCenterPage = lazy(() => import("./pages/AlertCenterPage"));
const AuditLogPage = lazy(() => import("./pages/AuditLogPage"));
const IntegrationCenterPage = lazy(() => import("./pages/IntegrationCenterPage"));
const EmailCenterPage = lazy(() => import("./pages/EmailCenterPage"));
const WarehousePlanningPage = lazy(() => import("./pages/WarehousePlanningPage"));
const PickingWavePage = lazy(() => import("./pages/PickingWavePage"));
const WarehouseAnalyticsPage = lazy(() => import("./pages/WarehouseAnalyticsPage"));
const FactoryInventoryPage = lazy(() => import("./pages/FactoryInventoryPage"));
const ProcurementFlowPage = lazy(() => import("./pages/ProcurementFlowPage"));
const LabelPrintPage = lazy(() => import("./pages/LabelPrintPage"));
const ProductImageMatchPage = lazy(() => import("./pages/ProductImageMatchPage"));
const ReportCenterPage = lazy(() => import("./pages/ReportCenterPage"));
const CustomerAddressPage = lazy(() => import("./pages/CustomerAddressPage"));
const CommercialMasterDataPage = lazy(() => import("./pages/CommercialMasterDataPage"));
const CustomerMasterPage = lazy(() => import("./pages/CustomerMasterPage"));
const ProductMasterPage = lazy(() => import("./pages/ProductMasterPage"));
const CustomerMarketPage = lazy(() => import("./pages/CustomerMarketPage"));

type Row = Record<string, unknown>;
type NavItem = {
  id: string;
  label: string;
  icon: typeof LayoutDashboard;
  roles?: string[];
};
type NavGroup = {
  id: string;
  label: string;
  icon: typeof LayoutDashboard;
  items: NavItem[];
};
const DASHBOARD: NavItem = {
  id: "dashboard",
  label: "经营总览",
  icon: LayoutDashboard,
};
const GOALS: NavItem = { id: "goals", label: "计划与目标", icon: Flag };
const EMAIL_GROUP: NavGroup = {
  id: "email-center",
  label: "邮件中心",
  icon: Mail,
  items: [
    { id: "email-inbox", label: "收件箱", icon: Mail },
    { id: "email-outbound", label: "发件与任务", icon: Send },
    { id: "email-templates", label: "邮件模板", icon: FileText },
    { id: "email-accounts", label: "邮箱账户", icon: Settings2 },
  ],
};
const NAV_GROUPS: NavGroup[] = [
  {
    id: "sales",
    label: "销售管理",
    icon: ShoppingCart,
    items: [
      { id: "quotations", label: "报价单", icon: FileText },
      { id: "contracts", label: "销售合同", icon: Handshake },
      { id: "commercial-invoices", label: "商业发票", icon: ReceiptText },
      { id: "orders", label: "销售订单", icon: ShoppingCart },
      { id: "imports", label: "Excel 订单导入", icon: FileInput },
      { id: "proformas", label: "PI 单据", icon: ReceiptText },
      { id: "sales-returns", label: "销售退货", icon: RotateCcw },
      { id: "price-lists", label: "客户价目表", icon: BadgeEuro },
      { id: "credit-control", label: "信用控制", icon: ShieldCheck },
      { id: "promotions", label: "促销与佣金", icon: Megaphone },
    ],
  },
  {
    id: "warehouse",
    label: "仓库管理",
    icon: Boxes,
    items: [
      { id: "picking", label: "仓库配货", icon: ClipboardList },
      { id: "delivery", label: "DDT 发货", icon: Truck },
      { id: "picking-waves", label: "波次与欠货", icon: Route },
      { id: "packing-lists", label: "装箱单", icon: PackageCheck },
      { id: "inventory", label: "库存流水", icon: Boxes },
      { id: "inventory-counts", label: "库存盘点", icon: ClipboardCheck },
      { id: "inventory-transfers", label: "库存调拨", icon: ArrowRightLeft },
      { id: "inventory-holds", label: "库存冻结", icon: LockKeyhole },
      { id: "aging", label: "库存库龄", icon: Clock3 },
      { id: "warehouse-scanner", label: "扫码作业", icon: ScanLine },
      { id: "storage-bins", label: "仓区库位", icon: MapPin },
      { id: "warehouse-analytics", label: "仓储分析", icon: BarChart3 },
      { id: "label-printing", label: "商品标签打印", icon: FileText },
      { id: "warehouse-planning", label: "上架与移库建议", icon: Warehouse },
    ],
  },
  {
    id: "purchasing",
    label: "采购管理",
    icon: PackageCheck,
    items: [
      { id: "procurement-flow", label: "采购与 PI 工作台", icon: Route },
      { id: "replenishment", label: "补货建议", icon: RefreshCcw },
      { id: "purchases", label: "采购单", icon: PackageCheck },
      { id: "inbound", label: "在途货物", icon: Container },
      { id: "landed-costs", label: "落地成本", icon: BadgeEuro },
      { id: "factory-inventory", label: "国内工厂库存", icon: Factory },
    ],
  },
  {
    id: "finance",
    label: "财务管理",
    icon: CircleDollarSign,
    items: [
      { id: "invoices", label: "发票管理", icon: ReceiptText },
      { id: "credit-notes", label: "贷项通知单", icon: RotateCcw },
      { id: "receivables", label: "回款管理", icon: Banknote },
      { id: "payables", label: "应付与付款", icon: WalletCards },
      { id: "cashbook", label: "现金银行账", icon: BookOpenCheck },
      { id: "general-ledger", label: "总账与财务报表", icon: BookOpenCheck },
      { id: "bank-reconciliation", label: "银行对账", icon: Landmark },
      { id: "customer-statements", label: "客户对账单", icon: FileSpreadsheet },
      { id: "exchange-rates", label: "汇率管理", icon: ArrowRightLeft },
      { id: "commissions", label: "佣金结算", icon: BadgeEuro },
      { id: "fixed-assets", label: "固定资产", icon: Building2 },
    ],
  },
  {
    id: "master-data",
    label: "基础资料",
    icon: Database,
    items: [
      { id: "products", label: "商品资料", icon: PackageSearch },
      {
        id: "product-image-matching",
        label: "SKU与图片匹配",
        icon: FileSpreadsheet,
      },
      { id: "categories", label: "商品分类", icon: Tags },
      {
        id: "commercial-master-data",
        label: "税率与客户分类",
        icon: BadgeEuro,
      },
      { id: "customers", label: "客户资料", icon: Users },
      { id: "suppliers", label: "供应商资料", icon: Users },
    ],
  },
  {
    id: "control",
    label: "系统控制",
    icon: Settings2,
    items: [
      { id: "reports", label: "报表中心", icon: BarChart3 },
      { id: "approvals", label: "审批中心", icon: ShieldCheck },
      { id: "alerts", label: "统一预警", icon: BellRing },
      { id: "audit", label: "操作审计", icon: ScrollText },
      { id: "user-roles", label: "用户与权限", icon: UserCog },
      { id: "integrations", label: "接口中心", icon: PlugZap },
      { id: "system-control", label: "期间与控制", icon: Settings2 },
    ],
  },
];
const TOP_LEVEL_NAV: NavItem[] = [DASHBOARD, GOALS];
const NAV: NavItem[] = [
  ...TOP_LEVEL_NAV,
  ...EMAIL_GROUP.items,
  ...NAV_GROUPS.flatMap((group) => group.items),
];
const ADMIN = "ERP Administrators",
  SALES = "ERP Sales",
  WAREHOUSE = "ERP Warehouse",
  PURCHASING = "ERP Purchasing",
  FINANCE = "ERP Finance",
  OFFICE = "ERP Administration",
  READ_ONLY = "ERP Read Only";
const PAGE_ROLES: Record<string, string[]> = {
  quotations: [ADMIN, SALES, READ_ONLY],
  contracts: [ADMIN, SALES, READ_ONLY],
  "commercial-invoices": [ADMIN, SALES, FINANCE, READ_ONLY],
  orders: [ADMIN, SALES, FINANCE, READ_ONLY],
  imports: [ADMIN, SALES, READ_ONLY],
  proformas: [ADMIN, SALES, FINANCE, READ_ONLY],
  "sales-returns": [ADMIN, SALES, WAREHOUSE, READ_ONLY],
  "price-lists": [ADMIN, SALES, READ_ONLY],
  "credit-control": [ADMIN, SALES, FINANCE, READ_ONLY],
  promotions: [ADMIN, SALES, READ_ONLY],
  picking: [ADMIN, WAREHOUSE, READ_ONLY],
  "picking-waves": [ADMIN, WAREHOUSE, READ_ONLY],
  delivery: [ADMIN, WAREHOUSE, FINANCE, READ_ONLY],
  "packing-lists": [ADMIN, WAREHOUSE, READ_ONLY],
  inventory: [ADMIN, WAREHOUSE, READ_ONLY],
  "inventory-counts": [ADMIN, WAREHOUSE, READ_ONLY],
  "inventory-transfers": [ADMIN, WAREHOUSE, READ_ONLY],
  "inventory-holds": [ADMIN, WAREHOUSE, READ_ONLY],
  aging: [ADMIN, WAREHOUSE, PURCHASING, READ_ONLY],
  "warehouse-scanner": [ADMIN, WAREHOUSE, READ_ONLY],
  "storage-bins": [ADMIN, WAREHOUSE, READ_ONLY],
  "warehouse-analytics": [ADMIN, WAREHOUSE, PURCHASING, READ_ONLY],
  "label-printing": [ADMIN, WAREHOUSE, PURCHASING, READ_ONLY],
  "warehouse-planning": [ADMIN, WAREHOUSE, READ_ONLY],
  "procurement-flow": [ADMIN, PURCHASING, FINANCE, WAREHOUSE, READ_ONLY],
  replenishment: [ADMIN, PURCHASING, READ_ONLY],
  purchases: [ADMIN, PURCHASING, FINANCE, READ_ONLY],
  inbound: [ADMIN, PURCHASING, WAREHOUSE, READ_ONLY],
  "landed-costs": [ADMIN, PURCHASING, FINANCE, READ_ONLY],
  "factory-inventory": [ADMIN, PURCHASING, READ_ONLY],
  invoices: [ADMIN, FINANCE, READ_ONLY],
  "credit-notes": [ADMIN, FINANCE, READ_ONLY],
  receivables: [ADMIN, FINANCE, READ_ONLY],
  payables: [ADMIN, FINANCE, READ_ONLY],
  cashbook: [ADMIN, FINANCE, READ_ONLY],
  "general-ledger": [ADMIN, FINANCE, READ_ONLY],
  "bank-reconciliation": [ADMIN, FINANCE, READ_ONLY],
  "customer-statements": [ADMIN, FINANCE, SALES, READ_ONLY],
  "exchange-rates": [ADMIN, FINANCE, PURCHASING, READ_ONLY],
  commissions: [ADMIN, FINANCE, READ_ONLY],
  "fixed-assets": [ADMIN, FINANCE, OFFICE, READ_ONLY],
  products: [ADMIN, SALES, WAREHOUSE, PURCHASING, FINANCE, OFFICE, READ_ONLY],
  "product-image-matching": [ADMIN, PURCHASING, WAREHOUSE, READ_ONLY],
  categories: [ADMIN, SALES, PURCHASING, READ_ONLY],
  "commercial-master-data": [ADMIN, SALES, FINANCE, OFFICE, READ_ONLY],
  customers: [ADMIN, SALES, FINANCE, OFFICE, READ_ONLY],
  "customer-addresses": [ADMIN, SALES, FINANCE, OFFICE, READ_ONLY],
  suppliers: [ADMIN, PURCHASING, FINANCE, OFFICE, READ_ONLY],
  reports: [ADMIN, SALES, WAREHOUSE, PURCHASING, FINANCE, OFFICE, READ_ONLY],
  approvals: [ADMIN, SALES, PURCHASING, FINANCE, OFFICE, READ_ONLY],
  alerts: [ADMIN, SALES, WAREHOUSE, PURCHASING, FINANCE, OFFICE, READ_ONLY],
  audit: [ADMIN, FINANCE, READ_ONLY],
  "user-roles": [ADMIN],
  "email-inbox": [ADMIN, SALES, PURCHASING, FINANCE, OFFICE, READ_ONLY],
  "email-outbound": [ADMIN, SALES, PURCHASING, FINANCE, OFFICE, READ_ONLY],
  "email-templates": [ADMIN, SALES, PURCHASING, FINANCE, OFFICE, READ_ONLY],
  "email-accounts": [ADMIN, SALES, PURCHASING, FINANCE, OFFICE, READ_ONLY],
  integrations: [ADMIN, FINANCE, READ_ONLY],
  "system-control": [ADMIN, FINANCE, READ_ONLY],
};

function Login({ onDone }: { onDone: (token: string) => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const token = await login(username, password);
      sessionStorage.setItem("siglow_token", token);
      onDone(token);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <main className="login">
      {import.meta.env.MODE === "demo" && (
        <div className="demo-mode-banner" role="status">
          TEST / NON-PRODUCTION · 本地隔离演示数据 · 外部业务连接器已关闭
        </div>
      )}
      <div className="login-card">
        <div className="brand-mark">S</div>
        <h1>SIGLOW ERP</h1>
        <p>意大利批发业务管理系统</p>
        <form onSubmit={submit}>
          <label>
            用户名
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
          <label>
            密码
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && <div className="error">{error}</div>}
          <button>安全登录</button>
        </form>
        <small>数据仅保存在本机，请妥善保管管理员密码并定期备份。</small>
      </div>
    </main>
  );
}
function SimpleList({
  title,
  endpoint,
  token,
}: {
  title: string;
  endpoint: string;
  token: string;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    api<Page<Row>>(endpoint, token).then((r) => setRows(r.results));
  }, [endpoint, token]);
  return (
    <section className="panel table-panel">
      <div className="panel-head">
        <h2>{title}</h2>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>ID</th>
              <th>编号/参考</th>
              <th>状态</th>
              <th>日期</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={String(r.id ?? i)}>
                <td>{String(r.id ?? "")}</td>
                <td>{String(r.number ?? r.reference ?? "—")}</td>
                <td>{labelOf(String(r.status ?? ""))}</td>
                <td>{String(r.issue_date ?? r.etd ?? "—")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
function initialOpenGroup() {
  return localStorage.getItem("siglow_nav_group") || "";
}

function initialActivePage() {
  return window.location.hash.replace(/^#/, "") || "dashboard";
}

export default function App() {
  const [token, setToken] = useState(
    sessionStorage.getItem("siglow_token") || "",
  );
  const [active, setActive] = useState(initialActivePage);
  const [locale, setLocale] = useState<Locale>(
    (localStorage.getItem("siglow_locale") as Locale) || "zh",
  );
  const [currentUser, setCurrentUser] = useState<{
    display_name: string;
    roles: string[];
    is_superuser: boolean;
  } | null>(null);
  const [quotationEditorId, setQuotationEditorId] = useState<number | null>(
    null,
  );
  const [openGroup, setOpenGroup] = useState(initialOpenGroup);
  const [routeLoading, setRouteLoading] = useState(false);
  const pendingApiRef = useRef(0);
  const routeLoadingTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const onActivity = (event: Event) => {
      const pending = Number((event as CustomEvent<{ pending: number }>).detail?.pending || 0);
      pendingApiRef.current = pending;
      if (pending > 0 && routeLoadingTimerRef.current === null) {
        routeLoadingTimerRef.current = window.setTimeout(() => {
          routeLoadingTimerRef.current = null;
          if (pendingApiRef.current > 0) setRouteLoading(true);
        }, 220);
      }
      if (pending === 0) {
        if (routeLoadingTimerRef.current !== null) {
          window.clearTimeout(routeLoadingTimerRef.current);
          routeLoadingTimerRef.current = null;
        }
        setRouteLoading(false);
      }
    };
    window.addEventListener("siglow:api-activity", onActivity);
    return () => {
      window.removeEventListener("siglow:api-activity", onActivity);
      if (routeLoadingTimerRef.current !== null) window.clearTimeout(routeLoadingTimerRef.current);
    };
  }, []);
  useEffect(() => {
    setRouteLoading(false);
    if (routeLoadingTimerRef.current !== null) {
      window.clearTimeout(routeLoadingTimerRef.current);
      routeLoadingTimerRef.current = null;
    }
  }, [active]);
  const canSee = (id: string) =>
    !currentUser ||
    currentUser.is_superuser ||
    !PAGE_ROLES[id] ||
    PAGE_ROLES[id].some((role) => currentUser.roles.includes(role));
  const visibleEmailGroup = {
    ...EMAIL_GROUP,
    items: EMAIL_GROUP.items.filter((item) => canSee(item.id)),
  };
  const visibleGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => canSee(item.id)),
  })).filter((group) => group.items.length);
  const activeGroup = [visibleEmailGroup, ...visibleGroups].find((group) =>
    group.items.some((item) => item.id === active),
  );
  useEffect(() => {
    if (token)
      api<{ display_name: string; roles: string[]; is_superuser: boolean }>(
        "/auth/me/",
        token,
      )
        .then(setCurrentUser)
        .catch(() => setCurrentUser(null));
  }, [token]);
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
    const nextHash = `#${active}`;
    if (window.location.hash !== nextHash) history.replaceState(null, "", nextHash);
  }, [active]);
  useEffect(() => {
    const syncFromHash = () => setActive(window.location.hash.replace(/^#/, "") || "dashboard");
    window.addEventListener("hashchange", syncFromHash);
    return () => window.removeEventListener("hashchange", syncFromHash);
  }, []);
  useEffect(() => {
    if (!activeGroup) return;
    setOpenGroup(activeGroup.id);
  }, [activeGroup?.id]);
  useEffect(() => {
    localStorage.setItem("siglow_nav_group", openGroup);
  }, [openGroup]);
  useEffect(() => {
    localStorage.setItem("siglow_locale", locale);
  }, [locale]);
  if (!token)
    return (
      <LocalizedSurface locale={locale}>
        <Login onDone={setToken} />
      </LocalizedSurface>
    );
  const selected =
    active === "quotation-editor"
      ? {
          id: "quotation-editor",
          label: quotationEditorId ? "编辑报价" : "新建报价",
          icon: FileText,
        }
      : (NAV.find((n) => n.id === active) ?? DASHBOARD);
  let page = <DashboardPage token={token} onNavigate={setActive} />;
  if (active === "goals") page = <GoalsPanel token={token} />;
  if (active === "approvals") page = <ApprovalPage token={token} />;
  if (active === "system-control") page = <SystemControlPage token={token} />;
  if (active === "user-roles") page = <UserRolePage token={token} />;
  if (active === "warehouse-scanner")
    page = <WarehouseScannerPage token={token} />;
  if (active === "storage-bins") page = <StorageBinPage token={token} />;
  if (active === "price-lists") page = <PriceListPage token={token} />;
  if (active === "credit-control") page = <CreditControlPage token={token} />;
  if (active === "landed-costs") page = <LandedCostPage token={token} />;
  if (active === "bank-reconciliation")
    page = <BankReconciliationPage token={token} />;
  if (active === "customer-statements")
    page = <CustomerStatementPage token={token} />;
  if (active === "exchange-rates") page = <ExchangeRatePage token={token} />;
  if (active === "categories") page = <ProductCategoryPage token={token} />;
  if (active === "promotions") page = <PromotionPage token={token} />;
  if (active === "payables") page = <PayablesPage token={token} />;
  if (active === "cashbook") page = <CashbookPage token={token} />;
  if (active === "general-ledger") page = <GeneralLedgerPage token={token} />;
  if (active === "fixed-assets") page = <FixedAssetPage token={token} />;
  if (active === "commissions")
    page = <CommissionSettlementPage token={token} />;
  if (active === "alerts") page = <AlertCenterPage token={token} />;
  if (active === "audit") page = <AuditLogPage token={token} />;
  if (active === "integrations") page = <IntegrationCenterPage token={token} />;
  if (active.startsWith("email-"))
    page = (
      <EmailCenterPage
        token={token}
        section={
          active.replace("email-", "") as
            "inbox" | "outbound" | "templates" | "accounts"
        }
      />
    );
  if (active === "warehouse-planning")
    page = <WarehousePlanningPage token={token} />;
  if (active === "warehouse-analytics")
    page = <WarehouseAnalyticsPage token={token} />;
  if (active === "label-printing") page = <LabelPrintPage token={token} />;
  if (active === "product-image-matching")
    page = <ProductImageMatchPage token={token} />;
  if (active === "reports") page = <ReportCenterPage token={token} />;
  if (active === "factory-inventory")
    page = <FactoryInventoryPage token={token} />;
  if (active === "customer-addresses")
    page = <CustomerAddressPage token={token} />;
  if (active === "commercial-master-data")
    page = <CommercialMasterDataPage token={token} />;
  if (active === "products") page = <ProductMasterPage token={token} />;
  if (active === "customers")
    page = <CustomerMasterPage token={token} onNavigate={setActive} />;
  if (active === "customer-markets")
    page = <CustomerMarketPage token={token} />;
  if (active === "suppliers")
    page = <CatalogPage kind={active} token={token} />;
  if (active === "orders") page = <OrdersPage token={token} onNavigate={setActive} />;
  if (active === "imports") page = <ImportsPage token={token} />;
  if (active === "inventory") page = <InventoryPage token={token} />;
  if (active === "inventory-counts")
    page = <InventoryCountPage token={token} />;
  if (active === "inventory-transfers")
    page = <InventoryTransferPage token={token} />;
  if (active === "inventory-holds") page = <InventoryHoldPage token={token} />;
  if (active === "sales-returns")
    page = (
      <SalesReturnPage
        token={token}
        onOpenCreditNotes={() => setActive("credit-notes")}
      />
    );
  if (active === "quotations")
    page = (
      <QuotationPage
        token={token}
        onOpenOrders={() => setActive("orders")}
        onOpenEditor={(id) => {
          setQuotationEditorId(id);
          setActive("quotation-editor");
        }}
        onNavigate={setActive}
      />
    );
  if (active === "quotation-editor")
    page = (
      <QuotationEditorPage
        token={token}
        quotationId={quotationEditorId}
        onBack={(savedId) => {
          if (savedId) setQuotationEditorId(savedId);
          setActive("quotations");
        }}
      />
    );
  if (active === "contracts") page = <ContractPage token={token} />;
  if (active === "commercial-invoices")
    page = <CommercialInvoicePage token={token} />;
  if (active === "packing-lists") page = <PackingListPage token={token} />;
  if (active === "invoices")
    page = (
      <InvoicePage
        token={token}
        onOpenReceivables={() => setActive("receivables")}
        onNavigate={setActive}
      />
    );
  if (active === "receivables")
    page = (
      <ReceivablesPage
        token={token}
        onOpenInvoices={() => setActive("invoices")}
        onNavigate={setActive}
      />
    );
  if (active === "credit-notes") page = <CreditNotePage token={token} />;
  if (active === "aging") page = <InventoryAgingPage token={token} />;
  if (active === "replenishment")
    page = (
      <ReplenishmentPage
        token={token}
        onOpenPurchaseOrders={() => setActive("purchases")}
      />
    );
  if (active === "procurement-flow")
    page = <ProcurementFlowPage token={token} onOpen={setActive} />;
  if (active === "purchases")
    page = (
      <PurchaseOrdersPage
        token={token}
        onOpenInbound={() => setActive("inbound")}
      />
    );
  if (active === "picking") page = <WarehousePage token={token} />;
  if (active === "picking-waves") page = <PickingWavePage token={token} onNavigate={setActive} />;
  if (active === "delivery") page = <DeliveryPage token={token} />;
  if (active === "inbound") page = <InboundPage token={token} />;
  if (active === "proformas") page = <ProformaPage token={token} />;
  return (
    <LocalizedSurface locale={locale}>
      <div className="shell">
        <aside>
          <div className="logo">
            <div className="brand-mark small">S</div>
            <div>
              <strong>SIGLOW</strong>
              <span>WHOLESALE ERP</span>
            </div>
          </div>
          <nav className="side-nav" data-native-i18n>
            {TOP_LEVEL_NAV.filter((item) => canSee(item.id)).map((item) => {
              const Icon = item.icon;
              const label = navLabel(item.id, locale, item.label);
              return (
                <button
                  key={item.id}
                  className={`nav-leaf nav-dashboard ${active === item.id ? "active" : ""}`}
                  onClick={() => setActive(item.id)}
                  title={label}
                >
                  <Icon size={19} />
                  <span>{label}</span>
                </button>
              );
            })}
            {visibleEmailGroup.items.length > 0 &&
              (() => {
                const GroupIcon = visibleEmailGroup.icon;
                const expanded = openGroup === visibleEmailGroup.id;
                const current = visibleEmailGroup.items.some(
                  (item) => item.id === active,
                );
                const groupLabel = navLabel(
                  visibleEmailGroup.id,
                  locale,
                  visibleEmailGroup.label,
                );
                return (
                  <div className={`nav-group ${current ? "current" : ""}`}>
                    <button
                      className="nav-group-trigger"
                      onClick={() =>
                        setOpenGroup((value) =>
                          value === visibleEmailGroup.id
                            ? ""
                            : visibleEmailGroup.id,
                        )
                      }
                      aria-expanded={expanded}
                      title={groupLabel}
                    >
                      <GroupIcon size={19} />
                      <span>{groupLabel}</span>
                      <ChevronDown
                        className={`nav-chevron ${expanded ? "open" : ""}`}
                        size={16}
                      />
                    </button>
                    {expanded && (
                      <div className="nav-children">
                        {visibleEmailGroup.items.map((item) => {
                          const Icon = item.icon;
                          const label = navLabel(item.id, locale, item.label);
                          return (
                            <button
                              key={item.id}
                              className={`nav-leaf ${active === item.id ? "active" : ""}`}
                              onClick={() => setActive(item.id)}
                              title={label}
                            >
                              <Icon size={17} />
                              <span>{label}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}
            <div className="nav-divider" />
            {visibleGroups.map((group) => {
              const GroupIcon = group.icon;
              const expanded = openGroup === group.id;
              const current = group.items.some((item) => item.id === active);
              const groupLabel = navLabel(group.id, locale, group.label);
              return (
                <div
                  className={`nav-group ${current ? "current" : ""}`}
                  key={group.id}
                >
                  <button
                    className="nav-group-trigger"
                    onClick={() =>
                      setOpenGroup((value) =>
                        value === group.id ? "" : group.id,
                      )
                    }
                    aria-expanded={expanded}
                    title={groupLabel}
                  >
                    <GroupIcon size={19} />
                    <span>{groupLabel}</span>
                    <ChevronDown
                      className={`nav-chevron ${expanded ? "open" : ""}`}
                      size={16}
                    />
                  </button>
                  {expanded && (
                    <div className="nav-children">
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        const label = navLabel(item.id, locale, item.label);
                        return (
                          <button
                            key={item.id}
                            className={`nav-leaf ${active === item.id ? "active" : ""}`}
                            onClick={() => setActive(item.id)}
                            title={label}
                          >
                            <Icon size={17} />
                            <span>{label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
          <button
            className="logout"
            onClick={() => {
              sessionStorage.clear();
              setToken("");
            }}
          >
            <LogOut size={18} />
            <span>退出登录</span>
          </button>
        </aside>
        <main>
          {import.meta.env.MODE === "demo" && (
            <div className="demo-mode-banner" role="status">
              TEST / NON-PRODUCTION · 本地隔离演示数据 · 外部业务连接器已关闭
            </div>
          )}
          <header className="app-topbar">
            <div data-native-i18n>
              <span className="crumb">
                SIGLOW /{" "}
                {activeGroup
                  ? `${navLabel(activeGroup.id, locale, activeGroup.label)} / `
                  : ""}
                {navLabel(selected.id, locale, selected.label)}
              </span>
              <h1>{navLabel(selected.id, locale, selected.label)}</h1>
            </div>
            <div className="app-topbar-right">
              <ExchangeRateTicker
                token={token}
                onOpen={() => setActive("exchange-rates")}
              />
              <label className="locale-select">
                <Languages size={16} />
                <select
                  value={locale}
                  onChange={(e) => setLocale(e.target.value as Locale)}
                >
                  <option value="zh">中文</option>
                  <option value="en">English</option>
                  <option value="it">Italiano</option>
                </select>
              </label>
              <WorldClockWeather />
              <div className="user">
                <span>{currentUser?.display_name || "ERP 用户"}</span>
                <b>
                  {(currentUser?.display_name || "U").slice(0, 1).toUpperCase()}
                </b>
              </div>
            </div>
          </header>
          <div
            className={`content${routeLoading ? " route-is-loading" : ""}`}
            onClickCapture={(event) => {
              const button = (event.target as HTMLElement).closest("button");
              if (button && /刷新|重新加载|重试/.test(button.textContent || "")) forceApiRefresh();
            }}
          >
            {routeLoading && (
              <div className="global-route-loading" role="status" aria-live="polite">
                <div className="route-loading-heading">
                  <RefreshCcw className="spin" size={18} />
                  <div>
                    <b>正在读取业务数据</b>
                    <span>保留现有内容，数据返回后自动更新</span>
                  </div>
                </div>
              </div>
            )}
            <div className="route-page-shell" aria-busy={routeLoading}>
              <Suspense fallback={<div className="panel empty">正在加载业务模块…</div>}>
                <div className="cached-route-page">{page}</div>
              </Suspense>
            </div>
          </div>
        </main>
      </div>
    </LocalizedSurface>
  );
}
