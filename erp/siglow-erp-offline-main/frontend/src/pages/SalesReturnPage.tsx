import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ClipboardCheck,
  FileText,
  PackageCheck,
  Plus,
  RotateCcw,
  Truck,
  WalletCards,
  X,
} from "lucide-react";
import { all, api } from "../api";
import AuthenticatedProductImage from "../components/AuthenticatedProductImage";
import Modal from "../components/Modal";
import Notice from "../components/Notice";
import SearchableCustomerSelect from "../components/SearchableCustomerSelect";
import EmailActionButton from "../components/EmailActionButton";
import SearchableEntitySelect from '../components/SearchableEntitySelect'
import { Customer, Location, Product, SalesOrder } from "../types";
import { dialog } from '../dialog'

type InvoiceLine = {
  id: number;
  product: number;
  sku: string;
  product_name?: string;
  description: string;
  returnable_quantity: string;
  delivery_note_line?: number | null;
};
type DeliveryNote = {
  id: number;
  number: string;
  order: number;
  status: string;
  shipping_address: string;
};
type Invoice = {
  id: number;
  number: string;
  customer: number;
  customer_name: string;
  order: number | null;
  status: string;
  currency: string;
  lines: InvoiceLine[];
};
type ReturnLine = {
  id?: number;
  product: number;
  invoice_line?: number | null;
  delivery_note_line?: number | null;
  sku?: string;
  source_reference?: string;
  product_name?: string;
  product_image?: string;
  quantity: string;
  original_sold_quantity?: string | null;
  external_line_reference?: string;
  good_quantity: string;
  damaged_quantity: string;
  repackage_quantity: string;
  repair_quantity: string;
  scrap_quantity: string;
  supplier_return_quantity: string;
  lot_code: string;
};
type ReturnDisposition = {
  id: number;
  classification: string;
  classification_label: string;
  decision: string;
  decision_label: string;
  quantity: string;
  status: string;
  status_label: string;
  sku: string;
  product_name: string;
  source_code: string;
  destination_code: string;
};
type SalesReturn = {
  id: number;
  number: string;
  authorization_number: string;
  return_mode: "return_and_refund" | "refund_only";
  source_type: string;
  customer: number;
  customer_name: string;
  sales_order: number | null;
  sales_invoice: number | null;
  invoice_number: string;
  delivery_note: number | null;
  delivery_note_number: string;
  destination_location: number | null;
  destination_code: string;
  status: string;
  status_label: string;
  platform_name: string;
  platform_order_number: string;
  platform_return_number: string;
  platform_refund_number: string;
  refund_status: string;
  refund_amount: string;
  currency: string;
  reason_code: string;
  responsibility_code: string;
  reason: string;
  return_carrier: string;
  return_tracking_number: string;
  expected_return_date: string | null;
  created_at: string;
  credit_note?: number;
  credit_note_number?: string;
  credit_note_status?: string;
  credit_note_status_label?: string;
  lines: ReturnLine[];
  dispositions: ReturnDisposition[];
};
type DraftLine = ReturnLine & { label: string; maximum: string };
const newNumber = () =>
  `SR-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${Date.now().toString().slice(-5)}`;
const integer = (value: string | number | undefined | null) =>
  Math.round(Number(value || 0)).toLocaleString("zh-CN");
const sourceLabels: Record<string, string> = {
  erp_invoice: "ERP销售发票",
  retail_platform: "零售平台",
  store_pos: "门店/POS",
  manual_exception: "无票售后特批",
};
const refundLabels: Record<string, string> = {
  none: "无需退款",
  pending: "待退款",
  refunded: "平台已退款",
  disputed: "退款争议",
};
const financeReady = (item: SalesReturn) =>
  item.source_type === "erp_invoice"
    ? item.credit_note_status === "settled"
    : item.refund_status !== "pending";
const inventoryReady = (item: SalesReturn) =>
  (item.dispositions || []).every((row) => row.status === "executed");

