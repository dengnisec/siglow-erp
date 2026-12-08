import { FormEvent, Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  Boxes,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  FileText,
  PackageCheck,
  Plus,
  RefreshCcw,
  Search,
  ShoppingCart,
  Trash2,
  Truck,
  X,
} from "lucide-react";
import { api, Page, peekApiCache } from "../api";
import { externalSalesPrice, resolveSalesPrice } from "../pricing";
import Modal from "../components/Modal";
import Notice from "../components/Notice";
import { Customer, Location, OrderLine, Product, SalesOrder } from "../types";
import AuthenticatedProductImage from "../components/AuthenticatedProductImage";
import ProductMultiSelect from "../components/ProductMultiSelect";
import SearchableCustomerSelect from "../components/SearchableCustomerSelect";
import SearchableEntitySelect from "../components/SearchableEntitySelect";
import EmailActionButton from "../components/EmailActionButton";
import { loadAll } from "../quotation";
import { sourceLabels } from "../labels";
import OrderFlowStrip from "../components/OrderFlowStrip";

type Summary = {
  pending_confirmation: number;
  pending_allocation: number;
  fulfilling: number;
  partially_shipped: number;
  shipped_not_invoiced: number;
};
type SalesOwner = { id: number; username: string; name: string; email: string };
type OrderWorkspaceBootstrap = {
  orders: Page<SalesOrder>;
  customers: Customer[];
  locations: Location[];
  summary: Summary;
  sales_owners: SalesOwner[];
};
const piStageOptions = [
  { code: "deposit_30", label: "30% 定金" },
  { code: "first_payment_50", label: "50% 首款" },
  { code: "full_payment_100", label: "100% 全款" },
  { code: "remaining_balance", label: "剩余尾款" },
  { code: "custom", label: "自定义阶段" },
];
type ActionKind =
  | "confirm"
  | "allocate"
  | "picking"
  | "pi"
  | "contract"
  | "cancel";
type DetailTab =
  | "overview"
  | "lines"
  | "fulfillment"
  | "documents"
  | "logistics"
  | "audit";
const today = () => new Date().toISOString().slice(0, 10);
const money = (value: string | number, currency = "EUR") =>
  new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(Number(value) || 0);
const qty = (value: string | number | undefined) =>
  new Intl.NumberFormat("it-IT", { maximumFractionDigits: 3 }).format(
    Number(value) || 0,
  );
const stockLabels: Record<string, string> = {
  unchecked: "待检查",
  unallocated: "待分配",
  partial: "部分覆盖",
  covered: "已覆盖",
  complete: "已完成",
};

const blankLine = (product: Product): OrderLine => ({
  product: product.id,
  sku: product.sku,
  ean: product.ean,
  product_name: product.name_zh,
  product_image: product.image_url,
  base_uom: product.base_uom,
  units_per_case: product.units_per_case,
  description: product.name_zh,
  quantity: "1",
  unit_price: externalSalesPrice(product),
  discount_percent: "0",
  vat_rate: product.vat_rate,
});

