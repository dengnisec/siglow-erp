import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Download,
  FilePlus2,
  Link2,
  RefreshCcw,
  Send,
  XCircle,
} from "lucide-react";
import { all, api, Page } from "../api";
import Modal from "../components/Modal";
import Notice from "../components/Notice";
import EmailActionButton from "../components/EmailActionButton";
import SearchableEntitySelect from "../components/SearchableEntitySelect";
import { Customer, SalesOrder } from "../types";
import { labelOf } from "../labels";
import { dialog } from "../dialog";

type Quote = { id: number; number: string; customer: number; status: string };
type LinkedOrder = {
  id: number;
  number: string;
  status: string;
  gross_total: string;
};
type Fulfillment = {
  orders: number;
  ordered_quantity: string;
  shipped_quantity: string;
  contract_value: string;
  invoiced_amount: string;
  paid_amount: string;
  outstanding_amount: string;
};
type Contract = {
  id: number;
  number: string;
  customer: number;
  customer_name: string;
  quotation: number | null;
  quotation_number: string | null;
  order: number | null;
  order_number: string | null;
  start_date: string;
  end_date: string | null;
  currency: string;
  contract_value: string;
  payment_terms: string;
  delivery_terms: string;
  status: string;
  status_label: string;
  notes: string;
  linked_orders: LinkedOrder[];
  fulfillment: Fulfillment;
  blockers: string[];
  next_action: string;
  termination_reason: string;
};
const money = (value: number, currency = "EUR") =>
  new Intl.NumberFormat("it-IT", { style: "currency", currency }).format(
    value || 0,
  );
const qty = (value: string) =>
  new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 }).format(
    Number(value || 0),
  );

