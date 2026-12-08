import { FormEvent, useEffect, useMemo, useState } from "react";
import { Banknote, FilePlus2, RefreshCcw, RotateCcw } from "lucide-react";
import { all, api } from "../api";
import Modal from "../components/Modal";
import Notice from "../components/Notice";
import SearchableCustomerSelect from '../components/SearchableCustomerSelect'
import SearchableEntitySelect from '../components/SearchableEntitySelect'
import { Customer, SalesOrder } from "../types";
import { dialog } from '../dialog'

type Invoice = {
  id: number;
  number: string;
  customer: number;
  customer_name: string;
  invoice_date: string;
  due_date: string | null;
  currency: string;
  exchange_rate_to_eur: string;
  status: string;
  total: string;
  paid_amount: string;
  credited_amount: string;
  outstanding_amount: string;
};
type Allocation = {
  id: number;
  invoice: number;
  invoice_number: string;
  amount: string;
};
type Receipt = {
  id: number;
  number: string;
  customer: number;
  customer_name: string;
  currency: string;
  exchange_rate_to_eur: string;
  payment_date: string;
  amount: string;
  method: string;
  method_label: string;
  reference: string;
  notes: string;
  status: "draft" | "reviewed" | "posted" | "reversed";
  contract: number | null;
  order: number | null;
  proforma: number | null;
  created_by: number | null;
  reviewed_by: number | null;
  reviewed_at: string | null;
  posted_by: number | null;
  posted_at: string | null;
  reversed_by: number | null;
  allocated_amount: string;
  refunded_amount: string;
  unallocated_amount: string;
  allocations: Allocation[];
};
type Contract = {
  id: number;
  number: string;
  customer: number;
  currency: string;
  status: string;
};
type Proforma = {
  id: number;
  number: string;
  order: number;
  order_number: string;
  status: string;
  stage_sequence: number;
  version: number;
  amount_due: string;
  outstanding_amount: string;
  currency: string;
};
type CreditNote = {
  id: number;
  number: string;
  customer: number;
  customer_name: string;
  currency: string;
  status: string;
  available_amount: string;
  total: string;
};
type Refund = {
  id: number;
  number: string;
  customer_name: string;
  receipt_number?: string;
  credit_note_number?: string;
  refund_date: string;
  amount: string;
  currency: string;
  reason: string;
  reference: string;
  status:
    "requested" | "approved" | "rejected" | "paid" | "failed" | "reversed";
  status_label: string;
};
type Attachment = {
  id: number;
  entity_type: string;
  entity_id: string;
  category: string;
  file: string;
  original_name: string;
};
type Aging = {
  as_of: string;
  buckets_by_currency: Record<string, Record<string, string>>;
  rows: {
    invoice: number;
    number: string;
    customer_name: string;
    due_date: string | null;
    days_overdue: number | null;
    bucket: string;
    outstanding: string;
    currency: string;
  }[];
};
const money = (value: number | string, currency = "EUR") =>
  new Intl.NumberFormat("it-IT", { style: "currency", currency }).format(
    Number(value || 0),
  );
const euroSnapshot = (value: number | string, rate: number | string) =>
  money(Number(value || 0) * Number(rate || 0), "EUR");
const groupMoney = <T,>(
  rows: T[],
  currencyOf: (row: T) => string,
  amountOf: (row: T) => number,
) =>
  rows.reduce<Record<string, number>>((totals, row) => {
    const currency = currencyOf(row) || "EUR";
    totals[currency] = (totals[currency] || 0) + amountOf(row);
    return totals;
  }, {});
const CurrencyAmounts = ({ values }: { values: Record<string, number> }) => {
  const rows = Object.entries(values).filter(([, value]) => value !== 0);
  if (!rows.length) return <strong>—</strong>;
  return (
    <strong className="currency-stack">
      {rows.map(([currency, value]) => (
        <span key={currency}>{money(value, currency)}</span>
      ))}
    </strong>
  );
};

