import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  Banknote,
  CheckCircle2,
  Download,
  FilePlus2,
  Eye,
  RefreshCcw,
  Send,
  XCircle,
} from "lucide-react";
import { all, api, Page } from "../api";
import Modal from "../components/Modal";
import Notice from "../components/Notice";
import EmailActionButton from "../components/EmailActionButton";
import SearchableCustomerSelect from '../components/SearchableCustomerSelect'
import SearchableEntitySelect from '../components/SearchableEntitySelect'
import SearchableProductSelect from '../components/SearchableProductSelect'
import { externalSalesPrice } from "../pricing";
import { Customer, DeliveryNote, Product, SalesOrder } from "../types";
import { dialog } from '../dialog'
import { consumeSalesFlowFocus } from '../salesFlowFocus'

type InvoiceLine = {
  id?: number;
  product: number | null;
  order_line?: number;
  delivery_note_line?: number;
  sku?: string;
  description: string;
  quantity: string;
  unit_price: string;
  discount_percent: string;
  vat_rate: string;
};
type Invoice = {
  id: number;
  number: string;
  customer: number;
  customer_name: string;
  order: number | null;
  order_number: string | null;
  delivery_note: number | null;
  delivery_note_number: string | null;
  invoice_date: string;
  operation_date: string | null;
  sdi_document_type: "TD01" | "TD24";
  sdi_submission_deadline: string;
  due_date: string | null;
  currency: string;
  exchange_rate_to_eur: string;
  status: string;
  status_label: string;
  sdi_status: string;
  sdi_status_label: string;
  notes: string;
  subtotal: string;
  vat_total: string;
  total: string;
  paid_amount: string;
  credited_amount: string;
  outstanding_amount: string;
  created_by: number | null;
  reviewed_by: number | null;
  reviewed_at: string | null;
  review_note: string;
  issued_by: number | null;
  issued_at: string | null;
  created_at: string;
  updated_at: string;
  sdi_prepared_by: number | null;
  lines: InvoiceLine[];
};
type InvoiceSummary = {
  invoice_count: number;
  open_count: number;
  paid_count: number;
  overdue_count: number;
  currencies: Array<{
    currency: string;
    invoice_total: string;
    outstanding: string;
    overdue: string;
    base_eur: string;
  }>;
};
const blankLine = (): InvoiceLine => ({
  product: null,
  description: "",
  quantity: "1",
  unit_price: "0",
  discount_percent: "0",
  vat_rate: "22",
});
const money = (value: number, currency = "EUR") =>
  new Intl.NumberFormat("it-IT", { style: "currency", currency }).format(
    value || 0,
  );
async function loadProducts(token: string) {
  const first = await api<Page<Product>>("/products/?page_size=200", token);
  const pages = Math.ceil(first.count / 200);
  const rest =
    pages > 1
      ? await Promise.all(
          Array.from({ length: pages - 1 }, (_, i) =>
            api<Page<Product>>(`/products/?page_size=200&page=${i + 2}`, token),
          ),
        )
      : [];
  return [...first.results, ...rest.flatMap((page) => page.results)];
}