export default function ContractPage({ token }: { token: string }) {
  const [contracts, setContracts] = useState<Contract[]>([]),
    [customers, setCustomers] = useState<Customer[]>([]),
    [quotes, setQuotes] = useState<Quote[]>([]),
    [orders, setOrders] = useState<SalesOrder[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null),
    [filter, setFilter] = useState("open"),
    [search, setSearch] = useState(""),
    [form, setForm] = useState<Partial<Contract> | null>(null),
    [editing, setEditing] = useState<number | null>(null),
    [linkOpen, setLinkOpen] = useState(false),
    [linkOrder, setLinkOrder] = useState(0);
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const empty = (): Partial<Contract> => ({
    number: `CT-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-`,
    customer: 0,
    start_date: new Date().toISOString().slice(0, 10),
    end_date: "",
    currency: "EUR",
    contract_value: "0",
    payment_terms: "",
    delivery_terms: "",
    notes: "",
    quotation: null,
    order: null,
  });
  const load = () => {
    setLoading(true);
    return api<Page<Contract>>("/sales-contracts/?page_size=200", token)
      .then((c) => {
        setContracts(c.results);
        setSelectedId((id) =>
          id && c.results.some((x) => x.id === id)
            ? id
            : (c.results[0]?.id ?? null),
        );
      })
      .finally(() => setLoading(false));
  };
  const loadReferences = () =>
    Promise.all([
      all<Customer>("/customers/", token),
      all<Quote>("/quotations/", token),
      all<SalesOrder>("/sales-orders/", token),
    ]).then(([cu, q, o]) => {
      setCustomers(cu);
      setQuotes(q);
      setOrders(o);
    });
  useEffect(() => {
    load().catch((e) => setError(e.message));
    loadReferences().catch((e) => setError(e.message));
  }, [token]);
  const selected = contracts.find((c) => c.id === selectedId) || null;
  const visible = useMemo(
    () =>
      contracts.filter(
        (c) =>
          (filter === "all" ||
            (filter === "open"
              ? ["draft", "pending_signature", "active"].includes(c.status)
              : c.status === filter)) &&
          `${c.number} ${c.customer_name}`
            .toLowerCase()
            .includes(search.toLowerCase()),
      ),
    [contracts, filter, search],
  );
  const active = contracts.filter((c) => c.status === "active"),
    expiring = active.filter(
      (c) =>
        c.end_date &&
        new Date(c.end_date).getTime() - Date.now() < 30 * 86400000,
    ).length;
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    setError("");
    try {
      const payload = {
        ...form,
        customer: Number(form.customer),
        quotation: form.quotation ? Number(form.quotation) : null,
        order: form.order ? Number(form.order) : null,
        end_date: form.end_date || null,
      };
      if (editing)
        await api(`/sales-contracts/${editing}/`, token, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
      else
        await api("/sales-contracts/", token, {
          method: "POST",
          body: JSON.stringify(payload),
        });
      setNotice(editing ? "合同草稿已更新" : "合同草稿已创建");
      setForm(null);
      setEditing(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function download(c: Contract) {
    const response = await fetch(
      `/api/v1/sales-contracts/${c.id}/download-pdf/`,
      { headers: { Authorization: `Token ${token}` } },
    );
    if (!response.ok) {
      setError("合同 PDF 下载失败");
      return;
    }
    const blob = await response.blob(),
      url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = `${c.number}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  async function action(
    name: "submit-signature" | "activate" | "complete" | "terminate",
  ) {
    if (!selected) return;
    let body = "{}";
    if (name === "terminate") {
      const reason = await dialog.prompt("请输入合同终止原因");
      if (!reason) return;
      body = JSON.stringify({ reason });
    }
    setBusy(true);
    setError("");
    try {
      await api(`/sales-contracts/${selected.id}/${name}/`, token, {
        method: "POST",
        body,
      });
      setNotice(
        (
          {
            "submit-signature": "合同已提交签署",
            activate: "合同已签署并生效",
            complete: "合同履约已经完成",
            terminate: "合同已终止",
          } as Record<string, string>
        )[name],
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function link() {
    if (!selected || !linkOrder) return;
    setBusy(true);
    try {
      await api(`/sales-contracts/${selected.id}/link-order/`, token, {
        method: "POST",
        body: JSON.stringify({ order: linkOrder }),
      });
      setLinkOpen(false);
      setLinkOrder(0);
      setNotice("销售订单已关联");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function edit(c: Contract) {
    setEditing(c.id);
    setForm({ ...c });
  }
  const availableOrders = selected
    ? orders.filter(
        (o) =>
          o.customer === selected.customer &&
          o.currency === selected.currency &&
          !selected.linked_orders.some((x) => x.id === o.id),
      )
    : [];
  return (
    <section className="panel commercial-workbench contract-workbench">
      <div className="commercial-top">
        <div>
          <span className="eyebrow">合同履约控制</span>
          <h2>销售合同履约中心</h2>
          <p>
            合同负责商业约定，销售订单负责实际履约；交付、开票和回款分别核算。
          </p>
        </div>
        <button
          className="primary"
          onClick={() => {
            setEditing(null);
            setForm(empty());
          }}
        >
          <FilePlus2 size={16} />
          新建合同
        </button>
      </div>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <div className="commercial-metrics">
        <div>
          <span>履行中</span>
          <strong>{active.length}</strong>
          <small>当前有效合同</small>
        </div>
        <div className={expiring ? "warning" : ""}>
          <span>30天内到期</span>
          <strong>{expiring}</strong>
          <small>需要续签或关闭</small>
        </div>
        <div>
          <span>履行中金额</span>
          <strong>
            {money(active.reduce((n, c) => n + Number(c.contract_value), 0))}
          </strong>
          <small>仅汇总 EUR</small>
        </div>
        <div>
          <span>存在阻塞</span>
          <strong>{active.filter((c) => c.blockers.length).length}</strong>
          <small>仍需完成业务动作</small>
        </div>
      </div>
      <div className="commercial-toolbar">
        <input
          placeholder="搜索合同号或客户"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {[
          "open",
          "draft",
          "pending_signature",
          "active",
          "completed",
          "terminated",
          "expired",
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
                  pending_signature: "待签署",
                  active: "履行中",
                  completed: "已完成",
                  terminated: "已终止",
                  expired: "已到期",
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
      <div className="contract-split">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>合同 / 客户</th>
                <th>期间</th>
                <th>金额</th>
                <th>订单</th>
                <th>交付</th>
                <th>开票 / 回款</th>
                <th>下一步</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((c) => (
                <tr
                  key={c.id}
                  className={selectedId === c.id ? "selected" : ""}
                  onClick={() => setSelectedId(c.id)}
                >
                  <td>
                    <b>{c.number}</b>
                    <small>{c.customer_name}</small>
                    <span className={`pill doc-${c.status}`}>
                      {c.status_label}
                    </span>
                  </td>
                  <td>
                    {c.start_date}
                    <small>至 {c.end_date || "长期"}</small>
                  </td>
                  <td>{money(Number(c.contract_value), c.currency)}</td>
                  <td>{c.fulfillment.orders}</td>
                  <td>
                    {qty(c.fulfillment.shipped_quantity)} /{" "}
                    {qty(c.fulfillment.ordered_quantity)}
                  </td>
                  <td>
                    {money(Number(c.fulfillment.invoiced_amount), c.currency)}
                    <small>
                      已收{" "}
                      {money(Number(c.fulfillment.paid_amount), c.currency)}
                    </small>
                  </td>
                  <td>
                    <b>{c.next_action}</b>
                    {c.blockers.length > 0 && (
                      <small className="warning-text">
                        {c.blockers.length} 项阻塞
                      </small>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {loading && <div className="empty">正在读取合同…</div>}
          {!loading && visible.length === 0 && (
            <div className="empty">当前筛选没有合同</div>
          )}
        </div>
        {selected && (
          <aside className="contract-detail">
            <div className="detail-head">
              <div>
                <span className={`pill doc-${selected.status}`}>
                  {selected.status_label}
                </span>
                <h3>{selected.number}</h3>
                <p>{selected.customer_name}</p>
              </div>
              <button onClick={() => download(selected)}>
                <Download size={14} />
                PDF
              </button>
            </div>
            <div className="contract-progress">
              <div>
                <span>交付</span>
                <b>
                  {qty(selected.fulfillment.shipped_quantity)} /{" "}
                  {qty(selected.fulfillment.ordered_quantity)}
                </b>
              </div>
              <div>
                <span>开票</span>
                <b>
                  {money(
                    Number(selected.fulfillment.invoiced_amount),
                    selected.currency,
                  )}
                </b>
              </div>
              <div>
                <span>回款</span>
                <b>
                  {money(
                    Number(selected.fulfillment.paid_amount),
                    selected.currency,
                  )}
                </b>
              </div>
              <div>
                <span>未收</span>
                <b>
                  {money(
                    Number(selected.fulfillment.outstanding_amount),
                    selected.currency,
                  )}
                </b>
              </div>
            </div>
            <section>
              <h4>关联订单</h4>
              {selected.linked_orders.map((o) => (
                <div className="linked-row" key={o.id}>
                  <b>{o.number}</b>
                  <span>{labelOf(o.status)}</span>
                  <span>{money(Number(o.gross_total), selected.currency)}</span>
                </div>
              ))}
              {!selected.linked_orders.length && (
                <p className="muted">尚未关联订单</p>
              )}
            </section>
            <section>
              <h4>当前阻塞</h4>
              {selected.blockers.map((x) => (
                <div className="blocker" key={x}>
                  {x}
                </div>
              ))}
              {!selected.blockers.length && (
                <div className="ready-state">
                  <CheckCircle2 size={16} />
                  当前阶段条件已满足
                </div>
              )}
            </section>
            <div className="detail-actions contract-actions-top">
              {selected.status === "draft" && (
                <>
                  <button onClick={() => edit(selected)}>编辑草稿</button>
                  <button
                    className="primary"
                    onClick={() => action("submit-signature")}
                  >
                    <Send size={15} />
                    提交签署
                  </button>
                </>
              )}
              {selected.status === "pending_signature" && (
                <button className="primary" onClick={() => action("activate")}>
                  <CheckCircle2 size={15} />
                  确认签署并生效
                </button>
              )}
              {["draft", "pending_signature", "active"].includes(
                selected.status,
              ) && (
                <button onClick={() => setLinkOpen(true)}>
                  <Link2 size={15} />
                  关联订单
                </button>
              )}
              {selected.status === "active" && (
                <>
                  <button
                    className="primary"
                    disabled={selected.blockers.length > 0}
                    onClick={() => action("complete")}
                  >
                    完成合同
                  </button>
                  <button onClick={() => action("terminate")}>
                    <XCircle size={15} />
                    终止
                  </button>
                </>
              )}
              <EmailActionButton
                token={token}
                label="发送合同"
                context={{
                  entityType: "sales_contract",
                  entityId: selected.id,
                  documentNumber: selected.number,
                  recipient:
                    customers.find((x) => x.id === selected.customer)?.email ||
                    "",
                  customerName: selected.customer_name,
                  subject: `销售合同 ${selected.number}`,
                  attachments: [
                    { label: `${selected.number}.pdf`, kind: "contract_pdf" },
                  ],
                }}
              />
            </div>
          </aside>
        )}
      </div>
      {form && (
        <Modal
          title={editing ? `编辑合同草稿 · ${form.number}` : "新建销售合同"}
          onClose={() => setForm(null)}
        >
          <form className="form-grid" onSubmit={save}>
            <label>
              合同号
              <input
                required
                value={form.number || ""}
                onChange={(e) => setForm({ ...form, number: e.target.value })}
              />
            </label>
            <label>
              客户
              <SearchableEntitySelect
                required
                clearable={false}
                value={form.customer || ""}
                onChange={(value) =>
                  setForm({
                    ...form,
                    customer: Number(value),
                    quotation: null,
                    order: null,
                  })
                }
                options={customers.map((c) => ({
                  value: c.id,
                  label: `${c.code} · ${c.name}`,
                  description: c.vat_number || c.email || "未填写 VAT/邮箱",
                }))}
                placeholder="选择客户"
                searchPlaceholder="搜索客户编码、名称、VAT 或邮箱"
              />
            </label>
            <label>
              开始日期
              <input
                required
                type="date"
                value={form.start_date || ""}
                onChange={(e) =>
                  setForm({ ...form, start_date: e.target.value })
                }
              />
            </label>
            <label>
              结束日期
              <input
                type="date"
                value={form.end_date || ""}
                onChange={(e) => setForm({ ...form, end_date: e.target.value })}
              />
            </label>
            <label>
              合同金额
              <input
                required
                type="number"
                min="0"
                step="0.01"
                value={form.contract_value || "0"}
                onChange={(e) =>
                  setForm({ ...form, contract_value: e.target.value })
                }
              />
            </label>
            <label>
              关联报价单
              <SearchableEntitySelect
                value={form.quotation || ""}
                onChange={(value) =>
                  setForm({ ...form, quotation: value ? Number(value) : null })
                }
                options={quotes
                  .filter((q) => q.customer === Number(form.customer))
                  .map((q) => ({
                    value: q.id,
                    label: q.number,
                    description: labelOf(q.status),
                  }))}
                placeholder="不关联报价单"
                searchPlaceholder="搜索报价单号"
              />
            </label>
            <label>
              初始销售订单
              <SearchableEntitySelect
                value={form.order || ""}
                onChange={(value) =>
                  setForm({ ...form, order: value ? Number(value) : null })
                }
                options={orders
                  .filter((o) => o.customer === Number(form.customer))
                  .map((o) => ({
                    value: o.id,
                    label: o.number,
                    description: `${o.status_label} · ${money(Number(o.gross_total), o.currency)}`,
                  }))}
                placeholder="稍后关联订单"
                searchPlaceholder="搜索销售订单号"
              />
            </label>
            <label>
              付款条件
              <input
                required
                value={form.payment_terms || ""}
                onChange={(e) =>
                  setForm({ ...form, payment_terms: e.target.value })
                }
              />
            </label>
            <label>
              交付条款
              <input
                required
                value={form.delivery_terms || ""}
                onChange={(e) =>
                  setForm({ ...form, delivery_terms: e.target.value })
                }
              />
            </label>
            <label className="wide-field">
              备注
              <input
                value={form.notes || ""}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
              />
            </label>
            <div className="form-actions">
              <button type="button" onClick={() => setForm(null)}>
                取消
              </button>
              <button className="primary" disabled={busy}>
                保存合同草稿
              </button>
            </div>
          </form>
        </Modal>
      )}
      {linkOpen && selected && (
        <Modal
          title={`关联销售订单 · ${selected.number}`}
          onClose={() => setLinkOpen(false)}
        >
          <div className="form-grid">
            <label className="wide-field">
              销售订单
              <SearchableEntitySelect
                required
                clearable={false}
                value={linkOrder || ""}
                onChange={(value) => setLinkOrder(Number(value))}
                options={availableOrders.map((o) => ({
                  value: o.id,
                  label: o.number,
                  description: `${o.status_label} · ${money(Number(o.gross_total), o.currency)}`,
                }))}
                placeholder="选择同一客户和币种的订单"
                searchPlaceholder="搜索销售订单号或状态"
              />
            </label>
            <div className="form-actions">
              <button onClick={() => setLinkOpen(false)}>取消</button>
              <button
                className="primary"
                disabled={!linkOrder || busy}
                onClick={() => link()}
              >
                确认关联
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