export default function ReceivablesPage({
  token,
  onOpenInvoices,
  onNavigate,
}: {
  token: string;
  onOpenInvoices: () => void;
  onNavigate: (page: string) => void;
}) {
  const [receipts, setReceipts] = useState<Receipt[]>([]),
    [invoices, setInvoices] = useState<Invoice[]>([]),
    [customers, setCustomers] = useState<Customer[]>([]),
    [contracts, setContracts] = useState<Contract[]>([]),
    [orders, setOrders] = useState<SalesOrder[]>([]),
    [proformas, setProformas] = useState<Proforma[]>([]),
    [credits, setCredits] = useState<CreditNote[]>([]),
    [refunds, setRefunds] = useState<Refund[]>([]),
    [attachments, setAttachments] = useState<Attachment[]>([]),
    [aging, setAging] = useState<Aging>({
      as_of: "",
      buckets_by_currency: {},
      rows: [],
    });
  const [search, setSearch] = useState(""),
    [form, setForm] = useState<any>(null),
    [allocateReceipt, setAllocateReceipt] = useState<Receipt | null>(null),
    [detailReceipt, setDetailReceipt] = useState<Receipt | null>(null),
    [refundForm, setRefundForm] = useState<any>(null),
    [allocations, setAllocations] = useState<Record<number, string>>({}),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [notice, setNotice] = useState(""),
    [error, setError] = useState("");
  const load = async () => {
    setLoading(true);
    setError("");
    const supporting = Promise.all([
      all<Contract>("/sales-contracts/", token),
      all<SalesOrder>("/sales-orders/", token),
      all<Proforma>("/proformas/", token),
      all<CreditNote>("/credit-notes/", token),
      all<Refund>("/payment-refunds/", token),
      all<Attachment>(
        "/document-attachments/?entity_type=PaymentReceipt",
        token,
      ),
      api<Aging>("/payment-receipts/aging/", token),
    ]).then(([ct, o, p, cn, rf, docs, ag]) => {
      setContracts(ct);
      setOrders(o);
      setProformas(p);
      setCredits(cn);
      setRefunds(rf);
      setAttachments(docs);
      setAging(ag);
    }).catch((reason) => {
      setError(`辅助应收资料加载失败：${(reason as Error).message}`);
    });
    try {
      const [r, i, c] = await Promise.all([
      all<Receipt>("/payment-receipts/", token),
      all<Invoice>("/sales-invoices/", token),
      all<Customer>("/customers/", token),
      ]);
      setReceipts(r);
      setInvoices(i);
      setCustomers(c);
    } finally {
      setLoading(false);
    }
    void supporting;
  };
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [token]);
  const openInvoices = invoices.filter(
      (i) =>
        ["issued", "partially_paid"].includes(i.status) &&
        Number(i.outstanding_amount) > 0,
    ),
    overdue = openInvoices.filter(
      (i) => i.due_date && new Date(i.due_date) < new Date(),
    );
  const month = new Date().toISOString().slice(0, 7);
  const receivableByCurrency = groupMoney(
    openInvoices,
    (row) => row.currency,
    (row) => Number(row.outstanding_amount),
  );
  const overdueByCurrency = groupMoney(
    overdue,
    (row) => row.currency,
    (row) => Number(row.outstanding_amount),
  );
  const monthReceiptsByCurrency = groupMoney(
    receipts.filter((row) => row.payment_date.startsWith(month)),
    (row) => row.currency,
    (row) => Number(row.amount),
  );
  const unallocatedByCurrency = groupMoney(
    receipts,
    (row) => row.currency,
    (row) => Number(row.unallocated_amount),
  );
  const creditByCurrency = groupMoney(
    credits,
    (row) => row.currency,
    (row) => Number(row.available_amount),
  );
  const visible = useMemo(
    () =>
      receipts.filter((r) =>
        `${r.number} ${r.customer_name} ${r.reference}`
          .toLowerCase()
          .includes(search.toLowerCase()),
      ),
    [receipts, search],
  );
  const selectedReceipt = allocateReceipt || form;
  const customerInvoices = selectedReceipt
    ? openInvoices.filter(
        (i) =>
          i.customer === Number(selectedReceipt.customer) &&
          i.currency === (selectedReceipt.currency || "EUR"),
      )
    : [];
  function openCreate() {
    setForm({
      number: `RCPT-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-`,
      customer: 0,
      currency: "EUR",
      contract: null,
      order: null,
      proforma: null,
      payment_date: new Date().toISOString().slice(0, 10),
      amount: "0",
      method: "bank",
      reference: "",
      notes: "",
    });
    setAllocations({});
  }
  async function saveReceipt(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/payment-receipts/", token, {
        method: "POST",
        body: JSON.stringify({
          ...form,
          customer: Number(form.customer),
          contract: form.contract ? Number(form.contract) : null,
          order: form.order ? Number(form.order) : null,
          proforma: form.proforma ? Number(form.proforma) : null,
          allocations: [],
        }),
      });
      setNotice("回款草稿已登记；须由财务复核并由出纳入账后才能核销。 ");
      setForm(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function receiptAction(receipt: Receipt, action: "review" | "post") {
    setBusy(true);
    setError("");
    try {
      await api(`/payment-receipts/${receipt.id}/${action}/`, token, {
        method: "POST",
        body: "{}",
      });
      setNotice(
        action === "review"
          ? `回款 ${receipt.number} 已复核，等待出纳入账。`
          : `回款 ${receipt.number} 已入账，现在可以执行发票核销。`,
      );
      await load();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function saveAllocation(e: FormEvent) {
    e.preventDefault();
    if (!allocateReceipt) return;
    setBusy(true);
    setError("");
    try {
      const lines = customerInvoices
        .filter((i) => Number(allocations[i.id]) > 0)
        .map((i) => ({ invoice: i.id, amount: allocations[i.id] }));
      await api(`/payment-receipts/${allocateReceipt.id}/allocate/`, token, {
        method: "POST",
        body: JSON.stringify({ allocations: lines }),
      });
      setNotice("未分配回款已完成后续核销。");
      setAllocateReceipt(null);
      setAllocations({});
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function unallocate(receipt: Receipt, allocation: Allocation) {
    if (
      !await dialog.confirm(
        `确认反核销 ${allocation.invoice_number} 的 ${money(allocation.amount, receipt.currency)}？`,
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await api(`/payment-receipts/${receipt.id}/unallocate/`, token, {
        method: "POST",
        body: JSON.stringify({ allocation: allocation.id }),
      });
      setNotice(
        `已反核销 ${allocation.invoice_number}，金额恢复为未分配回款。`,
      );
      await load();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function reverseReceipt(receipt: Receipt) {
    if (
      !await dialog.confirm(
        `确认冲销正式回款 ${receipt.number}？冲销后原核销将解除且不能删除记录。`,
      )
    )
      return;
    setBusy(true);
    setError("");
    try {
      await api(`/payment-receipts/${receipt.id}/reverse/`, token, {
        method: "POST",
        body: JSON.stringify({ reason: "前端人工冲销" }),
      });
      setNotice(`回款 ${receipt.number} 已冲销并生成反向现金账。`);
      await load();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function downloadReceipt(receipt: Receipt) {
    try {
      const result = await fetch(
        `/api/v1/payment-receipts/${receipt.id}/download-pdf/`,
        { headers: { Authorization: `Token ${token}` } },
      );
      if (!result.ok) {
        const detail = await result.json().catch(() => ({}));
        throw new Error(detail.detail || "收款凭证下载失败");
      }
      const url = URL.createObjectURL(await result.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `PAYMENT-RECEIPT-${receipt.number}.pdf`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (reason) {
      setError((reason as Error).message);
    }
  }
  function uploadReceiptAttachment(receipt: Receipt) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.csv";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      const formData = new FormData();
      formData.append("entity_type", "PaymentReceipt");
      formData.append("entity_id", String(receipt.id));
      formData.append("category", "payment_proof");
      formData.append("original_name", file.name);
      formData.append("file", file);
      try {
        await api("/document-attachments/", token, {
          method: "POST",
          body: formData,
        });
        setNotice(`已上传 ${receipt.number} 的银行回单/收款附件。`);
        await load();
      } catch (reason) {
        setError((reason as Error).message);
      }
    };
    input.click();
  }
  function beginRefund(
    type: "receipt" | "credit",
    source: Receipt | CreditNote,
  ) {
    setRefundForm({
      number: `RFND-${Date.now()}`,
      receipt: type === "receipt" ? source.id : null,
      credit_note: type === "credit" ? source.id : null,
      refund_date: new Date().toISOString().slice(0, 10),
      amount:
        type === "receipt"
          ? (source as Receipt).unallocated_amount
          : (source as CreditNote).available_amount,
      method: "bank",
      reference: "",
      reason: "",
      notes: "",
      currency: source.currency,
      max:
        type === "receipt"
          ? (source as Receipt).unallocated_amount
          : (source as CreditNote).available_amount,
      label: source.number,
    });
  }
  async function saveRefund(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/payment-refunds/", token, {
        method: "POST",
        body: JSON.stringify(refundForm),
      });
      setNotice("退款申请已提交，审批和实际付款完成后才会冲减可退款余额。");
      setRefundForm(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function transitionRefund(
    item: Refund,
    action: "approve" | "reject" | "pay" | "fail" | "reverse",
  ) {
    const needsReason = ["reject", "fail", "reverse"].includes(action);
    const input = await dialog.prompt(
      action === "pay"
        ? "请输入实际退款凭证号"
        : needsReason
          ? "请输入原因"
          : "审批备注（可选）",
      action === "pay" ? item.reference || "" : "",
    );
    if (input === null || ((needsReason || action === "pay") && !input.trim()))
      return;
    const payload =
      action === "pay"
        ? { reference: input.trim() }
        : action === "approve" || action === "reject"
          ? { review_note: input.trim() }
          : { reason: input.trim() };
    setBusy(true);
    setError("");
    try {
      await api(`/payment-refunds/${item.id}/${action}/`, token, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setNotice(`退款 ${item.number} 已执行：${action}`);
      await load();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const allocated = Object.values(allocations).reduce(
      (n, v) => n + Number(v || 0),
      0,
    ),
    allocationLimit = allocateReceipt
      ? Number(allocateReceipt.unallocated_amount)
      : Number(form?.amount || 0);
  return (
    <section className="panel commercial-workbench">
      <div className="commercial-top">
        <div>
          <span className="eyebrow">应收控制</span>
          <h2>回款与应收管理</h2>
          <p>覆盖预收款、分批核销、多发票分配、贷项抵扣、退款和逾期账龄。</p>
        </div>
        <div className="actions">
          <button onClick={onOpenInvoices}>查看发票</button>
          <button className="primary" onClick={openCreate}>
            <FilePlus2 size={16} />
            登记回款
          </button>
        </div>
      </div>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <Notice text={loading ? "正在加载回款、发票、贷项与账龄数据…" : ""} />
      <div className="commercial-metrics">
        <div>
          <span>应收余额</span>
          {loading ? <strong>加载中…</strong> : <CurrencyAmounts values={receivableByCurrency} />}
          <small>{loading ? "正在核对应收数据" : `${openInvoices.length} 张未结发票`}</small>
        </div>
        <div className={overdue.length ? "warning" : ""}>
          <span>逾期应收</span>
          {loading ? <strong>加载中…</strong> : <CurrencyAmounts values={overdueByCurrency} />}
          <small>{loading ? "正在核对到期日" : `${overdue.length} 张逾期`}</small>
        </div>
        <div>
          <span>本月回款</span>
          {loading ? <strong>加载中…</strong> : <CurrencyAmounts values={monthReceiptsByCurrency} />}
          <small>{month}</small>
        </div>
        <div
          className={
            Object.values(unallocatedByCurrency).some(Boolean) ? "warning" : ""
          }
        >
          <span>未分配回款</span>
          {loading ? <strong>加载中…</strong> : <CurrencyAmounts values={unallocatedByCurrency} />}
          <small>可继续核销或退款</small>
        </div>
        <div
          className={
            Object.values(creditByCurrency).some(Boolean) ? "warning" : ""
          }
        >
          <span>贷项余额</span>
          {loading ? <strong>加载中…</strong> : <CurrencyAmounts values={creditByCurrency} />}
          <small>可退款</small>
        </div>
      </div>
      <div className="section-title">
        <h3>应收账龄</h3>
        <small>截至 {aging.as_of || "—"}</small>
      </div>
      <div className="aging-strip">
        {Object.entries(aging.buckets_by_currency).flatMap(
          ([currency, buckets]) =>
            [
              ["missing_due_date", "到期日缺失"],
              ["current", "未到期"],
              ["1_30", "逾期1–30天"],
              ["31_60", "31–60天"],
              ["61_90", "61–90天"],
              ["over_90", "90天以上"],
            ].map(([key, label]) => (
              <div
                key={`${currency}-${key}`}
                className={
                  key === "missing_due_date" && Number(buckets[key])
                    ? "warning"
                    : ""
                }
              >
                <span>
                  {currency} · {label}
                </span>
                <b>{money(buckets[key] || 0, currency)}</b>
              </div>
            )),
        )}
      </div>
      <div className="receivable-split">
        <section>
          <div className="section-title">
            <h3>未结发票</h3>
            <button onClick={onOpenInvoices}>
              <Banknote size={15} />
              发票管理
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>发票</th>
                  <th>客户</th>
                  <th>到期日</th>
                  <th>总额</th>
                  <th>回款</th>
                  <th>贷项</th>
                  <th>未收</th>
                  <th>汇率 / EUR本位币</th>
                </tr>
              </thead>
              <tbody>
                {openInvoices.map((i) => (
                  <tr
                    key={i.id}
                    className={overdue.includes(i) ? "row-warning" : ""}
                  >
                    <td>
                      <b>{i.number}</b>
                    </td>
                    <td>{i.customer_name}</td>
                    <td>{i.due_date || "未设置"}</td>
                    <td>{money(i.total, i.currency)}</td>
                    <td>{money(i.paid_amount, i.currency)}</td>
                    <td>{money(i.credited_amount, i.currency)}</td>
                    <td>
                      <b>{money(i.outstanding_amount, i.currency)}</b>
                    </td>
                    <td>
                      <small>1 {i.currency} = {i.exchange_rate_to_eur} EUR</small>
                      <br />
                      <b>{euroSnapshot(i.outstanding_amount, i.exchange_rate_to_eur)}</b>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {loading && <div className="empty">正在加载未结发票…</div>}
            {!loading && !openInvoices.length && (
              <div className="empty">当前没有未结发票</div>
            )}
          </div>
        </section>
        <section>
          <div className="section-title">
            <h3>回款记录</h3>
            <div className="commercial-toolbar compact">
              <input
                placeholder="搜索回款号、客户或参考号"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <button type="button" aria-label="刷新回款数据" title="刷新回款数据" onClick={() => void load()}>
                <RefreshCcw size={15} />
              </button>
            </div>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>回款号</th>
                  <th>客户</th>
                  <th>金额</th>
                  <th>状态</th>
                  <th>已核销</th>
                  <th>已退款</th>
                  <th>未分配</th>
                  <th>汇率 / EUR本位币</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <b>{r.number}</b>
                      <small>
                        {r.payment_date} · {r.reference || "—"}
                      </small>
                    </td>
                    <td>{r.customer_name}</td>
                    <td>{money(r.amount, r.currency)}</td>
                    <td>
                      <span
                        className={`status ${r.status === "posted" ? "success" : r.status === "reversed" ? "danger" : ""}`}
                      >
                        {r.status === "posted"
                          ? "已入账"
                          : r.status === "reversed"
                            ? "已冲销"
                            : r.status === "reviewed"
                              ? "已复核"
                              : "草稿"}
                      </span>
                      <small>
                        制单 #{r.created_by || "—"} · 复核 #
                        {r.reviewed_by || "—"}· 入账 #{r.posted_by || "—"}
                      </small>
                    </td>
                    <td>{money(r.allocated_amount, r.currency)}</td>
                    <td>{money(r.refunded_amount, r.currency)}</td>
                    <td>{money(r.unallocated_amount, r.currency)}</td>
                    <td>
                      <small>1 {r.currency} = {r.exchange_rate_to_eur} EUR</small>
                      <br />
                      <b>{euroSnapshot(r.amount, r.exchange_rate_to_eur)}</b>
                    </td>
                    <td>
                      <div className="actions">
                        <button onClick={() => setDetailReceipt(r)}>详情</button>
                        {r.status === "draft" && (
                          <button
                            disabled={busy}
                            onClick={() => void receiptAction(r, "review")}
                          >
                            财务复核
                          </button>
                        )}
                        {r.status === "reviewed" && (
                          <button
                            className="primary"
                            disabled={busy}
                            onClick={() => void receiptAction(r, "post")}
                          >
                            出纳入账
                          </button>
                        )}
                        {r.status === "posted" &&
                          Number(r.unallocated_amount) > 0 && (
                            <button
                              onClick={() => {
                                setAllocateReceipt(r);
                                setAllocations({});
                              }}
                            >
                              <Banknote size={14} />
                              核销
                            </button>
                          )}
                        {r.status === "posted" &&
                          Number(r.unallocated_amount) > 0 && (
                            <button onClick={() => beginRefund("receipt", r)}>
                              <RotateCcw size={14} />
                              退款
                            </button>
                          )}
                        {r.status === "posted" &&
                          r.allocations.map((allocation) => (
                            <button
                              key={allocation.id}
                              disabled={busy}
                              onClick={() => void unallocate(r, allocation)}
                              title={`${allocation.invoice_number} · ${money(allocation.amount, r.currency)}`}
                            >
                              反核销
                            </button>
                          ))}
                        {r.status === "posted" &&
                          !r.refunded_amount.startsWith("-") &&
                          Number(r.refunded_amount) === 0 && (
                            <button
                              disabled={busy}
                              onClick={() => void reverseReceipt(r)}
                            >
                              冲销
                            </button>
                          )}
                        {["posted", "reversed"].includes(r.status) && (
                          <button onClick={() => void downloadReceipt(r)}>
                            收款凭证 PDF
                          </button>
                        )}
                        <button onClick={() => uploadReceiptAttachment(r)}>
                          上传银行回单
                        </button>
                        {attachments
                          .filter(
                            (item) => item.entity_id === String(r.id),
                          )
                          .map((item) => (
                            <a
                              key={item.id}
                              href={item.file}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {item.original_name}
                            </a>
                          ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {loading && <div className="empty">正在加载回款记录…</div>}
            {!loading && !visible.length && <div className="empty">暂无回款记录</div>}
          </div>
        </section>
      </div>
      <div className="receivable-split">
        <section>
          <div className="section-title">
            <h3>贷项余额</h3>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>贷项单</th>
                  <th>客户</th>
                  <th>总额</th>
                  <th>可退款</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {credits
                  .filter((x) => Number(x.available_amount) > 0)
                  .map((x) => (
                    <tr key={x.id}>
                      <td>{x.number}</td>
                      <td>{x.customer_name}</td>
                      <td>{money(x.total, x.currency)}</td>
                      <td>{money(x.available_amount, x.currency)}</td>
                      <td>
                        <button onClick={() => beginRefund("credit", x)}>
                          <RotateCcw size={14} />
                          登记退款
                        </button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
        <section>
          <div className="section-title">
            <h3>退款记录</h3>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>退款单</th>
                  <th>客户</th>
                  <th>来源</th>
                  <th>日期</th>
                  <th>金额</th>
                  <th>状态</th>
                  <th>原因</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {refunds.map((x) => (
                  <tr key={x.id}>
                    <td>{x.number}</td>
                    <td>{x.customer_name}</td>
                    <td>{x.receipt_number || x.credit_note_number}</td>
                    <td>{x.refund_date}</td>
                    <td>{money(x.amount, x.currency)}</td>
                    <td>
                      <span className={`status ${x.status}`}>
                        {x.status_label}
                      </span>
                    </td>
                    <td>{x.reason}</td>
                    <td className="actions">
                      {x.status === "requested" && (
                        <>
                          <button
                            disabled={busy}
                            onClick={() => transitionRefund(x, "approve")}
                          >
                            批准
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => transitionRefund(x, "reject")}
                          >
                            驳回
                          </button>
                        </>
                      )}
                      {(["approved", "failed"] as string[]).includes(
                        x.status,
                      ) && (
                        <button
                          disabled={busy}
                          onClick={() => transitionRefund(x, "pay")}
                        >
                          执行退款
                        </button>
                      )}
                      {x.status === "approved" && (
                        <button
                          disabled={busy}
                          onClick={() => transitionRefund(x, "fail")}
                        >
                          登记失败
                        </button>
                      )}
                      {x.status === "paid" && (
                        <button
                          disabled={busy}
                          onClick={() => transitionRefund(x, "reverse")}
                        >
                          冲销
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
      {detailReceipt && (
        <Modal title={`回款详情 · ${detailReceipt.number}`} onClose={() => setDetailReceipt(null)}>
          <div className="workflow-kpis">
            <article><small>客户</small><strong>{detailReceipt.customer_name}</strong></article>
            <article><small>回款金额</small><strong>{money(detailReceipt.amount, detailReceipt.currency)}</strong></article>
            <article><small>已核销</small><strong>{money(detailReceipt.allocated_amount, detailReceipt.currency)}</strong></article>
            <article><small>未分配</small><strong>{money(detailReceipt.unallocated_amount, detailReceipt.currency)}</strong></article>
            <article>
              <small>兑 EUR 汇率 / 本位币</small>
              <strong>{detailReceipt.exchange_rate_to_eur}</strong>
              <small>{euroSnapshot(detailReceipt.amount, detailReceipt.exchange_rate_to_eur)}</small>
            </article>
          </div>
          <div className="actions">
            <button onClick={() => onNavigate("customers")}>客户资料</button>
            {detailReceipt.contract && <button onClick={() => onNavigate("contracts")}>销售合同</button>}
            {detailReceipt.order && <button onClick={() => onNavigate("orders")}>销售订单</button>}
            {detailReceipt.proforma && <button onClick={() => onNavigate("proformas")}>PI 单据</button>}
            <button onClick={onOpenInvoices}>发票管理</button>
          </div>
          <div className="workflow-table">
            <table>
              <thead><tr><th>核销发票</th><th>金额</th><th>操作</th></tr></thead>
              <tbody>{detailReceipt.allocations.map((allocation) => (
                <tr key={allocation.id}><td>{allocation.invoice_number}</td><td>{money(allocation.amount, detailReceipt.currency)}</td><td><button onClick={onOpenInvoices}>查看发票</button></td></tr>
              ))}{!detailReceipt.allocations.length && <tr><td colSpan={3} className="empty-cell">尚未核销发票，当前为未分配回款/预收款。</td></tr>}</tbody>
            </table>
          </div>
          <p>参考号：<b>{detailReceipt.reference || "—"}</b> · 方式：{detailReceipt.method_label} · 日期：{detailReceipt.payment_date}</p>
          <p className="cell-note">制单 #{detailReceipt.created_by || "—"} · 复核 #{detailReceipt.reviewed_by || "—"} · 入账 #{detailReceipt.posted_by || "—"} · 冲销 #{detailReceipt.reversed_by || "—"}</p>
        </Modal>
      )}
      {form && (
        <Modal title="登记客户回款" onClose={() => setForm(null)}>
          <form onSubmit={saveReceipt}>
            <div className="form-grid">
              <label>
                回款单号
                <input
                  required
                  value={form.number}
                  onChange={(e) => setForm({ ...form, number: e.target.value })}
                />
              </label>
              <label>
                客户
                <SearchableCustomerSelect
                  customers={customers}
                  value={form.customer}
                  onChange={(customer) => {
                    setForm({
                      ...form,
                      customer,
                      contract: null,
                      order: null,
                      proforma: null,
                    });
                    setAllocations({});
                  }}
                />
              </label>
              <label>
                币种
                <select
                  value={form.currency}
                  onChange={(e) =>
                    setForm({ ...form, currency: e.target.value })
                  }
                >
                  <option>EUR</option>
                  <option>USD</option>
                  <option>CNY</option>
                </select>
              </label>
              <label>
                关联合同
                <SearchableEntitySelect
                  value={form.contract || ""}
                  onChange={(value) =>
                    setForm({
                      ...form,
                      contract: value ? Number(value) : null,
                    })
                  }
                  options={contracts
                    .filter(
                      (c) =>
                        c.customer === Number(form.customer) &&
                        c.currency === form.currency,
                    )
                    .map((c) => ({ value: c.id, label: c.number }))}
                  placeholder="不关联合同"
                  searchPlaceholder="搜索合同号"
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
                      proforma: null,
                    })
                  }
                  options={orders
                    .filter(
                      (o) =>
                        o.customer === Number(form.customer) &&
                        o.currency === form.currency,
                    )
                    .map((o) => ({ value: o.id, label: o.number, description: o.status_label }))}
                  placeholder="不关联订单"
                  searchPlaceholder="搜索销售订单号"
                />
              </label>
              <label>
                关联PI
                <SearchableEntitySelect
                  value={form.proforma || ""}
                  onChange={(value) => {
                    const p = proformas.find(
                      (item) => item.id === Number(value),
                    );
                    setForm({
                      ...form,
                      proforma: p?.id || null,
                      order: p?.order || form.order,
                      amount: p?.outstanding_amount || form.amount,
                    });
                  }}
                  options={proformas
                    .filter(
                      (p) =>
                        ["issued", "partially_paid"].includes(p.status) &&
                        Number(p.outstanding_amount) > 0 &&
                        orders.find((o) => o.id === p.order)?.customer ===
                          Number(form.customer) &&
                        p.currency === form.currency,
                    )
                    .map((p) => ({ value: p.id, label: p.number, description: `阶段 ${p.stage_sequence} V${p.version} · 待收 ${money(p.outstanding_amount, p.currency)}` }))}
                  placeholder="不关联 PI"
                  searchPlaceholder="搜索 PI 编号、阶段或金额"
                />
              </label>
              <label>
                回款日期
                <input
                  required
                  type="date"
                  value={form.payment_date}
                  onChange={(e) =>
                    setForm({ ...form, payment_date: e.target.value })
                  }
                />
              </label>
              <label>
                回款金额
                <input
                  required
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                />
              </label>
              <label>
                方式
                <select
                  value={form.method}
                  onChange={(e) => setForm({ ...form, method: e.target.value })}
                >
                  <option value="bank">银行转账</option>
                  <option value="cash">现金</option>
                  <option value="card">银行卡</option>
                  <option value="other">其他</option>
                </select>
              </label>
              <label>
                参考号
                <input
                  value={form.reference}
                  onChange={(e) =>
                    setForm({ ...form, reference: e.target.value })
                  }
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
            <div className="boundary-note">
              保存后状态为草稿；财务复核、出纳入账完成后，再在回款列表按客户与币种核销发票。
            </div>
            <div className="form-actions">
              <button type="button" onClick={() => setForm(null)}>
                取消
              </button>
              <button
                className="primary"
                disabled={busy || allocated > allocationLimit}
              >
                保存回款
              </button>
            </div>
          </form>
        </Modal>
      )}
      {allocateReceipt && (
        <Modal
          title={`继续核销 · ${allocateReceipt.number}`}
          onClose={() => setAllocateReceipt(null)}
        >
          <form onSubmit={saveAllocation}>
            <p>
              未分配余额：
              <b>
                {money(
                  allocateReceipt.unallocated_amount,
                  allocateReceipt.currency,
                )}
              </b>
            </p>
            <AllocationTable
              invoices={customerInvoices}
              allocations={allocations}
              setAllocations={setAllocations}
            />
            <div className="form-actions">
              <button type="button" onClick={() => setAllocateReceipt(null)}>
                取消
              </button>
              <button
                className="primary"
                disabled={busy || allocated <= 0 || allocated > allocationLimit}
              >
                确认核销
              </button>
            </div>
          </form>
        </Modal>
      )}
      {refundForm && (
        <Modal
          title={`登记退款 · ${refundForm.label}`}
          onClose={() => setRefundForm(null)}
        >
          <form onSubmit={saveRefund}>
            <div className="form-grid">
              <label>
                退款单号
                <input
                  required
                  value={refundForm.number}
                  onChange={(e) =>
                    setRefundForm({ ...refundForm, number: e.target.value })
                  }
                />
              </label>
              <label>
                退款日期
                <input
                  required
                  type="date"
                  value={refundForm.refund_date}
                  onChange={(e) =>
                    setRefundForm({
                      ...refundForm,
                      refund_date: e.target.value,
                    })
                  }
                />
              </label>
              <label>
                退款金额
                <input
                  required
                  type="number"
                  min="0.01"
                  max={refundForm.max}
                  step="0.01"
                  value={refundForm.amount}
                  onChange={(e) =>
                    setRefundForm({ ...refundForm, amount: e.target.value })
                  }
                />
              </label>
              <label>
                方式
                <select
                  value={refundForm.method}
                  onChange={(e) =>
                    setRefundForm({ ...refundForm, method: e.target.value })
                  }
                >
                  <option value="bank">银行转账</option>
                  <option value="cash">现金</option>
                  <option value="card">银行卡</option>
                  <option value="other">其他</option>
                </select>
              </label>
              <label>
                银行参考号
                <input
                  value={refundForm.reference}
                  onChange={(e) =>
                    setRefundForm({ ...refundForm, reference: e.target.value })
                  }
                />
              </label>
              <label className="wide-field">
                退款原因
                <textarea
                  required
                  value={refundForm.reason}
                  onChange={(e) =>
                    setRefundForm({ ...refundForm, reason: e.target.value })
                  }
                />
              </label>
            </div>
            <div className="form-actions">
              <button type="button" onClick={() => setRefundForm(null)}>
                取消
              </button>
              <button
                className="primary"
                disabled={
                  busy || Number(refundForm.amount) > Number(refundForm.max)
                }
              >
                保存退款
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}

function AllocationTable({
  invoices,
  allocations,
  setAllocations,
}: {
  invoices: Invoice[];
  allocations: Record<number, string>;
  setAllocations: (value: Record<number, string>) => void;
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>发票</th>
            <th>到期日</th>
            <th>未收</th>
            <th>本次核销</th>
          </tr>
        </thead>
        <tbody>
          {invoices.map((i) => (
            <tr key={i.id}>
              <td>{i.number}</td>
              <td>{i.due_date || "—"}</td>
              <td>{money(i.outstanding_amount, i.currency)}</td>
              <td>
                <input
                  className="table-input"
                  type="number"
                  min="0"
                  max={i.outstanding_amount}
                  step="0.01"
                  value={allocations[i.id] || ""}
                  onChange={(e) =>
                    setAllocations({ ...allocations, [i.id]: e.target.value })
                  }
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!invoices.length && (
        <div className="empty">没有可核销发票，可先作为预收款保存。</div>
      )}
    </div>
  );
}