export default function InvoicePage({
  token,
  onOpenReceivables,
  onNavigate,
}: {
  token: string;
  onOpenReceivables: () => void;
  onNavigate: (page: string) => void;
}) {
  const [invoices, setInvoices] = useState<Invoice[]>([]),
    [customers, setCustomers] = useState<Customer[]>([]),
    [products, setProducts] = useState<Product[]>([]),
    [orders, setOrders] = useState<SalesOrder[]>([]),
    [ddts, setDdts] = useState<DeliveryNote[]>([]),
    [summary, setSummary] = useState<InvoiceSummary | null>(null);
  const [filter, setFilter] = useState("open"),
    [search, setSearch] = useState(""),
    [dateFrom, setDateFrom] = useState(
      `${new Date().toISOString().slice(0, 7)}-01`,
    ),
    [dateTo, setDateTo] = useState(new Date().toISOString().slice(0, 10)),
    [form, setForm] = useState<any>(null),
    [selected, setSelected] = useState<Invoice | null>(null),
    [busy, setBusy] = useState(""),
    [notice, setNotice] = useState(""),
    [error, setError] = useState("");
  const empty = () => ({
    number: `INV-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-`,
    customer: 0,
    order: null,
    delivery_note: null,
    invoice_date: new Date().toISOString().slice(0, 10),
    operation_date: new Date().toISOString().slice(0, 10),
    sdi_document_type: "TD01",
    due_date: "",
    currency: "EUR",
    exchange_rate_to_eur: "1",
    notes: "",
    lines: [blankLine()],
  });
  const load = () =>
    Promise.all([
      all<Invoice>("/sales-invoices/", token),
      all<Customer>("/customers/", token),
      loadProducts(token),
      all<SalesOrder>("/sales-orders/", token),
      all<DeliveryNote>("/delivery-notes/", token),
    ]).then(([i, c, p, o, d]) => {
      setInvoices(i);
      setCustomers(c);
      setProducts(p);
      setOrders(o);
      setDdts(d);
      const focus = consumeSalesFlowFocus("invoices");
      if (focus?.entityId) setSelected(i.find((row) => row.id === focus.entityId) || null);
    });
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [token]);
  useEffect(() => {
    const params = new URLSearchParams();
    if (dateFrom) params.set("date_from", dateFrom);
    if (dateTo) params.set("date_to", dateTo);
    api<InvoiceSummary>(`/sales-invoices/summary/?${params.toString()}`, token)
      .then(setSummary)
      .catch((e) => setError(e.message));
  }, [token, dateFrom, dateTo]);
  const overdue = (i: Invoice) =>
    !["paid", "cancelled", "draft"].includes(i.status) &&
    Boolean(i.due_date) &&
    new Date(i.due_date as string) < new Date() &&
    Number(i.outstanding_amount) > 0;
  const periodInvoices = useMemo(
    () =>
      invoices.filter(
        (invoice) =>
          (!dateFrom || invoice.invoice_date >= dateFrom) &&
          (!dateTo || invoice.invoice_date <= dateTo),
      ),
    [invoices, dateFrom, dateTo],
  );
  const visible = useMemo(
    () =>
      periodInvoices.filter(
        (i) =>
          (filter === "all" ||
            (filter === "open"
              ? ["draft", "issued", "partially_paid"].includes(i.status)
              : filter === "overdue"
                ? overdue(i)
                : i.status === filter)) &&
          `${i.number} ${i.customer_name}`
            .toLowerCase()
            .includes(search.toLowerCase()),
      ),
    [periodInvoices, filter, search],
  );
  function updateLine(index: number, patch: Partial<InvoiceLine>) {
    const lines = [...form.lines];
    lines[index] = { ...lines[index], ...patch };
    setForm({ ...form, lines });
  }
  function chooseDelivery(value: string) {
    const delivery = value
      ? ddts.find((d) => d.id === Number(value))
      : undefined;
    if (!delivery) {
      setForm({ ...form, delivery_note: null });
      return;
    }
    const order = orders.find((o) => o.id === delivery.order);
    const lines = delivery.lines
      .filter((line) => Number(line.remaining_to_invoice) > 0)
      .map((line) => {
        const product = products.find((p) => p.id === line.product),
          orderLine = order?.lines.find((x) => x.id === line.order_line);
        return {
          product: line.product,
          order_line: line.order_line,
          delivery_note_line: line.id,
          description: orderLine?.description || product?.name_zh || line.sku,
          quantity: line.remaining_to_invoice,
          unit_price: orderLine?.unit_price || "0",
          discount_percent: orderLine?.discount_percent || "0",
          vat_rate: orderLine?.vat_rate || product?.vat_rate || "22",
        };
      });
    setForm({
      ...form,
      customer: order?.customer || form.customer,
      order: delivery.order,
      delivery_note: delivery.id,
      operation_date: delivery.issue_date,
      sdi_document_type: "TD24",
      lines,
    });
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy("save");
    setError("");
    try {
      await api("/sales-invoices/", token, {
        method: "POST",
        body: JSON.stringify({
          ...form,
          customer: Number(form.customer),
          order: form.order ? Number(form.order) : null,
          delivery_note: form.delivery_note ? Number(form.delivery_note) : null,
          due_date: form.due_date || null,
          lines: form.lines.map((l: InvoiceLine) => ({
            ...l,
            product: l.product ? Number(l.product) : null,
          })),
        }),
      });
      setNotice("发票草稿已创建");
      setForm(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function action(
    invoice: Invoice,
    type: "review" | "issue" | "cancel" | "prepare-sdi" | "prepare-email",
  ) {
    if (
      type === "cancel" &&
      !await dialog.confirm(`确认取消发票 ${invoice.number}？`)
    )
      return;
    setBusy(`${type}-${invoice.id}`);
    try {
      const reviewNote =
        type === "review"
          ? await dialog.prompt("复核意见（可留空）", invoice.review_note || "")
          : null;
      if (type === "review" && reviewNote === null) return;
      await api(`/sales-invoices/${invoice.id}/${type}/`, token, {
        method: "POST",
        body: JSON.stringify(
          type === "review" ? { review_note: reviewNote } : {},
        ),
      });
      if (type.startsWith("prepare-"))
        setNotice(
          `已为 ${invoice.number} 创建接口任务，可在“接口中心”核对和执行。`,
        );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function download(
    invoice: Invoice,
    kind: "pdf" | "xlsx" | "fatturapa-xml",
  ) {
    try {
      const response = await fetch(
        `/api/v1/sales-invoices/${invoice.id}/download-${kind}/`,
        { headers: { Authorization: `Token ${token}` } },
      );
      if (!response.ok) throw new Error(await response.text());
      const url = URL.createObjectURL(await response.blob()),
        link = document.createElement("a");
      link.href = url;
      link.download = `INVOICE-${invoice.number}.${kind === "fatturapa-xml" ? "xml" : kind}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function nextStep(invoice: Invoice) {
    if (invoice.status === "cancelled") return <span className="pill">已取消</span>;
    if (invoice.status === "draft" && !invoice.reviewed_by)
      return (
        <button className="primary" disabled={Boolean(busy)} onClick={() => action(invoice, "review")}>
          <CheckCircle2 size={14} />财务复核
        </button>
      );
    if (invoice.status === "draft")
      return (
        <button className="primary" disabled={Boolean(busy)} onClick={() => action(invoice, "issue")}>
          <CheckCircle2 size={14} />确认开具
        </button>
      );
    if (["not_configured", "rejected"].includes(invoice.sdi_status))
      return (
        <button className="primary" disabled={Boolean(busy)} onClick={() => action(invoice, "prepare-sdi")}>
          <Send size={14} />{invoice.sdi_status === "rejected" ? "重新准备 SDI" : "准备 SDI"}
        </button>
      );
    if (invoice.sdi_status === "ready") return <span className="pill">下一步：接口中心发送</span>;
    if (invoice.sdi_status === "sent") return <span className="pill">下一步：等待 SDI 回执</span>;
    if (Number(invoice.outstanding_amount) > 0)
      return <button className="primary" onClick={onOpenReceivables}><Banknote size={14} />登记/核销回款</button>;
    return <span className="pill">流程已完成</span>;
  }
  return (
    <section className="panel commercial-workbench">
      <div className="commercial-top">
        <div>
          <span className="eyebrow">发票控制</span>
          <h2>发票管理</h2>
          <p>
            管理内部发票、VAT、到期日和应收余额；SDI 状态仅展示真实配置情况。
          </p>
        </div>
        <div className="actions">
          <button onClick={onOpenReceivables}>查看回款</button>
          <button className="primary" onClick={() => setForm(empty())}>
            <FilePlus2 size={16} />
            新建发票
          </button>
        </div>
      </div>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <div className="boundary-note">
        <b>SDI 边界：</b>
        系统可生成并归档正式 FatturaPA XML；只有配置真实 SDI
        网关并收到外部回执后，才会标记为已提交或已送达。
      </div>
      <div className="commercial-metrics">
        <div>
          <span>未结发票</span>
          <strong>{summary?.open_count ?? 0}</strong>
          <small>已开具及部分回款</small>
        </div>
        <div>
          <span>应收余额（按币种）</span>
          <strong>
            {summary?.currencies.filter((row) => Number(row.outstanding) !== 0).map((row) => (
              <span key={row.currency}>{money(Number(row.outstanding), row.currency)} </span>
            ))}
          </strong>
          <small>禁止跨币种直接混加</small>
        </div>
        <div className={(summary?.overdue_count ?? 0) > 0 ? "warning" : ""}>
          <span>逾期</span>
          <strong>{summary?.overdue_count ?? 0}</strong>
          <small>超过到期日且未结清</small>
        </div>
        <div>
          <span>筛选期内已结清</span>
          <strong>{summary?.paid_count ?? 0}</strong>
          <small>按发票日期口径</small>
        </div>
      </div>
      <div className="commercial-toolbar">
        <input
          placeholder="搜索发票号或客户"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <label>
          从
          <input
            type="date"
            value={dateFrom}
            onChange={(event) => setDateFrom(event.target.value)}
          />
        </label>
        <label>
          至
          <input
            type="date"
            min={dateFrom || undefined}
            value={dateTo}
            onChange={(event) => setDateTo(event.target.value)}
          />
        </label>
        <button onClick={() => { setDateFrom(""); setDateTo(""); }}>
          全部日期
        </button>
        {[
          "open",
          "draft",
          "issued",
          "partially_paid",
          "paid",
          "overdue",
          "all",
        ].map((s) => (
          <button
            key={s}
            className={filter === s ? "active" : ""}
            onClick={() => setFilter(s)}
          >
            {
              (
                {
                  open: "处理中",
                  draft: "草稿",
                  issued: "已开具",
                  partially_paid: "部分回款",
                  paid: "已结清",
                  overdue: "逾期",
                  all: "全部",
                } as Record<string, string>
              )[s]
            }
          </button>
        ))}
        <button onClick={() => load()}>
          <RefreshCcw size={15} />
          刷新
        </button>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>发票号</th>
              <th>客户</th>
              <th>日期/到期日</th>
              <th>来源</th>
              <th>未税</th>
              <th>VAT</th>
              <th>含税</th>
              <th>回款/贷项/未收</th>
              <th>SDI</th>
              <th>状态</th>
              <th>职责链</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((i) => (
              <tr key={i.id} className={overdue(i) ? "row-warning" : ""}>
                <td>
                  <button className="link-button" onClick={() => setSelected(i)}>
                    <b>{i.number}</b>
                  </button>
                </td>
                <td>{i.customer_name}</td>
                <td>
                  {i.invoice_date}
                  <small className="cell-note">
                    到期 {i.due_date || "未设置"}
                  </small>
                </td>
                <td>{i.delivery_note_number || i.order_number || "手工"}</td>
                <td>{money(Number(i.subtotal), i.currency)}</td>
                <td>{money(Number(i.vat_total), i.currency)}</td>
                <td>
                  <b>{money(Number(i.total), i.currency)}</b>
                  <small className="cell-note">
                    汇率 {i.exchange_rate_to_eur} · EUR 基准 {money(Number(i.total) * Number(i.exchange_rate_to_eur || 0), "EUR")}
                  </small>
                </td>
                <td>
                  {money(Number(i.paid_amount), i.currency)}
                  <small className="cell-note">
                    贷项 {money(Number(i.credited_amount), i.currency)} · 未收{" "}
                    {money(Number(i.outstanding_amount), i.currency)}
                  </small>
                </td>
                <td>
                  <span className={`pill sdi-${i.sdi_status}`}>
                    {i.sdi_status_label}
                  </span>
                  <small className="cell-note">
                    {i.sdi_document_type} · 截止 {i.sdi_submission_deadline}
                  </small>
                </td>
                <td>
                  <span
                    className={`pill doc-${overdue(i) ? "overdue" : i.status}`}
                  >
                    {overdue(i) ? "逾期" : i.status_label}
                  </span>
                </td>
                <td>
                  <small className="cell-note">
                    制单 #{i.created_by || "—"} · 复核 #{i.reviewed_by || "—"}
                    <br />
                    签发 #{i.issued_by || "—"} · SDI 准备 #
                    {i.sdi_prepared_by || "—"}
                  </small>
                </td>
                <td>
                  <button onClick={() => setSelected(i)}>
                    <Eye size={14} />
                    详情
                  </button>
                  {nextStep(i)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {visible.length === 0 && <div className="empty">当前筛选没有发票</div>}
      </div>
      {selected && (
        <Modal title={`发票详情 · ${selected.number}`} onClose={() => setSelected(null)}>
          <div className="workflow-kpis">
            <article><small>客户</small><strong>{selected.customer_name}</strong></article>
            <article><small>含税金额</small><strong>{money(Number(selected.total), selected.currency)}</strong></article>
            <article><small>EUR 基准金额</small><strong>{money(Number(selected.total) * Number(selected.exchange_rate_to_eur || 0), "EUR")}</strong></article>
            <article><small>兑 EUR 汇率</small><strong>{selected.exchange_rate_to_eur}</strong></article>
            <article><small>未收余额</small><strong>{money(Number(selected.outstanding_amount), selected.currency)}</strong></article>
            <article><small>SDI</small><strong>{selected.sdi_status_label}</strong></article>
            <article><small>SDI 类型/截止日</small><strong>{selected.sdi_document_type} · {selected.sdi_submission_deadline}</strong></article>
          </div>
          <div className="actions">
            <button onClick={() => onNavigate("customers")}>客户资料</button>
            {selected.order && <button onClick={() => onNavigate("orders")}>销售订单 {selected.order_number}</button>}
            {selected.delivery_note && <button onClick={() => onNavigate("delivery")}>DDT {selected.delivery_note_number}</button>}
            <button onClick={onOpenReceivables}>回款与应收</button>
            {selected.status === "draft" && (
              <button disabled={Boolean(busy)} onClick={() => action(selected, "cancel")}>
                <XCircle size={14} />取消草稿
              </button>
            )}
            {selected.status !== "draft" && (
              <>
                <button onClick={() => void download(selected, "pdf")}><Download size={14} />PDF</button>
                <button onClick={() => void download(selected, "xlsx")}><Download size={14} />Excel</button>
                <button onClick={() => void download(selected, "fatturapa-xml")}><Download size={14} />FatturaPA XML</button>
                <EmailActionButton
                  token={token}
                  label="撰写发票邮件"
                  context={{
                    entityType: "sales_invoice",
                    entityId: selected.id,
                    documentNumber: selected.number,
                    recipient: customers.find((customer) => customer.id === selected.customer)?.email || "",
                    customerName: selected.customer_name,
                    subject: `Invoice ${selected.number}`,
                    attachments: [
                      { label: `${selected.number}.pdf`, kind: "sales_invoice_pdf" },
                      { label: `${selected.number}.xlsx`, kind: "sales_invoice_xlsx" },
                    ],
                  }}
                />
              </>
            )}
          </div>
          <div className="workflow-table">
            <table>
              <thead><tr><th>SKU/说明</th><th>数量</th><th>单价</th><th>折扣</th><th>VAT</th></tr></thead>
              <tbody>{selected.lines.map((line, index) => (
                <tr key={line.id || index}><td><b>{line.sku || "—"}</b><br/><small>{line.description}</small></td><td>{line.quantity}</td><td>{money(Number(line.unit_price), selected.currency)}</td><td>{line.discount_percent}%</td><td>{line.vat_rate}%</td></tr>
              ))}</tbody>
            </table>
          </div>
          <p className="cell-note">制单 #{selected.created_by || "—"} · 复核 #{selected.reviewed_by || "—"} · 签发 #{selected.issued_by || "—"} · SDI 准备 #{selected.sdi_prepared_by || "—"}</p>
        </Modal>
      )}
      {form && (
        <Modal title="新建内部发票" onClose={() => setForm(null)}>
          <form onSubmit={save}>
            <div className="form-grid">
              <label>
                发票号
                <input
                  required
                  value={form.number}
                  onChange={(e) => setForm({ ...form, number: e.target.value })}
                />
              </label>
              <label>
                客户
                <SearchableCustomerSelect customers={customers} value={form.customer} onChange={(customer) => setForm({ ...form, customer, order: null, delivery_note: null })}/>
              </label>
              <label>
                发票日期
                <input
                  required
                  type="date"
                  value={form.invoice_date}
                  onChange={(e) =>
                    setForm({ ...form, invoice_date: e.target.value })
                  }
                />
              </label>
              <label>
                到期日
                <input
                  type="date"
                  value={form.due_date}
                  onChange={(e) =>
                    setForm({ ...form, due_date: e.target.value })
                  }
                />
              </label>
              <label>
                SDI 发票类型
                <select
                  value={form.sdi_document_type}
                  onChange={(event) =>
                    setForm({ ...form, sdi_document_type: event.target.value })
                  }
                >
                  <option value="TD01">TD01 即时发票</option>
                  <option value="TD24">TD24 延迟发票（必须关联 DDT）</option>
                </select>
              </label>
              <label>
                业务发生日
                <input
                  required
                  type="date"
                  value={form.operation_date}
                  onChange={(event) =>
                    setForm({ ...form, operation_date: event.target.value })
                  }
                />
              </label>
              <label>
                币种
                <select
                  value={form.currency}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      currency: event.target.value,
                      exchange_rate_to_eur:
                        event.target.value === "EUR"
                          ? "1"
                          : form.exchange_rate_to_eur,
                    })
                  }
                >
                  <option value="EUR">EUR</option>
                  <option value="USD">USD</option>
                  <option value="CNY">CNY</option>
                </select>
              </label>
              <label>
                兑 EUR 汇率
                <input
                  required
                  type="number"
                  min="0.000001"
                  step="0.000001"
                  disabled={form.currency === "EUR"}
                  value={form.exchange_rate_to_eur}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      exchange_rate_to_eur: event.target.value,
                    })
                  }
                />
              </label>
              <label>
                关联订单
                <SearchableEntitySelect
                  value={form.order || ""}
                  onChange={(value) =>
                    setForm({
                      ...form,
                      order: value ? Number(value) : null,
                    })
                  }
                  options={orders.filter((o) => o.customer === Number(form.customer)).map((o) => ({ value: o.id, label: o.number, description: `${o.status_label} · ${o.currency}` }))}
                  placeholder="不关联订单"
                  searchPlaceholder="搜索销售订单号"
                />
              </label>
              <label>
                关联已发货 DDT
                <SearchableEntitySelect
                  value={form.delivery_note || ""}
                  onChange={chooseDelivery}
                  options={ddts
                    .filter(
                      (d) =>
                        d.status === "shipped" &&
                        d.lines.some(
                          (line) => Number(line.remaining_to_invoice) > 0,
                        ) &&
                        orders.find((o) => o.id === d.order)?.customer ===
                          Number(form.customer),
                    )
                    .map((d) => ({
                      value: d.id,
                      label: d.number,
                      description: `${d.order_number} · ${d.carrier || "未设置承运商"}`,
                      keywords: d.tracking_number,
                    }))}
                  placeholder="不关联 DDT"
                  searchPlaceholder="搜索 DDT、订单号或物流单号"
                />
              </label>
              <label className="wide-field">
                备注
                <input
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                />
              </label>
            </div>
            <div className="document-lines">
              {form.lines.map((l: InvoiceLine, i: number) => (
                <div className="document-line" key={i}>
                  <SearchableProductSelect
                    token={token}
                    products={products.filter((p) => p.active)}
                    value={l.product || ""}
                    onChange={(productId) => {
                      const p = products.find((x) => x.id === productId);
                      updateLine(i, {
                        product: p?.id || null,
                        description: p?.name_zh || "",
                        unit_price: p ? externalSalesPrice(p) : "0",
                        vat_rate: p?.vat_rate || "22",
                      });
                    }}
                    placeholder="手工项目或选择商品"
                  />
                  <input
                    required
                    placeholder="描述"
                    value={l.description}
                    onChange={(e) =>
                      updateLine(i, { description: e.target.value })
                    }
                  />
                  <input
                    type="number"
                    min="0.001"
                    step="0.001"
                    value={l.quantity}
                    onChange={(e) =>
                      updateLine(i, { quantity: e.target.value })
                    }
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.0001"
                    value={l.unit_price}
                    onChange={(e) =>
                      updateLine(i, { unit_price: e.target.value })
                    }
                  />
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={l.discount_percent}
                    onChange={(e) =>
                      updateLine(i, { discount_percent: e.target.value })
                    }
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={l.vat_rate}
                    onChange={(e) =>
                      updateLine(i, { vat_rate: e.target.value })
                    }
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setForm({
                        ...form,
                        lines: form.lines.filter(
                          (_: InvoiceLine, n: number) => n !== i,
                        ),
                      })
                    }
                  >
                    移除
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() =>
                  setForm({ ...form, lines: [...form.lines, blankLine()] })
                }
              >
                + 添加明细
              </button>
            </div>
            <div className="form-actions">
              <button type="button" onClick={() => setForm(null)}>
                取消
              </button>
              <button className="primary" disabled={Boolean(busy)}>
                保存草稿
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