export default function SalesReturnPage({
  token,
  onOpenCreditNotes,
}: {
  token: string;
  onOpenCreditNotes?: () => void;
}) {
  const [rows, setRows] = useState<SalesReturn[]>([]),
    [customers, setCustomers] = useState<Customer[]>([]),
    [invoices, setInvoices] = useState<Invoice[]>([]),
    [deliveryNotes, setDeliveryNotes] = useState<DeliveryNote[]>([]),
    [locations, setLocations] = useState<Location[]>([]),
    [products, setProducts] = useState<Product[]>([]),
    [orders, setOrders] = useState<SalesOrder[]>([]);
  const [open, setOpen] = useState(false),
    [inspectFor, setInspectFor] = useState<SalesReturn | null>(null),
    [refundFor, setRefundFor] = useState<SalesReturn | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [search, setSearch] = useState(""),
    [status, setStatus] = useState("");
  const blank = () => ({
    number: newNumber(),
    return_mode: "return_and_refund" as "return_and_refund" | "refund_only",
    source_type: "erp_invoice",
    customer: 0,
    sales_order: null as number | null,
    sales_invoice: null as number | null,
    delivery_note: null as number | null,
    destination_location: null as number | null,
    platform_name: "",
    platform_order_number: "",
    platform_return_number: "",
    refund_status: "none",
    currency: "EUR",
    reason_code: "other",
    responsibility_code: "unknown",
    reason: "",
    return_carrier: "",
    return_tracking_number: "",
    expected_return_date: "",
    notes: "",
    lines: [] as DraftLine[],
  });
  const [form, setForm] = useState(blank()),
    [pickLine, setPickLine] = useState(0),
    [productQuery, setProductQuery] = useState("");
  const [inspection, setInspection] = useState<
    {
      id: number;
      good_quantity: string;
      damaged_quantity: string;
      repackage_quantity: string;
      repair_quantity: string;
      scrap_quantity: string;
      supplier_return_quantity: string;
    }[]
  >([]);
  const [refund, setRefund] = useState({
    refund_status: "refunded",
    platform_refund_number: "",
    refund_amount: "0",
  });
  const load = () =>
    Promise.all([
      all<SalesReturn>("/sales-returns/", token),
      all<Customer>("/customers/", token),
      all<Invoice>("/sales-invoices/", token),
      all<DeliveryNote>("/delivery-notes/", token),
      all<Location>("/locations/", token),
      all<Product>("/products/", token),
      all<SalesOrder>("/sales-orders/", token),
    ])
      .then(([a, b, c, d, e, f, g]) => {
        setRows(a);
        setCustomers(b);
        setInvoices(c);
        setDeliveryNotes(d);
        setLocations(e);
        setProducts(f.filter((x) => x.active));
        setOrders(g.filter((x) => !["draft", "cancelled"].includes(x.status)));
      })
      .catch((e) => setError(e.message));
  useEffect(() => {
    void load();
  }, [token]);
  const validInvoices = useMemo(
    () =>
      invoices.filter((x) =>
        ["issued", "partially_paid", "paid"].includes(x.status),
      ),
    [invoices],
  );
  const selectedInvoice = validInvoices.find(
    (x) => x.id === form.sales_invoice,
  );
  const eligibleDeliveryNotes = deliveryNotes.filter(
    (x) => x.order === form.sales_order && x.status === "shipped",
  );
  const eligibleExternalOrders = orders.filter(
    (x) => (!form.customer || x.customer === form.customer) && Boolean(x.external_order_id || x.number),
  );
  const availableInvoiceLines = (selectedInvoice?.lines || []).filter(
    (x) =>
      Number(x.returnable_quantity) > 0 &&
      !form.lines.some((line) => line.invoice_line === x.id),
  );
  const productMatches = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    return products
      .filter(
        (x) =>
          !q ||
          `${x.source_reference} ${x.sku} ${x.ean} ${x.name_zh}`
            .toLowerCase()
            .includes(q),
      )
      .slice(0, 20);
  }, [products, productQuery]);
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(
      (x) =>
        (!status || x.status === status) &&
        (!q ||
          `${x.number} ${x.customer_name} ${x.invoice_number || ""} ${x.platform_order_number || ""}`
            .toLowerCase()
            .includes(q)),
    );
  }, [rows, search, status]);
  function begin() {
    const f = blank();
    f.destination_location =
      locations.find((x) => x.active && x.kind === "internal")?.id || null;
    setForm(f);
    setOpen(true);
    setError("");
  }
  function selectInvoice(id: number) {
    const invoice = validInvoices.find((x) => x.id === id);
    setForm({
      ...form,
      sales_invoice: id || null,
      customer: invoice?.customer || 0,
      sales_order: invoice?.order || null,
      delivery_note: null,
      currency: invoice?.currency || "EUR",
      lines: [],
    });
    setPickLine(0);
  }
  function selectExternalOrder(id: number) {
    const order = orders.find((x) => x.id === id);
    const lines: DraftLine[] = (order?.lines || []).flatMap((line, index) => {
      const product = products.find((x) => x.id === line.product);
      if (!product) return [];
      const maximum = Number(line.shipped_quantity || 0) > 0 ? String(line.shipped_quantity) : String(line.quantity);
      return [{
        ...emptyLine(product, maximum),
        quantity: maximum,
        original_sold_quantity: maximum,
        external_line_reference: String(line.id || index + 1),
      }];
    });
    setForm({
      ...form,
      sales_order: order?.id || null,
      customer: order?.customer || form.customer,
      platform_order_number: order?.external_order_id || order?.number || "",
      currency: order?.currency || form.currency,
      lines,
    });
    setPickLine(0);
  }
  function emptyLine(product: Product, maximum = "1"): DraftLine {
    return {
      product: product.id,
      invoice_line: null,
      label: `${product.source_reference || product.sku} · ${product.name_zh}`,
      maximum,
      quantity: "1",
      original_sold_quantity: maximum,
      external_line_reference: "",
      good_quantity: "0",
      damaged_quantity: "0",
      repackage_quantity: "0",
      repair_quantity: "0",
      scrap_quantity: "0",
      supplier_return_quantity: "0",
      lot_code: "",
    };
  }
  function addInvoiceLine() {
    const line = selectedInvoice?.lines.find((x) => x.id === pickLine);
    const product = products.find((x) => x.id === line?.product);
    if (!line || !product) return;
    setForm({
      ...form,
      lines: [
        ...form.lines,
        {
          ...emptyLine(product, line.returnable_quantity),
          invoice_line: line.id,
          delivery_note_line: form.delivery_note ? line.delivery_note_line || null : null,
          quantity: line.returnable_quantity,
        },
      ],
    });
    setPickLine(0);
  }
  function addProduct(product: Product) {
    if (form.lines.some((x) => x.product === product.id)) return;
    setForm({ ...form, lines: [...form.lines, emptyLine(product)] });
    setProductQuery("");
  }
  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/sales-returns/", token, {
        method: "POST",
        body: JSON.stringify({
          ...form,
          lines: form.lines.map(({ label, maximum, ...line }) => line),
        }),
      });
      setOpen(false);
      setNotice("退货单草稿已创建；批准后可登记在途和实际收货。");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function action(
    item: SalesReturn,
    name: string,
    body: Record<string, unknown> = {},
  ) {
    setBusy(true);
    setError("");
    try {
      await api(`/sales-returns/${item.id}/${name}/`, token, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setNotice(
        name === "receive"
          ? "退货已进入待检隔离区，尚未恢复可销售库存。"
          : "退货流程状态已更新。",
      );
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function beginInspection(item: SalesReturn) {
    setInspectFor(item);
    setInspection(
      item.lines.map((x) => ({
        id: x.id!,
        good_quantity: "0",
        damaged_quantity: "0",
        repackage_quantity: "0",
        repair_quantity: "0",
        scrap_quantity: "0",
        supplier_return_quantity: "0",
      })),
    );
  }
  async function submitInspection(e: FormEvent) {
    e.preventDefault();
    if (!inspectFor) return;
    await action(inspectFor, "inspect", { lines: inspection });
    setInspectFor(null);
  }
  function beginRefund(item: SalesReturn) {
    setRefundFor(item);
    setRefund({
      refund_status:
        item.refund_status === "none" ? "refunded" : item.refund_status,
      platform_refund_number: item.platform_refund_number || "",
      refund_amount: item.refund_amount || "0",
    });
  }
  async function submitRefund(e: FormEvent) {
    e.preventDefault();
    if (!refundFor) return;
    await action(refundFor, "record-refund", refund);
    setRefundFor(null);
  }
  async function createCredit(item: SalesReturn) {
    setBusy(true);
    setError("");
    try {
      await api("/credit-notes/from-return/", token, {
        method: "POST",
        body: JSON.stringify({
          sales_return: item.id,
          number: `CN-${item.number.replace(/^SR-/, "")}`,
          issue_date: new Date().toISOString().slice(0, 10),
        }),
      });
      setNotice("贷项通知单草稿已生成，请进入贷项通知单页面审核并开具。");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function handleDisposition(
    item: SalesReturn,
    disposition: ReturnDisposition,
  ) {
    if (disposition.status === "approved") {
      await action(item, "execute-disposition", {
        disposition: disposition.id,
      });
      return;
    }
    const decision =
      disposition.decision ||
      await dialog.prompt(
        "请输入最终处置：available / repackage / repair / scrap / return_supplier",
        "scrap",
      ) ||
      "";
    if (!decision) return;
    const targetKind =
      decision === "scrap"
        ? "adjustment"
        : decision === "return_supplier"
          ? "supplier"
          : "internal";
    const candidates = locations.filter((row) => row.active && row.kind === targetKind);
    if (!candidates.length) {
      setError(`没有可用的${targetKind}目标仓库，请先维护仓库主数据。`);
      return;
    }
    const code =
      await dialog.prompt(
        `请输入目标仓库代码：${candidates.map((row) => row.code).join(" / ")}`,
        candidates[0].code,
      ) || "";
    const destination = candidates.find((row) => row.code === code);
    if (!destination) {
      setError("目标仓库代码无效。");
      return;
    }
    await action(item, "approve-disposition", {
      disposition: disposition.id,
      decision,
      destination_location: destination.id,
    });
  }
  const updateInspection = (index: number, key: string, value: string) => {
    const next = [...inspection];
    next[index] = { ...next[index], [key]: value };
    setInspection(next);
  };
  return (
    <>
      <section className="panel table-panel exception-workbench">
        <div className="panel-head">
          <div>
            <span className="eyebrow">逆向物流</span>
            <h2>销售退货工作台</h2>
            <p>
              统一处理ERP发票、零售平台和门店退货；收货先入待检区，质检决定库存去向，财务结果独立闭环。
            </p>
          </div>
          <div className="actions">
            {onOpenCreditNotes && (
              <button onClick={onOpenCreditNotes}>
                <FileText size={16} />
                贷项通知单
              </button>
            )}
            <button className="primary" onClick={begin}>
              <Plus size={16} />
              新建退货单
            </button>
          </div>
        </div>
        <Notice text={notice} />
        <Notice text={error} kind="error" />
        <div className="metric-grid compact">
          <article>
            <span>待收货</span>
            <strong>
              {
                rows.filter((x) =>
                  ["approved", "in_transit"].includes(x.status),
                ).length
              }
            </strong>
            <small>已批准或退货在途</small>
          </article>
          <article>
            <span>待质检</span>
            <strong>
              {rows.filter((x) => x.status === "received").length}
            </strong>
            <small>已在隔离区</small>
          </article>
          <article>
            <span>待财务处理</span>
            <strong>
              {
                rows.filter((x) => x.status === "inspected" && !financeReady(x))
                  .length
              }
            </strong>
            <small>贷项或平台退款尚未闭环</small>
          </article>
          <article>
            <span>已完成</span>
            <strong>
              {rows.filter((x) => x.status === "completed").length}
            </strong>
            <small>库存和财务均闭环</small>
          </article>
        </div>
        <div className="toolbar">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索退货单、客户、发票或平台订单"
          />
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">全部状态</option>
            <option value="draft">草稿</option>
            <option value="approved">已批准</option>
            <option value="in_transit">退货在途</option>
            <option value="received">待质检</option>
            <option value="inspected">质检完成</option>
            <option value="completed">已完成</option>
          </select>
          <span>共 {visible.length} 单</span>
        </div>
        {visible.length === 0 && (
          <div className="empty">暂无符合条件的退货单</div>
        )}
        {visible.map((item) => (
          <article className="work-card" key={item.id}>
            <div className="work-head">
              <div>
                <strong>{item.number}</strong>
                <span>
                  {item.customer_name} · {item.return_mode === "refund_only" ? "退款不退货（报损）" : "退货退款"} · {sourceLabels[item.source_type]} ·{" "}
                  {item.invoice_number ||
                    item.platform_order_number ||
                    "无来源单号"}{" "}
                  · {new Date(item.created_at).toLocaleString()}
                </span>
              </div>
              <div className="actions">
                <span className="pill">{item.status_label}</span>
                {item.source_type !== "erp_invoice" && (
                  <span className="pill">
                    {refundLabels[item.refund_status]}
                  </span>
                )}
                {item.status === "inspected" &&
                  item.source_type === "erp_invoice" &&
                  item.credit_note &&
                  item.credit_note_status !== "settled" && (
                    <span className="pill">
                      贷项待处理：
                      {item.credit_note_status_label || item.credit_note_status}
                    </span>
                  )}
                {item.status === "draft" && (
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => void action(item, "approve")}
                  >
                    <CheckCircle2 size={15} />
                    批准
                  </button>
                )}
                {item.status === "approved" && (
                  <button onClick={() => void action(item, "mark-in-transit")}>
                    <Truck size={15} />
                    标记在途
                  </button>
                )}
                {["approved", "in_transit"].includes(item.status) && (
                  <button
                    className="primary"
                    onClick={() => void action(item, "receive")}
                  >
                    <PackageCheck size={15} />
                    确认收货
                  </button>
                )}
                {item.status === "received" && (
                  <button
                    className="primary"
                    onClick={() => beginInspection(item)}
                  >
                    <ClipboardCheck size={15} />
                    录入质检
                  </button>
                )}
                {item.status === "inspected" &&
                  item.source_type === "erp_invoice" &&
                  !item.credit_note && (
                    <button
                      className="primary"
                      onClick={() => void createCredit(item)}
                    >
                      <FileText size={15} />
                      生成贷项单
                    </button>
                  )}
                {item.status === "inspected" &&
                  item.source_type === "erp_invoice" &&
                  item.credit_note &&
                  item.credit_note_status !== "settled" &&
                  onOpenCreditNotes && (
                    <button onClick={onOpenCreditNotes}>
                      <FileText size={15} />
                      处理贷项
                    </button>
                  )}
                {item.status === "inspected" &&
                  item.source_type !== "erp_invoice" && (
                    <button onClick={() => beginRefund(item)}>
                      <WalletCards size={15} />
                      登记退款
                    </button>
                  )}
                {item.status === "inspected" && financeReady(item) && inventoryReady(item) && (
                  <button
                    className="primary"
                    onClick={() => void action(item, "complete")}
                  >
                    完成退货
                  </button>
                )}
                {["draft", "approved", "in_transit"].includes(item.status) && (
                  <button
                    onClick={async () => {
                      const reason = await dialog.prompt("请输入取消原因（至少3个字符）");
                      if (reason) void action(item, "cancel", { reason });
                    }}
                  >
                    <X size={15} />
                    取消
                  </button>
                )}
                <EmailActionButton
                  token={token}
                  label="退货邮件"
                  context={{
                    entityType: "sales_return",
                    entityId: item.id,
                    documentNumber: item.number,
                    recipient:
                      customers.find(
                        (customer) => customer.id === item.customer,
                      )?.email || "",
                    customerName: item.customer_name,
                    subject: `Sales Return ${item.number}`,
                    contextSnapshot: {
                      source_type: item.source_type,
                      status: item.status,
                    },
                  }}
                />
              </div>
            </div>
            <p className="work-note">
              退货授权：{item.authorization_number || "未生成"} · 退货原因：{item.reason}
              {item.source_type === "erp_invoice" && item.credit_note && (
                <>
                  {" "}
                  · 贷项：{item.credit_note_number}（
                  {item.credit_note_status_label || item.credit_note_status}）
                </>
              )}
              {item.source_type !== "erp_invoice" && (
                <>
                  {" "}
                  · 平台：{item.platform_name || "未填写"} · 退款：
                  {refundLabels[item.refund_status]} {item.refund_amount}{" "}
                  {item.currency}
                </>
              )}
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>图片</th>
                    <th>货号 / 商品</th>
                    <th>退货</th>
                    <th>可销售</th>
                    <th>残损</th>
                    <th>换包装</th>
                    <th>维修</th>
                    <th>报废</th>
                    <th>退供应商</th>
                  </tr>
                </thead>
                <tbody>
                  {item.lines.map((line, index) => (
                    <tr key={line.id || index}>
                      <td>
                        <AuthenticatedProductImage
                          url={line.product_image}
                          token={token}
                          alt={line.product_name}
                        />
                      </td>
                      <td>
                        <strong>{line.source_reference || line.sku}</strong>
                        <small>{line.product_name}</small>
                      </td>
                      <td>{integer(line.quantity)}</td>
                      <td>{integer(line.good_quantity)}</td>
                      <td>{integer(line.damaged_quantity)}</td>
                      <td>{integer(line.repackage_quantity)}</td>
                      <td>{integer(line.repair_quantity)}</td>
                      <td>{integer(line.scrap_quantity)}</td>
                      <td>{integer(line.supplier_return_quantity)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {(item.dispositions || []).length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>待处置商品</th>
                      <th>质检分类</th>
                      <th>数量</th>
                      <th>最终处置</th>
                      <th>来源 → 目标</th>
                      <th>状态</th>
                      <th>下一步</th>
                    </tr>
                  </thead>
                  <tbody>
                    {item.dispositions.map((row) => (
                      <tr key={row.id}>
                        <td><strong>{row.sku}</strong><small>{row.product_name}</small></td>
                        <td>{row.classification_label}</td>
                        <td>{integer(row.quantity)}</td>
                        <td>{row.decision_label || "待审批决定"}</td>
                        <td>{row.source_code} → {row.destination_code || "待选择"}</td>
                        <td><span className="pill">{row.status_label}</span></td>
                        <td>
                          {row.status === "pending" && (
                            <button onClick={() => void handleDisposition(item, row)}>审批处置</button>
                          )}
                          {row.status === "approved" && (
                            <button className="primary" onClick={() => void handleDisposition(item, row)}>执行处置</button>
                          )}
                          {row.status === "executed" && "已闭环"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </article>
        ))}
      </section>
      {open && (
        <Modal title="新建销售退货单" onClose={() => setOpen(false)}>
          <form className="form-grid workflow-form" onSubmit={create}>
            <label>
              退货单号
              <input
                required
                value={form.number}
                onChange={(e) => setForm({ ...form, number: e.target.value })}
              />
            </label>
            <label>
              处理模式
              <select
                value={form.return_mode}
                onChange={(e) => {
                  const returnMode = e.target.value as "return_and_refund" | "refund_only"
                  setForm({
                    ...form,
                    return_mode: returnMode,
                    destination_location:
                      returnMode === "refund_only"
                        ? null
                        : locations.find((x) => x.active && x.kind === "internal")?.id || null,
                  })
                }}
              >
                <option value="return_and_refund">退货退款（有实物退回）</option>
                <option value="refund_only">退款不退货（报损）</option>
              </select>
            </label>
            <label>
              退货来源
              <select
                value={form.source_type}
                onChange={(e) =>
                  setForm({
                    ...blank(),
                    number: form.number,
                    return_mode: form.return_mode,
                    destination_location:
                      form.return_mode === "refund_only"
                        ? null
                        : form.destination_location,
                    source_type: e.target.value,
                  })
                }
              >
                <option value="erp_invoice">ERP销售发票</option>
                <option value="retail_platform">零售平台</option>
                <option value="store_pos">门店/POS</option>
                <option value="manual_exception">无票售后特批</option>
              </select>
            </label>
            {form.source_type === "erp_invoice" ? (
              <>
                <label>
                  原销售发票
                  <SearchableEntitySelect
                    required
                    clearable={false}
                    value={form.sales_invoice || ""}
                    onChange={(value) => selectInvoice(Number(value))}
                    options={validInvoices.map((x) => ({ value: x.id, label: x.number, description: x.customer_name, keywords: String(x.order || '') }))}
                    placeholder="选择已开具发票"
                    searchPlaceholder="搜索发票号、客户或订单号"
                  />
                </label>
                <label>
                  客户
                  <input
                    readOnly
                    value={
                      customers.find((x) => x.id === form.customer)?.name ||
                      "选择发票后自动带出"
                    }
                  />
                </label>
                <label>
                  原 DDT（可选）
                  <SearchableEntitySelect
                    value={form.delivery_note || ""}
                    onChange={(value) => setForm({
                      ...form,
                      delivery_note: Number(value) || null,
                      lines: [],
                    })}
                    options={eligibleDeliveryNotes.map((x) => ({ value: x.id, label: x.number, description: x.shipping_address || '地址未设置' }))}
                    placeholder="未指定原 DDT"
                    searchPlaceholder="搜索 DDT 单号或地址"
                  />
                </label>
              </>
            ) : (
              <>
                <label className="wide-field">
                  客户
                  <SearchableCustomerSelect
                    customers={customers}
                    value={form.customer}
                    onChange={(customer) => setForm({ ...form, customer, sales_order: null, platform_order_number: "", lines: [] })}
                  />
                </label>
                <label>
                  平台/门店名称
                  <input
                    required
                    value={form.platform_name}
                    onChange={(e) =>
                      setForm({ ...form, platform_name: e.target.value })
                    }
                  />
                </label>
                {form.source_type === "manual_exception" ? <label>
                  特批来源单号
                  <input required value={form.platform_order_number} onChange={(e) => setForm({ ...form, platform_order_number: e.target.value })}/>
                  <small>仅无票售后特批允许手工登记；操作将进入审计日志。</small>
                </label> : <label>
                  原销售订单
                  <SearchableEntitySelect required clearable={false} value={form.sales_order || ""} onChange={(value) => selectExternalOrder(Number(value))} options={eligibleExternalOrders.map((order) => ({ value: order.id, label: order.external_order_id || order.number, description: `${order.customer_name} · ${order.status_label}`, keywords: `${order.number} ${order.customer_po || ''}` }))} placeholder="选择已导入/已登记订单" searchPlaceholder="搜索订单号、客户或客户 PO"/>
                  <small>{form.platform_order_number ? `已锁定来源号：${form.platform_order_number}` : "选择后自动带出客户、币种和商品明细"}</small>
                </label>}
                <label>
                  平台退货号
                  <input
                    value={form.platform_return_number}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        platform_return_number: e.target.value,
                      })
                    }
                  />
                </label>
                <label>
                  退款状态
                  <select
                    value={form.refund_status}
                    onChange={(e) =>
                      setForm({ ...form, refund_status: e.target.value })
                    }
                  >
                    <option value="none">无需退款</option>
                    <option value="pending">待退款</option>
                    <option value="refunded">平台已退款</option>
                    <option value="disputed">退款争议</option>
                  </select>
                </label>
              </>
            )}
            {form.return_mode === "return_and_refund" ? (
              <>
                <label>
                  良品目标仓
                  <SearchableEntitySelect
                    required
                    clearable={false}
                    value={form.destination_location || ""}
                    onChange={(value) =>
                      setForm({
                        ...form,
                        destination_location: Number(value),
                      })
                    }
                    options={locations.filter((x) => x.active && x.kind === "internal").map((x) => ({ value: x.id, label: `${x.code} · ${x.name}` }))}
                    placeholder="选择内部仓库"
                    searchPlaceholder="搜索仓库编码或名称"
                  />
                </label>
                <label>
                  退货物流公司
                  <input value={form.return_carrier} onChange={(e)=>setForm({...form,return_carrier:e.target.value})}/>
                </label>
                <label>
                  退货物流单号
                  <input value={form.return_tracking_number} onChange={(e)=>setForm({...form,return_tracking_number:e.target.value})}/>
                </label>
                <label>
                  预计退回日期
                  <input type="date" value={form.expected_return_date} onChange={(e)=>setForm({...form,expected_return_date:e.target.value})}/>
                </label>
              </>
            ) : (
              <div className="boundary-note wide-field">
                <b>退款不退货：</b>批准后直接进入财务处理，不生成在途、收货、质检或库存流水。
              </div>
            )}
            <label>
              责任归属
              <select
                value={form.responsibility_code}
                onChange={(e) => setForm({ ...form, responsibility_code: e.target.value })}
              >
                <option value="unknown">待判定</option>
                <option value="customer">客户责任</option>
                <option value="sales">销售责任</option>
                <option value="warehouse">仓库责任</option>
                <option value="logistics">物流责任</option>
                <option value="supplier">供应商责任</option>
                <option value="platform">平台责任</option>
              </select>
            </label>
            <label>
              退货原因类型
              <select value={form.reason_code} onChange={(e)=>setForm({...form,reason_code:e.target.value})}>
                <option value="defective">商品故障</option>
                <option value="damaged">商品破损</option>
                <option value="wrong_item">错发商品</option>
                <option value="not_as_described">与描述不符</option>
                <option value="changed_mind">客户改变主意</option>
                <option value="delivery_issue">配送问题</option>
                <option value="other">其他</option>
              </select>
            </label>
            <label className="wide-field">
              退货原因说明
              <textarea
                required
                value={form.reason}
                onChange={(e) => setForm({ ...form, reason: e.target.value })}
              />
            </label>
            {form.source_type === "erp_invoice" ? (
              <div className="wide-field scanner-row">
                <label>
                  从发票选择商品
                  <SearchableEntitySelect value={pickLine || ""} onChange={(value) => setPickLine(Number(value))} options={availableInvoiceLines.map((x) => ({ value: x.id, label: `${x.sku} · ${x.product_name || x.description}`, description: `可退 ${integer(x.returnable_quantity)}` }))} placeholder="选择可退商品" searchPlaceholder="搜索 SKU 或商品名称"/>
                </label>
                <button
                  type="button"
                  disabled={!pickLine}
                  onClick={addInvoiceLine}
                >
                  <Plus size={16} />
                  加入
                </button>
              </div>
            ) : (
              <div className="wide-field product-picker">
                <input
                  value={productQuery}
                  onChange={(e) => setProductQuery(e.target.value)}
                  placeholder="搜索货号、SKU、EAN或商品名称"
                />
                {productQuery && (
                  <div className="product-picker-results">
                    {productMatches.map((product) => (
                      <button
                        type="button"
                        key={product.id}
                        onClick={() => addProduct(product)}
                      >
                        <AuthenticatedProductImage
                          url={product.image_url}
                          token={token}
                          alt={product.name_zh}
                        />
                        <span>
                          <b>{product.source_reference || product.sku}</b>
                          <small>{product.name_zh}</small>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="wide-field table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>商品</th>
                    {form.source_type !== "erp_invoice" && <th>原售数量</th>}
                    <th>本次退货</th>
                    <th>外部行号/批次</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {form.lines.map((line, index) => (
                    <tr key={`${line.product}-${index}`}>
                      <td>{line.label}</td>
                      {form.source_type !== "erp_invoice" && (
                        <td>
                          <input
                            type="number"
                            min="1"
                            step="1"
                            value={line.original_sold_quantity || ""}
                            onChange={(e) => {
                              const lines = [...form.lines];
                              lines[index] = {
                                ...line,
                                original_sold_quantity: e.target.value,
                                maximum: e.target.value,
                              };
                              setForm({ ...form, lines });
                            }}
                          />
                        </td>
                      )}
                      <td>
                        <input
                          type="number"
                          min="1"
                          max={line.maximum}
                          step="1"
                          value={line.quantity}
                          onChange={(e) => {
                            const lines = [...form.lines];
                            lines[index] = {
                              ...line,
                              quantity: e.target.value,
                            };
                            setForm({ ...form, lines });
                          }}
                        />
                      </td>
                      <td>
                        <input
                          value={
                            form.source_type === "erp_invoice"
                              ? line.lot_code
                              : line.external_line_reference || ""
                          }
                          onChange={(e) => {
                            const lines = [...form.lines];
                            lines[index] =
                              form.source_type === "erp_invoice"
                                ? { ...line, lot_code: e.target.value }
                                : {
                                    ...line,
                                    external_line_reference: e.target.value,
                                  };
                            setForm({ ...form, lines });
                          }}
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          onClick={() =>
                            setForm({
                              ...form,
                              lines: form.lines.filter((_, i) => i !== index),
                            })
                          }
                        >
                          <X size={15} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="form-actions">
              <button type="button" onClick={() => setOpen(false)}>
                取消
              </button>
              <button className="primary" disabled={busy || !form.lines.length}>
                创建退货单
              </button>
            </div>
          </form>
        </Modal>
      )}
      {inspectFor && (
        <Modal
          title={`质检退货 ${inspectFor.number}`}
          onClose={() => setInspectFor(null)}
        >
          <form className="workflow-form" onSubmit={submitInspection}>
            <p className="modal-intro">
              每行分类数量之和必须等于实际收货数量。可销售品回到目标仓，其他商品进入对应处置区。
            </p>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>商品</th>
                    <th>收货</th>
                    <th>可销售</th>
                    <th>残损</th>
                    <th>换包装</th>
                    <th>维修</th>
                    <th>报废</th>
                    <th>退供应商</th>
                  </tr>
                </thead>
                <tbody>
                  {inspectFor.lines.map((line, index) => (
                    <tr key={line.id}>
                      <td>
                        {line.source_reference || line.sku}
                        <small>{line.product_name}</small>
                      </td>
                      <td>{integer(line.quantity)}</td>
                      {(
                        [
                          "good_quantity",
                          "damaged_quantity",
                          "repackage_quantity",
                          "repair_quantity",
                          "scrap_quantity",
                          "supplier_return_quantity",
                        ] as const
                      ).map((key) => (
                        <td key={key}>
                          <input
                            type="number"
                            min="0"
                            max={line.quantity}
                            step="1"
                            value={inspection[index]?.[key] || "0"}
                            onChange={(e) =>
                              updateInspection(index, key, e.target.value)
                            }
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="form-actions">
              <button type="button" onClick={() => setInspectFor(null)}>
                取消
              </button>
              <button className="primary" disabled={busy}>
                <ClipboardCheck size={16} />
                提交质检
              </button>
            </div>
          </form>
        </Modal>
      )}
      {refundFor && (
        <Modal
          title={`登记退款 ${refundFor.number}`}
          onClose={() => setRefundFor(null)}
        >
          <form className="form-grid workflow-form" onSubmit={submitRefund}>
            <label>
              退款状态
              <select
                value={refund.refund_status}
                onChange={(e) =>
                  setRefund({ ...refund, refund_status: e.target.value })
                }
              >
                <option value="pending">待退款</option>
                <option value="refunded">平台已退款</option>
                <option value="disputed">退款争议</option>
                <option value="none">无需退款</option>
              </select>
            </label>
            <label>
              平台退款单号
              <input
                required={refund.refund_status === "refunded"}
                value={refund.platform_refund_number}
                onChange={(e) =>
                  setRefund({
                    ...refund,
                    platform_refund_number: e.target.value,
                  })
                }
              />
            </label>
            <label>
              退款金额
              <input
                type="number"
                min="0"
                step="0.01"
                value={refund.refund_amount}
                onChange={(e) =>
                  setRefund({ ...refund, refund_amount: e.target.value })
                }
              />
            </label>
            <div className="form-actions">
              <button type="button" onClick={() => setRefundFor(null)}>
                取消
              </button>
              <button className="primary" disabled={busy}>
                保存退款结果
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