export default function OrdersPage({ token, onNavigate }: { token: string; onNavigate: (module: string) => void }) {
  const initialWorkspace = peekApiCache<OrderWorkspaceBootstrap>(
    "/sales-orders/workspace-bootstrap/",
    token,
  );
  const initialOrders = initialWorkspace?.orders.results.map((order) => ({
    ...order,
    lines: order.lines || [],
  })) || [];
  const [orders, setOrders] = useState<SalesOrder[]>(initialOrders),
    [customers, setCustomers] = useState<Customer[]>(initialWorkspace?.customers || []),
    [locations, setLocations] = useState<Location[]>(initialWorkspace?.locations || []),
    [salesOwners, setSalesOwners] = useState<SalesOwner[]>(initialWorkspace?.sales_owners || []);
  const [summary, setSummary] = useState<Summary>(initialWorkspace?.summary || {
    pending_confirmation: 0,
    pending_allocation: 0,
    fulfilling: 0,
    partially_shipped: 0,
    shipped_not_invoiced: 0,
  });
  const [selectedId, setSelectedId] = useState<number | null>(initialOrders[0]?.id ?? null),
    [detailTab, setDetailTab] = useState<DetailTab>("overview");
  const [search, setSearch] = useState(""),
    [statusFilter, setStatusFilter] = useState(""),
    [sourceFilter, setSourceFilter] = useState(""),
    [customerFilter, setCustomerFilter] = useState("");
  const [loading, setLoading] = useState(!initialWorkspace),
    [refreshing, setRefreshing] = useState(false),
    [detailLoading, setDetailLoading] = useState(false),
    [notice, setNotice] = useState(""),
    [error, setError] = useState("");
  const [loadedDetailIds, setLoadedDetailIds] = useState<Set<number>>(
    () => new Set(),
  );
  const [createOpen, setCreateOpen] = useState(false),
    [createStep, setCreateStep] = useState(1),
    [products, setProducts] = useState<Product[]>([]),
    [createSubmitting, setCreateSubmitting] = useState(false);
  const createSubmitLock = useRef(false);
  const [form, setForm] = useState({
    number: "",
    customer: 0,
    customer_po: "",
    external_order_id: "",
    order_date: today(),
    requested_delivery_date: "",
    source: "manual",
    currency: "EUR",
    shipping_address: "",
    payment_terms: "",
    delivery_terms: "",
    sales_owner: null as number | null,
    notes: "",
    lines: [] as OrderLine[],
  });
  const [action, setAction] = useState<{
    kind: ActionKind;
    order: SalesOrder;
  } | null>(null);
  const [actionForm, setActionForm] = useState({
    number: "",
    location: "",
    issue_date: today(),
    valid_until: "",
    reason: "",
    stage_sequence: 1,
    stage_code: "deposit",
    payment_stage: "",
    amount_due: "",
    lines: {} as Record<number, string>,
    partial: true,
  });

  const selected =
    orders.find((order) => order.id === selectedId) || orders[0] || null;

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (search) params.set("search", search);
    if (statusFilter) params.set("status", statusFilter);
    if (sourceFilter) params.set("source", sourceFilter);
    if (customerFilter) params.set("customer", customerFilter);
    return params.toString();
  }, [search, statusFilter, sourceFilter, customerFilter]);

  async function load() {
    if (!orders.length) setLoading(true);
    setRefreshing(true);
    setError("");
    try {
      const workspace = await api<OrderWorkspaceBootstrap>(
        `/sales-orders/workspace-bootstrap/${query ? `?${query}` : ""}`,
        token,
      );
      const compactOrders = workspace.orders.results.map((order) => ({
        ...order,
        lines: order.lines || [],
      }));
      setOrders(compactOrders);
      setLoadedDetailIds(new Set());
      setCustomers(workspace.customers);
      setLocations(workspace.locations);
      setSummary(workspace.summary);
      setSalesOwners(workspace.sales_owners);
      const nextSelected = compactOrders.some((item) => item.id === selectedId)
        ? selectedId
        : (compactOrders[0]?.id ?? null);
      setSelectedId(nextSelected);
      if (nextSelected) void loadOrderDetail(nextSelected);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }
  useEffect(() => {
    const timer = setTimeout(
      () => {
        void load();
      },
      search ? 300 : 0,
    );
    return () => clearTimeout(timer);
  }, [token, query]);

  async function loadOrderDetail(id: number) {
    if (loadedDetailIds.has(id))
      return orders.find((order) => order.id === id) || null;
    setDetailLoading(true);
    try {
      const detail = await api<SalesOrder>(`/sales-orders/${id}/`, token);
      setOrders((current) =>
        current.map((order) => (order.id === id ? detail : order)),
      );
      setLoadedDetailIds((current) => new Set(current).add(id));
      return detail;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setDetailLoading(false);
    }
  }
  useEffect(() => {
    if (createOpen && !products.length)
      loadAll<Product>("/products/", token)
        .then(setProducts)
        .catch((e) => setError(e.message));
  }, [token, createOpen, products.length]);

  function resetCreate() {
    setCreateStep(1);
    setForm({
      number: `SO-${Date.now()}`,
      customer: 0,
      customer_po: "",
      external_order_id: "",
      order_date: today(),
      requested_delivery_date: "",
      source: "manual",
      currency: "EUR",
      shipping_address: "",
      payment_terms: "",
      delivery_terms: "",
      sales_owner: null,
      notes: "",
      lines: [],
    });
  }
  function chooseCustomer(id: number) {
    const customer = customers.find((item) => item.id === id);
    setForm((value) => ({
      ...value,
      customer: id,
      shipping_address: customer?.shipping_address || value.shipping_address,
    }));
  }
  async function addProducts(items: Product[]) {
    const existing = new Set(form.lines.map((line) => line.product));
    const added = items.filter((product) => !existing.has(product.id));
    const prices = await Promise.all(
      added.map((product) =>
        resolveSalesPrice(token, form.customer, product.id).catch(() => null),
      ),
    );
    setForm((value) => ({
      ...value,
      lines: [
        ...value.lines,
        ...added.map((product, index) => {
          const price = prices[index];
          return {
            ...blankLine(product),
            unit_price: price?.unit_price || externalSalesPrice(product),
            price_source: price?.price_source || "sales_price",
            applied_promotion: price?.promotion_id || null,
            commission_rate:
              price?.commission_rate || product.commission_rate || "0",
            pricing_trace: price?.trace || {},
          };
        }),
      ],
    }));
    const promotion = prices.find(
      (price) => price?.price_source === "promotion",
    );
    if (promotion)
      setNotice(
        `已应用促销 ${promotion.promotion_code}${promotion.overlap_count > 1 ? `（${promotion.overlap_count} 个重叠促销中按最低价与优先级解析）` : ""}`,
      );
    else if (prices.some((price) => price?.price_source === "price_list"))
      setNotice("已按客户价目表带入销售单价");
  }
  function updateLine(index: number, patch: Partial<OrderLine>) {
    setForm((value) => {
      const lines = [...value.lines];
      lines[index] = { ...lines[index], ...patch };
      return { ...value, lines };
    });
  }
  function removeLine(index: number) {
    setForm((value) => ({
      ...value,
      lines: value.lines.filter((_, i) => i !== index),
    }));
  }
  async function saveOrder(e: FormEvent) {
    e.preventDefault();
    if (createSubmitLock.current) return;
    createSubmitLock.current = true;
    setCreateSubmitting(true);
    setError("");
    try {
      if (!form.customer || !form.lines.length)
        throw new Error("请选择客户并至少添加一项商品。");
      await api("/sales-orders/", token, {
        method: "POST",
        body: JSON.stringify({
          ...form,
          external_order_id: form.external_order_id || null,
          requested_delivery_date: form.requested_delivery_date || null,
        }),
      });
      setCreateOpen(false);
      setNotice(`销售订单 ${form.number} 已创建为草稿`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      createSubmitLock.current = false;
      setCreateSubmitting(false);
    }
  }

  function piDefaults(order: SalesOrder, stageCode: string) {
    const latest = new Map<
      number,
      (typeof order.documents.proformas)[number]
    >();
    order.documents.proformas
      .filter((item) => item.status !== "cancelled")
      .forEach((item) => {
        const current = latest.get(item.stage_sequence);
        if (!current || item.version > current.version)
          latest.set(item.stage_sequence, item);
      });
    const gross = Number(order.gross_total || 0),
      committed = [...latest.values()].reduce(
        (sum, item) => sum + Number(item.effective_amount_due || 0),
        0,
      );
    const amount =
      stageCode === "deposit_30"
        ? gross * 0.3
        : stageCode === "first_payment_50"
          ? gross * 0.5
          : stageCode === "full_payment_100"
            ? gross
            : stageCode === "remaining_balance"
              ? Math.max(0, gross - committed)
              : 0;
    return {
      stage_sequence: Math.max(0, ...latest.keys()) + 1,
      stage_code: stageCode,
      payment_stage:
        piStageOptions.find((item) => item.code === stageCode)?.label ||
        "自定义阶段",
      amount_due: amount ? amount.toFixed(2) : "",
    };
  }
  async function openAction(order: SalesOrder, kind: ActionKind) {
    const detailed = loadedDetailIds.has(order.id)
      ? order
      : await loadOrderDetail(order.id);
    if (!detailed) return;
    order = detailed;
    const internal = locations.find((item) => item.kind === "internal");
    const pi = piDefaults(
      order,
      order.documents.proformas.length ? "remaining_balance" : "deposit_30",
    );
    const number =
      kind === "pi"
        ? `PI-${order.number}-S${pi.stage_sequence}`
        : kind === "contract"
          ? `CT-${order.number}`
          : kind === "picking"
            ? `PK-${order.number}-${order.fulfillment.picking_count + 1}`
            : "";
    setActionForm({
      number,
      location: internal ? String(internal.id) : "",
      issue_date: today(),
      valid_until: "",
      reason: "",
      ...pi,
      partial: true,
      lines: Object.fromEntries(
        order.lines
          .filter((line) => Number(line.remaining_to_pick) > 0)
          .map((line) => [line.id!, String(line.remaining_to_pick)]),
      ),
    });
    setAction({ order, kind });
  }
  async function submitAction(e: FormEvent) {
    e.preventDefault();
    if (!action) return;
    const { order, kind } = action;
    setError("");
    try {
      if (kind === "confirm")
        await api(`/sales-orders/${order.id}/confirm/`, token, {
          method: "POST",
        });
      if (kind === "allocate")
        await api(`/sales-orders/${order.id}/allocate/`, token, {
          method: "POST",
          body: JSON.stringify({
            location: Number(actionForm.location),
            partial: actionForm.partial,
          }),
        });
      if (kind === "picking")
        await api(`/sales-orders/${order.id}/create-picking/`, token, {
          method: "POST",
          body: JSON.stringify({
            number: actionForm.number,
            location: Number(actionForm.location),
            lines: order.lines
              .filter(
                (line) => line.id && Number(actionForm.lines[line.id]) > 0,
              )
              .map((line) => ({
                order_line: line.id,
                quantity: actionForm.lines[line.id!],
              })),
          }),
        });
      if (kind === "pi")
        await api(`/sales-orders/${order.id}/create-proforma/`, token, {
          method: "POST",
          body: JSON.stringify({
            number: actionForm.number,
            issue_date: actionForm.issue_date,
            valid_until: actionForm.valid_until || null,
            stage_sequence: actionForm.stage_sequence,
            stage_code: actionForm.stage_code,
            payment_stage: actionForm.payment_stage,
            amount_due: actionForm.amount_due,
          }),
        });
      if (kind === "contract")
        await api(`/sales-orders/${order.id}/create-contract/`, token, {
          method: "POST",
          body: JSON.stringify({
            number: actionForm.number,
            start_date: actionForm.issue_date,
            end_date: actionForm.valid_until || null,
          }),
        });
      if (kind === "cancel")
        await api(`/sales-orders/${order.id}/cancel/`, token, {
          method: "POST",
          body: JSON.stringify({ reason: actionForm.reason }),
        });
      setNotice(`${order.number} 操作已完成`);
      setAction(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function jumpTo(module: string, order: SalesOrder, entityId?: number) {
    const target = module === "ddt" ? "delivery" : module;
    localStorage.setItem(
      "siglow:sales-flow-focus",
      JSON.stringify({ module: target, entityId: entityId || null, orderId: order.id }),
    );
    onNavigate(target);
  }
  function nextAction(order: SalesOrder) {
    const activePicking = [...order.documents.picking_lists]
      .reverse()
      .find((item) => !["completed", "cancelled"].includes(item.status));
    if (order.status === "cancelled") return <button disabled>已取消</button>;
    if (order.status === "draft")
      return (
        <button
          className="primary"
          onClick={() => openAction(order, "confirm")}
        >
          确认订单
        </button>
      );
    if (order.status === "confirmed")
      return (
        <button
          className="primary"
          onClick={() => openAction(order, "allocate")}
        >
          分配库存
        </button>
      );
    if (activePicking)
      return (
        <button
          className="primary"
          onClick={() => jumpTo("picking", order, activePicking.id)}
        >
          继续配货
        </button>
      );
    if (
      ["allocated", "picking", "partially_shipped"].includes(order.status) &&
      Number(order.fulfillment.remaining) > 0
    )
      return (
        <>
          <button
            className="primary"
            onClick={() => openAction(order, "picking")}
          >
            {order.documents.picking_lists.length ? "建立下一批" : "建立配货"}
          </button>
          <button onClick={() => openAction(order, "allocate")}>
            补充分配
          </button>
        </>
      );
    if (order.status === "shipped")
      return (
        <button className="primary" onClick={() => jumpTo("invoices", order)}>
          去开票
        </button>
      );
    if (order.status === "invoiced")
      return (
        <button
          onClick={() =>
            jumpTo("receivables", order, order.documents.invoices.at(-1)?.id)
          }
        >
          查看回款
        </button>
      );
    return <button onClick={() => jumpTo("orders", order)}>查看流程</button>;
  }

  const totalNet = form.lines.reduce(
    (sum, line) =>
      sum +
      Number(line.quantity) *
        Number(line.unit_price) *
        (1 - Number(line.discount_percent) / 100),
    0,
  );
  const totalVat = form.lines.reduce(
    (sum, line) =>
      sum +
      (Number(line.quantity) *
        Number(line.unit_price) *
        (1 - Number(line.discount_percent) / 100) *
        Number(line.vat_rate || 0)) /
        100,
    0,
  );
  const actionTitle = action
    ? (
        {
          confirm: "确认销售订单",
          allocate: "分配库存",
          picking: "建立分批配货单",
          pi: "生成 PI",
          contract: "生成销售合同",
          cancel: "取消销售订单",
        } as Record<ActionKind, string>
      )[action.kind]
    : "";

  return (
    <section className="order-workbench">
      <div className="order-head">
        <div>
          <span className="eyebrow">销售订单控制</span>
          <h2>销售订单履约工作台</h2>
          <p>
            从客户 PO、库存分配、分批配货到
            DDT、发票和回款，持续显示每张订单下一步。
          </p>
        </div>
        <div className="order-head-actions">
          <button onClick={() => void load()} disabled={refreshing}>
            <RefreshCcw size={16} className={refreshing ? "spin" : ""} />
            {refreshing ? "更新中" : "刷新"}
          </button>
          <button
            className="primary"
            onClick={() => {
              resetCreate();
              setCreateOpen(true);
            }}
          >
            <Plus size={16} />
            新建订单
          </button>
        </div>
      </div>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <div className="order-metrics">
        <button onClick={() => setStatusFilter("draft")}>
          <ShoppingCart />
          <span>
            待确认<strong>{loading ? "—" : summary.pending_confirmation}</strong>
            <small>客户与价格待核对</small>
          </span>
        </button>
        <button onClick={() => setStatusFilter("confirmed")}>
          <Boxes />
          <span>
            待分配<strong>{loading ? "—" : summary.pending_allocation}</strong>
            <small>需要检查可用库存</small>
          </span>
        </button>
        <button onClick={() => setStatusFilter("picking")}>
          <ClipboardList />
          <span>
            履约中<strong>{loading ? "—" : summary.fulfilling}</strong>
            <small>已分配或正在配货</small>
          </span>
        </button>
        <button onClick={() => setStatusFilter("partially_shipped")}>
          <Truck />
          <span>
            部分发货<strong>{loading ? "—" : summary.partially_shipped}</strong>
            <small>仍有待发数量</small>
          </span>
        </button>
        <button onClick={() => setStatusFilter("shipped")}>
          <FileText />
          <span>
            已发未开票<strong>{loading ? "—" : summary.shipped_not_invoiced}</strong>
            <small>需要进入开票流程</small>
          </span>
        </button>
      </div>
      <div className="order-toolbar">
        <label className="order-search">
          <Search size={16} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索订单号、客户、PO 或外部单号"
          />
        </label>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">全部状态</option>
          <option value="draft">草稿</option>
          <option value="confirmed">已确认</option>
          <option value="allocated">已分配</option>
          <option value="picking">配货中</option>
          <option value="partially_shipped">部分发货</option>
          <option value="shipped">已发货</option>
          <option value="invoiced">已开票</option>
          <option value="cancelled">已取消</option>
        </select>
        <select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
        >
          <option value="">全部来源</option>
          {Object.entries(sourceLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <SearchableEntitySelect
          value={customerFilter}
          onChange={(value) => setCustomerFilter(value ? String(value) : "")}
          options={customers.map((customer) => ({
            value: customer.id,
            label: `${customer.code} · ${customer.name}`,
            description: customer.vat_number || customer.email || "未填写 VAT/邮箱",
          }))}
          placeholder="全部客户"
          searchPlaceholder="搜索客户编码、名称、VAT 或邮箱"
        />
        {(search || statusFilter || sourceFilter || customerFilter) && (
          <button
            onClick={() => {
              setSearch("");
              setStatusFilter("");
              setSourceFilter("");
              setCustomerFilter("");
            }}
          >
            <X size={15} />
            清除
          </button>
        )}
      </div>
      <div className="order-master-detail">
        <div className="order-list-pane">
          {loading && !orders.length && (
            <div className="order-loading-state" role="status" aria-live="polite">
              <RefreshCcw className="spin" size={22} />
              <b>正在读取销售订单</b>
              <span>统计、订单和履约数据返回后再显示结果</span>
            </div>
          )}
          <div className="table-wrap">
            <table className="order-table">
              <thead>
                <tr>
                  <th>订单 / 客户</th>
                  <th>PO / 来源</th>
                  <th>交付日期</th>
                  <th>含税金额</th>
                  <th>库存覆盖</th>
                  <th>履约进度</th>
                  <th>关联单据</th>
                  <th>下一步</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <Fragment key={order.id}>
                    <tr
                      className={`order-main-row ${selected?.id === order.id ? "selected" : ""}`}
                      onClick={() => {
                        setSelectedId(order.id);
                        setDetailTab("overview");
                        if (!loadedDetailIds.has(order.id))
                          void loadOrderDetail(order.id);
                      }}
                    >
                      <td>
                        <div className="order-master-card">
                          <span className="order-master-copy">
                            <b>{order.number}</b>
                            <small>{order.customer_code} · {order.customer_name}</small>
                            <em>{order.customer_po ? `PO ${order.customer_po}` : sourceLabels[order.source] || order.source}</em>
                          </span>
                          <span className="order-master-side">
                            <span className={`pill order-${order.status}`}>{order.status_label}</span>
                            <strong>{money(order.gross_total, order.currency)}</strong>
                          </span>
                        </div>
                      </td>
                      <td>
                        <b>{order.customer_po || "—"}</b>
                        <small>
                          {sourceLabels[order.source] || order.source}
                        </small>
                      </td>
                      <td>
                        {order.requested_delivery_date || "未设置"}
                        <small>下单 {order.order_date}</small>
                      </td>
                      <td>
                        <b>{money(order.gross_total, order.currency)}</b>
                        <small>未税 {money(order.total, order.currency)}</small>
                      </td>
                      <td>
                        <span
                          className={`stock-state ${order.fulfillment.stock_state}`}
                        >
                          {stockLabels[order.fulfillment.stock_state] ||
                            order.fulfillment.stock_state}
                        </span>
                        <small>
                          {qty(order.fulfillment.reserved)} /{" "}
                          {qty(order.fulfillment.ordered)}
                        </small>
                      </td>
                      <td>
                        <div className="fulfillment-mini">
                          <span>
                            预留 <b>{qty(order.fulfillment.reserved)}</b>
                          </span>
                          <span>
                            实配 <b>{qty(order.fulfillment.picked)}</b>
                          </span>
                          <span>
                            已发 <b>{qty(order.fulfillment.shipped)}</b>
                          </span>
                          <span>
                            已开票 <b>{qty(order.fulfillment.invoiced)}</b>
                          </span>
                        </div>
                      </td>
                      <td>
                        <div className="document-dots">
                          <button
                            type="button"
                            className={
                              order.documents.contracts.length ? "done" : ""
                            }
                            title={
                              order.documents.contracts.at(-1)?.number ||
                              "尚未生成合同"
                            }
                            onClick={() =>
                              order.documents.contracts.length
                                ? jumpTo(
                                    "contracts",
                                    order,
                                    order.documents.contracts.at(-1)?.id,
                                  )
                                : openAction(order, "contract")
                            }
                          >
                            CT
                          </button>
                          <button
                            type="button"
                            className={order.documents.proforma ? "done" : ""}
                            title={
                              order.documents.proformas.at(-1)?.number ||
                              "尚未生成 PI"
                            }
                            onClick={() =>
                              order.documents.proformas.length
                                ? jumpTo(
                                    "proformas",
                                    order,
                                    order.documents.proformas.at(-1)?.id,
                                  )
                                : openAction(order, "pi")
                            }
                          >
                            PI
                          </button>
                          <span
                            className={
                              order.documents.picking_lists.length ? "done" : ""
                            }
                          >
                            PK
                          </span>
                          <span
                            className={
                              order.documents.delivery_notes.length
                                ? "done"
                                : ""
                            }
                          >
                            DDT
                          </span>
                          <span
                            className={
                              order.documents.packing_lists.length ? "done" : ""
                            }
                          >
                            PL
                          </span>
                          <span
                            className={
                              order.documents.invoices.length ? "done" : ""
                            }
                          >
                            INV
                          </span>
                        </div>
                      </td>
                      <td>
                        <div className="order-row-actions">
                          {nextAction(order)}
                          {!["draft", "cancelled"].includes(order.status) &&
                            !order.documents.contracts.length && (
                              <button
                                onClick={() => openAction(order, "contract")}
                              >
                                生成合同
                              </button>
                            )}
                          {!["draft", "cancelled"].includes(order.status) && (
                            <button onClick={() => openAction(order, "pi")}>
                              生成 PI
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    <tr className="order-flow-row">
                      <td colSpan={8}>
                        <OrderFlowStrip order={order} onNavigate={onNavigate} />
                      </td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <div className="order-mobile-list">
            {orders.map((order) => (
              <article key={`mobile-${order.id}`} className="order-mobile-card">
                <header>
                  <span>
                    <b>{order.number}</b>
                    <small>
                      {order.customer_code} · {order.customer_name}
                    </small>
                  </span>
                  <span className={`pill order-${order.status}`}>
                    {order.status_label}
                  </span>
                </header>
                <div className="order-mobile-summary">
                  <span>
                    <small>含税金额</small>
                    <strong>{money(order.gross_total, order.currency)}</strong>
                    <em>未税 {money(order.total, order.currency)}</em>
                  </span>
                  <span>
                    <small>PO / 来源</small>
                    <b>{order.customer_po || "—"}</b>
                    <em>{sourceLabels[order.source] || order.source}</em>
                  </span>
                  <span>
                    <small>库存覆盖</small>
                    <i
                      className={`stock-state ${order.fulfillment.stock_state}`}
                    >
                      {stockLabels[order.fulfillment.stock_state] ||
                        order.fulfillment.stock_state}
                    </i>
                    <em>
                      {qty(order.fulfillment.reserved)} /{" "}
                      {qty(order.fulfillment.ordered)}
                    </em>
                  </span>
                  <span>
                    <small>交付日期</small>
                    <b>{order.requested_delivery_date || "未设置"}</b>
                    <em>下单 {order.order_date}</em>
                  </span>
                </div>
                <div className="order-mobile-fulfillment">
                  <span>
                    预留 <b>{qty(order.fulfillment.reserved)}</b>
                  </span>
                  <span>
                    实配 <b>{qty(order.fulfillment.picked)}</b>
                  </span>
                  <span>
                    已发 <b>{qty(order.fulfillment.shipped)}</b>
                  </span>
                  <span>
                    已开票 <b>{qty(order.fulfillment.invoiced)}</b>
                  </span>
                </div>
                <div className="order-mobile-documents">
                  <small>关联单据</small>
                  <div className="document-dots">
                    <button
                      type="button"
                      className={order.documents.contracts.length ? "done" : ""}
                      title={
                        order.documents.contracts.at(-1)?.number ||
                        "尚未生成合同"
                      }
                      onClick={() =>
                        order.documents.contracts.length
                          ? jumpTo(
                              "contracts",
                              order,
                              order.documents.contracts.at(-1)?.id,
                            )
                          : openAction(order, "contract")
                      }
                    >
                      CT
                    </button>
                    <button
                      type="button"
                      className={order.documents.proforma ? "done" : ""}
                      title={
                        order.documents.proformas.at(-1)?.number ||
                        "尚未生成 PI"
                      }
                      onClick={() =>
                        order.documents.proformas.length
                          ? jumpTo(
                              "proformas",
                              order,
                              order.documents.proformas.at(-1)?.id,
                            )
                          : openAction(order, "pi")
                      }
                    >
                      PI
                    </button>
                    <span
                      className={
                        order.documents.picking_lists.length ? "done" : ""
                      }
                    >
                      PK
                    </span>
                    <span
                      className={
                        order.documents.delivery_notes.length ? "done" : ""
                      }
                    >
                      DDT
                    </span>
                    <span
                      className={
                        order.documents.packing_lists.length ? "done" : ""
                      }
                    >
                      PL
                    </span>
                    <span
                      className={order.documents.invoices.length ? "done" : ""}
                    >
                      INV
                    </span>
                  </div>
                </div>
                <OrderFlowStrip order={order} onNavigate={onNavigate} />
                <footer>
                  <div className="order-row-actions">
                    {nextAction(order)}
                    {!["draft", "cancelled"].includes(order.status) &&
                      !order.documents.contracts.length && (
                        <button onClick={() => openAction(order, "contract")}>
                          生成合同
                        </button>
                      )}
                    {!["draft", "cancelled"].includes(order.status) && (
                      <button onClick={() => openAction(order, "pi")}>
                        生成 PI
                      </button>
                    )}
                  </div>
                </footer>
              </article>
            ))}
          </div>
          {!loading && !orders.length && (
            <div className="order-empty">当前筛选没有销售订单</div>
          )}
        </div>
        <aside className="order-detail-pane">
          {loading || detailLoading ? (
            <div className="order-detail-loading" role="status">
              <span />
              <span />
              <span />
              <small>正在同步订单详情与履约进度…</small>
            </div>
          ) : selected ? (
            <>
              <div className="order-detail-head">
                <div>
                  <span className={`pill order-${selected.status}`}>
                    {selected.status_label}
                  </span>
                  <small>
                    {sourceLabels[selected.source] || selected.source}
                  </small>
                  <h3>{selected.number}</h3>
                  <p>
                    {selected.customer_code} · {selected.customer_name}
                  </p>
                </div>
                <ChevronRight size={20} />
              </div>
              <OrderFlowStrip order={selected} onNavigate={onNavigate} />
              <div className="order-detail-actions">
                {nextAction(selected)}
                {!["draft", "cancelled"].includes(selected.status) &&
                  !selected.documents.contracts.length && (
                    <button onClick={() => openAction(selected, "contract")}>
                      生成合同
                    </button>
                  )}
                {!["draft", "cancelled"].includes(selected.status) && (
                  <button onClick={() => openAction(selected, "pi")}>
                    生成 PI
                  </button>
                )}
                {!["shipped", "invoiced", "cancelled"].includes(
                  selected.status,
                ) && (
                  <button
                    className="danger-button"
                    onClick={() => openAction(selected, "cancel")}
                  >
                    取消
                  </button>
                )}
                <EmailActionButton
                  token={token}
                  label="订单邮件"
                  context={{
                    entityType: "sales_order",
                    entityId: selected.id,
                    documentNumber: selected.number,
                    recipient:
                      customers.find((x) => x.id === selected.customer)
                        ?.email || "",
                    customerName: selected.customer_name,
                    subject: `销售订单 ${selected.number}`,
                    attachments: [
                      {
                        label: `${selected.number}.pdf`,
                        kind: "sales_order_pdf",
                      },
                    ],
                  }}
                />
              </div>
              <div className="order-detail-tabs">
                {(
                  [
                    ["overview", "概览"],
                    ["lines", "商品"],
                    ["fulfillment", "履约"],
                    ["documents", "单据"],
                    ["logistics", "物流"],
                    ["audit", "记录"],
                  ] as [DetailTab, string][]
                ).map(([value, label]) => (
                  <button
                    key={value}
                    className={detailTab === value ? "active" : ""}
                    onClick={() => setDetailTab(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="order-detail-body">
                {detailTab === "overview" && (
                  <>
                    <div className="order-detail-grid">
                      <span>
                        客户 PO<b>{selected.customer_po || "未填写"}</b>
                      </span>
                      <span>
                        订单日期<b>{selected.order_date}</b>
                      </span>
                      <span>
                        要求交付
                        <b>{selected.requested_delivery_date || "未设置"}</b>
                      </span>
                      <span>
                        业务负责人<b>{selected.owner_name || "未指定"}</b>
                      </span>
                      <span>
                        付款条件<b>{selected.payment_terms || "未填写"}</b>
                      </span>
                      <span>
                        交付条款<b>{selected.delivery_terms || "未填写"}</b>
                      </span>
                    </div>
                    <div className="order-total-card">
                      <span>
                        未税 {money(selected.total, selected.currency)}
                      </span>
                      <span>
                        VAT {money(selected.vat_total, selected.currency)}
                      </span>
                      <strong>
                        {money(selected.gross_total, selected.currency)}
                      </strong>
                    </div>
                    <p className="order-notes">
                      {selected.notes || "暂无订单备注"}
                    </p>
                  </>
                )}
                {detailTab === "lines" && (
                  <div className="detail-line-list">
                    {selected.lines.map((line) => (
                      <article key={line.id}>
                        <AuthenticatedProductImage
                          className="order-product-image"
                          url={line.product_image || ""}
                          token={token}
                          alt={line.sku || ""}
                        />
                        <span>
                          <b>
                            {line.sku} · {line.product_name}
                          </b>
                          <small>
                            {line.ean || "无条码"} · {line.base_uom} · 每箱{" "}
                            {line.units_per_case || 1}
                          </small>
                        </span>
                        <em>
                          {qty(line.quantity)} ×{" "}
                          {money(line.unit_price, selected.currency)}
                          <b>
                            {money(line.line_total || 0, selected.currency)}
                          </b>
                        </em>
                      </article>
                    ))}
                  </div>
                )}
                {detailTab === "fulfillment" && (
                  <div className="detail-line-list fulfillment">
                    {selected.lines.map((line) => (
                      <article key={line.id}>
                        <span>
                          <b>{line.sku}</b>
                          <small>{line.product_name}</small>
                        </span>
                        <em>
                          订单 {qty(line.quantity)}
                          <small>
                            预留 {qty(line.reserved_quantity)} · 实配{" "}
                            {qty(line.picked_quantity)} · 已发{" "}
                            {qty(line.shipped_quantity)} · 已开票{" "}
                            {qty(line.invoiced_quantity)}
                          </small>
                          <b>
                            待发 {qty(line.remaining_to_ship)} · 待开票{" "}
                            {qty(line.remaining_to_invoice)}
                          </b>
                        </em>
                      </article>
                    ))}
                  </div>
                )}
                {detailTab === "documents" && (
                  <div className="linked-documents">
                    {selected.documents.contracts.map((item) => (
                      <button
                        key={`ct${item.id}`}
                        onClick={() => jumpTo("contracts", selected, item.id)}
                      >
                        <FileText />
                        <span>
                          <b>{item.number}</b>
                          <small>销售合同 · {item.status}</small>
                        </span>
                      </button>
                    ))}
                    {selected.documents.proformas.map((item) => (
                      <button
                        key={`pi${item.id}`}
                        onClick={() => jumpTo("proformas", selected, item.id)}
                      >
                        <FileText />
                        <span>
                          <b>{item.number}</b>
                          <small>
                            PI · 阶段 {item.stage_sequence} · V{item.version} ·{" "}
                            {item.status}
                          </small>
                        </span>
                      </button>
                    ))}
                    {selected.documents.picking_lists.map((item) => (
                      <button
                        key={`p${item.id}`}
                        onClick={() => jumpTo("picking", selected, item.id)}
                      >
                        <ClipboardList />
                        <span>
                          <b>{item.number}</b>
                          <small>配货单 · {item.status}</small>
                        </span>
                      </button>
                    ))}
                    {selected.documents.delivery_notes.map((item) => (
                      <button
                        key={`d${item.id}`}
                        onClick={() => jumpTo("ddt", selected, item.id)}
                      >
                        <Truck />
                        <span>
                          <b>{item.number}</b>
                          <small>DDT · {item.status}</small>
                        </span>
                      </button>
                    ))}
                    {selected.documents.invoices.map((item) => (
                      <button
                        key={`i${item.id}`}
                        onClick={() => jumpTo("invoices", selected, item.id)}
                      >
                        <FileText />
                        <span>
                          <b>{item.number}</b>
                          <small>发票 · {item.status}</small>
                        </span>
                      </button>
                    ))}
                    {!selected.documents.contracts.length &&
                      !selected.documents.proformas.length &&
                      !selected.documents.picking_lists.length &&
                      !selected.documents.delivery_notes.length &&
                      !selected.documents.invoices.length && (
                        <p className="order-notes">尚未生成关联单据</p>
                      )}
                  </div>
                )}
                {detailTab === "logistics" && (
                  <div className="logistics-card">
                    <Truck size={22} />
                    <span>
                      <b>收货地址</b>
                      <p>{selected.shipping_address || "尚未填写收货地址"}</p>
                      <small>
                        要求交付：{selected.requested_delivery_date || "未设置"}{" "}
                        · 已发 {qty(selected.fulfillment.shipped)} /{" "}
                        {qty(selected.fulfillment.ordered)}
                      </small>
                    </span>
                  </div>
                )}
                {detailTab === "audit" && (
                  <div className="audit-timeline">
                    <p>
                      <i />
                      <span>
                        <b>订单最近更新</b>
                        <small>
                          {new Date(selected.updated_at).toLocaleString(
                            "zh-CN",
                          )}
                        </small>
                      </span>
                    </p>
                    {selected.status !== "draft" && (
                      <p>
                        <i />
                        <span>
                          <b>已进入受控履约流程</b>
                          <small>后续状态仅通过业务动作推进</small>
                        </span>
                      </p>
                    )}
                    <p>
                      <i />
                      <span>
                        <b>订单创建</b>
                        <small>
                          {new Date(selected.created_at).toLocaleString(
                            "zh-CN",
                          )}
                        </small>
                      </span>
                    </p>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="order-detail-empty">
              <ShoppingCart size={32} />
              <b>选择一张订单</b>
              <span>查看商品、库存、单据和履约进度</span>
            </div>
          )}
        </aside>
      </div>

      {createOpen && (
        <Modal title="新建销售订单" onClose={() => setCreateOpen(false)}>
          <form className="order-create-form" onSubmit={saveOrder}>
            <div className="order-stepper">
              <span className={createStep >= 1 ? "active" : ""}>
                1 客户与 PO
              </span>
              <i />
              <span className={createStep >= 2 ? "active" : ""}>
                2 商品与价格
              </span>
              <i />
              <span className={createStep >= 3 ? "active" : ""}>
                3 核对提交
              </span>
            </div>
            {createStep === 1 && (
              <div className="form-grid">
                <label>
                  订单号
                  <input
                    required
                    value={form.number}
                    onChange={(e) =>
                      setForm({ ...form, number: e.target.value })
                    }
                  />
                </label>
                <label>
                  客户
                  <SearchableCustomerSelect
                    customers={customers}
                    value={form.customer}
                    onChange={chooseCustomer}
                  />
                </label>
                <label>
                  客户 PO
                  <input
                    value={form.customer_po}
                    onChange={(e) =>
                      setForm({ ...form, customer_po: e.target.value })
                    }
                  />
                </label>
                <label>
                  订单来源
                  <select
                    value={form.source}
                    onChange={(e) =>
                      setForm({ ...form, source: e.target.value })
                    }
                  >
                    {Object.entries(sourceLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  订单日期
                  <input
                    type="date"
                    value={form.order_date}
                    onChange={(e) =>
                      setForm({ ...form, order_date: e.target.value })
                    }
                  />
                </label>
                <label>
                  要求交付日期
                  <input
                    type="date"
                    value={form.requested_delivery_date}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        requested_delivery_date: e.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  付款条件
                  <input
                    value={form.payment_terms}
                    onChange={(e) =>
                      setForm({ ...form, payment_terms: e.target.value })
                    }
                  />
                </label>
                <label>
                  交付条款
                  <input
                    value={form.delivery_terms}
                    onChange={(e) =>
                      setForm({ ...form, delivery_terms: e.target.value })
                    }
                  />
                </label>
                <label>
                  业务负责人
                  <select
                    value={form.sales_owner ?? ""}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        sales_owner: e.target.value
                          ? Number(e.target.value)
                          : null,
                      })
                    }
                  >
                    <option value="">默认当前用户</option>
                    {salesOwners.map((owner) => (
                      <option key={owner.id} value={owner.id}>
                        {owner.name} · {owner.username}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="wide-field">
                  收货地址
                  <textarea
                    rows={2}
                    value={form.shipping_address}
                    onChange={(e) =>
                      setForm({ ...form, shipping_address: e.target.value })
                    }
                  />
                </label>
              </div>
            )}
            {createStep === 2 && (
              <div className="order-product-builder">
                <ProductMultiSelect
                  products={products}
                  selectedIds={form.lines.map((line) => line.product)}
                  token={token}
                  currency={form.currency}
                  onAdd={addProducts}
                />
                <div className="order-lines-editor">
                  <h3>
                    已选商品 <span>{form.lines.length}</span>
                  </h3>
                  {form.lines.map((line, index) => (
                    <article key={line.product}>
                      <AuthenticatedProductImage
                        className="order-product-image"
                        url={line.product_image || ""}
                        token={token}
                        alt={line.sku || ""}
                      />
                      <span>
                        <b>
                          {line.sku} · {line.product_name}
                        </b>
                        <small>
                          {line.ean || "无条码"} · VAT {line.vat_rate || 0}%
                        </small>
                      </span>
                      <label>
                        数量
                        <input
                          type="number"
                          min="0.001"
                          step="0.001"
                          value={line.quantity}
                          onChange={(e) =>
                            updateLine(index, { quantity: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        单价
                        <input
                          type="number"
                          min="0"
                          step="0.0001"
                          value={line.unit_price}
                          onChange={(e) =>
                            updateLine(index, { unit_price: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        折扣 %
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="0.01"
                          value={line.discount_percent}
                          onChange={(e) =>
                            updateLine(index, {
                              discount_percent: e.target.value,
                            })
                          }
                        />
                      </label>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => removeLine(index)}
                      >
                        <Trash2 size={16} />
                      </button>
                    </article>
                  ))}
                </div>
              </div>
            )}
            {createStep === 3 && (
              <div className="order-review">
                <div className="order-review-head">
                  <span>
                    <b>{form.number}</b>
                    <small>
                      {customers.find((item) => item.id === form.customer)
                        ?.name || "未选客户"}{" "}
                      · PO {form.customer_po || "—"}
                    </small>
                  </span>
                  <span>
                    <b>{form.lines.length} 项商品</b>
                    <small>
                      要求交付 {form.requested_delivery_date || "未设置"}
                    </small>
                  </span>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>图片</th>
                        <th>SKU</th>
                        <th>商品</th>
                        <th>数量</th>
                        <th>单价</th>
                        <th>折扣</th>
                        <th>VAT</th>
                        <th>未税金额</th>
                      </tr>
                    </thead>
                    <tbody>
                      {form.lines.map((line) => (
                        <tr key={line.product}>
                          <td>
                            <AuthenticatedProductImage
                              className="order-product-image"
                              url={line.product_image || ""}
                              token={token}
                              alt={line.sku || ""}
                            />
                          </td>
                          <td>{line.sku}</td>
                          <td>{line.product_name}</td>
                          <td>{qty(line.quantity)}</td>
                          <td>{money(line.unit_price)}</td>
                          <td>{line.discount_percent}%</td>
                          <td>{line.vat_rate || 0}%</td>
                          <td>
                            {money(
                              Number(line.quantity) *
                                Number(line.unit_price) *
                                (1 - Number(line.discount_percent) / 100),
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="order-review-total">
                  <span>未税 {money(totalNet)}</span>
                  <span>VAT {money(totalVat)}</span>
                  <strong>含税 {money(totalNet + totalVat)}</strong>
                </div>
                <label>
                  订单备注
                  <textarea
                    rows={3}
                    value={form.notes}
                    onChange={(e) =>
                      setForm({ ...form, notes: e.target.value })
                    }
                  />
                </label>
              </div>
            )}
            <div className="form-actions">
              <button
                type="button"
                onClick={() =>
                  createStep === 1
                    ? setCreateOpen(false)
                    : setCreateStep((step) => step - 1)
                }
              >
                {createStep === 1 ? "取消" : "上一步"}
              </button>
              {createStep < 3 ? (
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    if (createStep === 1 && !form.customer) {
                      setError("请先选择客户。");
                      return;
                    }
                    if (createStep === 2 && !form.lines.length) {
                      setError("请至少添加一项商品。");
                      return;
                    }
                    setCreateStep((step) => step + 1);
                  }}
                >
                  下一步
                </button>
              ) : (
                <button className="primary" disabled={createSubmitting}>
                  <CheckCircle2 size={16} />
                  保存草稿
                </button>
              )}
            </div>
          </form>
        </Modal>
      )}
      {action && (
        <Modal
          title={`${actionTitle} · ${action.order.number}`}
          onClose={() => setAction(null)}
        >
          <form onSubmit={submitAction} className="order-action-form">
            {action.kind === "confirm" && (
              <div className="action-confirm">
                <CheckCircle2 size={28} />
                <span>
                  <b>确认后将锁定客户、价格和商品明细</b>
                  <p>
                    后续请通过库存分配、配货和发货动作推进，不再直接修改订单状态。
                  </p>
                </span>
              </div>
            )}
            {action.kind === "allocate" && (
              <div className="form-grid">
                <label>
                  分配仓库
                  <select
                    required
                    value={actionForm.location}
                    onChange={(e) =>
                      setActionForm({ ...actionForm, location: e.target.value })
                    }
                  >
                    <option value="">请选择内部库位</option>
                    {locations
                      .filter((item) => item.kind === "internal" && item.active)
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.code} · {item.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="checkbox-field">
                  <input
                    type="checkbox"
                    checked={actionForm.partial}
                    onChange={(e) =>
                      setActionForm({
                        ...actionForm,
                        partial: e.target.checked,
                      })
                    }
                  />
                  允许按当前可用量部分预留；可再次选择其他仓库补充分配
                </label>
              </div>
            )}
            {action.kind === "contract" && (
              <div className="form-grid">
                <label>
                  合同编号
                  <input
                    required
                    value={actionForm.number}
                    onChange={(e) =>
                      setActionForm({ ...actionForm, number: e.target.value })
                    }
                  />
                </label>
                <label>
                  开始日期
                  <input
                    required
                    type="date"
                    value={actionForm.issue_date}
                    onChange={(e) =>
                      setActionForm({
                        ...actionForm,
                        issue_date: e.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  结束日期
                  <input
                    type="date"
                    value={actionForm.valid_until}
                    onChange={(e) =>
                      setActionForm({
                        ...actionForm,
                        valid_until: e.target.value,
                      })
                    }
                  />
                </label>
                <div className="wide-field action-confirm">
                  <FileText size={24} />
                  <span>
                    <b>合同金额、客户、付款条件和交付条款将从订单自动带入</b>
                    <p>
                      合同生成后进入销售合同页面签署和生效，不重复手工录入。
                    </p>
                  </span>
                </div>
              </div>
            )}
            {action.kind === "pi" && (
              <div className="form-grid">
                <label>
                  PI 编号
                  <input
                    required
                    value={actionForm.number}
                    onChange={(e) =>
                      setActionForm({ ...actionForm, number: e.target.value })
                    }
                  />
                </label>
                <label>
                  阶段序号
                  <input
                    readOnly
                    type="number"
                    value={actionForm.stage_sequence}
                  />
                </label>
                <label>
                  收款阶段
                  <select
                    value={actionForm.stage_code}
                    onChange={(e) =>
                      setActionForm({
                        ...actionForm,
                        ...piDefaults(action.order, e.target.value),
                      })
                    }
                  >
                    {piStageOptions.map((item) => (
                      <option key={item.code} value={item.code}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  阶段说明
                  <input readOnly value={actionForm.payment_stage} />
                </label>
                <label>
                  本阶段应收
                  <input
                    required
                    readOnly={actionForm.stage_code !== "custom"}
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={actionForm.amount_due}
                    onChange={(e) =>
                      setActionForm({
                        ...actionForm,
                        amount_due: e.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  开具日期
                  <input
                    type="date"
                    value={actionForm.issue_date}
                    onChange={(e) =>
                      setActionForm({
                        ...actionForm,
                        issue_date: e.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  有效期至
                  <input
                    type="date"
                    value={actionForm.valid_until}
                    onChange={(e) =>
                      setActionForm({
                        ...actionForm,
                        valid_until: e.target.value,
                      })
                    }
                  />
                </label>
              </div>
            )}
            {action.kind === "cancel" && (
              <label>
                取消原因
                <textarea
                  required
                  minLength={3}
                  rows={4}
                  value={actionForm.reason}
                  onChange={(e) =>
                    setActionForm({ ...actionForm, reason: e.target.value })
                  }
                />
              </label>
            )}
            {action.kind === "picking" && (
              <>
                <div className="form-grid">
                  <label>
                    配货单号
                    <input
                      required
                      value={actionForm.number}
                      onChange={(e) =>
                        setActionForm({ ...actionForm, number: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    出库库位
                    <select
                      required
                      value={actionForm.location}
                      onChange={(e) =>
                        setActionForm({
                          ...actionForm,
                          location: e.target.value,
                        })
                      }
                    >
                      {locations
                        .filter(
                          (item) => item.kind === "internal" && item.active,
                        )
                        .map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.code} · {item.name}
                          </option>
                        ))}
                    </select>
                  </label>
                </div>
                <div className="picking-wave-lines">
                  <p>
                    <PackageCheck size={17} />
                    只填写本批次实际计划配货数量，剩余数量以后可继续建立下一张配货单。
                  </p>
                  {action.order.lines
                    .filter((line) => Number(line.remaining_to_pick) > 0)
                    .map((line) => (
                      <label key={line.id}>
                        <span>
                          <b>{line.sku}</b>
                          <small>
                            {line.product_name} · 剩余待配{" "}
                            {qty(line.remaining_to_pick)}
                          </small>
                        </span>
                        <input
                          type="number"
                          min="0"
                          max={line.remaining_to_pick || undefined}
                          step="0.001"
                          value={actionForm.lines[line.id!] || "0"}
                          onChange={(e) =>
                            setActionForm({
                              ...actionForm,
                              lines: {
                                ...actionForm.lines,
                                [line.id!]: e.target.value,
                              },
                            })
                          }
                        />
                      </label>
                    ))}
                </div>
              </>
            )}
            <div className="form-actions">
              <button type="button" onClick={() => setAction(null)}>
                取消
              </button>
              <button
                className={
                  action.kind === "cancel" ? "danger-button" : "primary"
                }
              >
                {action.kind === "cancel" ? "确认取消" : "确认执行"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
