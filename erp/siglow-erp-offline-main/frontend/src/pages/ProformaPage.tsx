import { FormEvent, Fragment, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  FileText,
  Plus,
  RefreshCcw,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { api, Page } from "../api";
import Modal from "../components/Modal";
import Notice from "../components/Notice";
import EmailActionButton from "../components/EmailActionButton";
import SearchableEntitySelect from "../components/SearchableEntitySelect";
import { SalesOrder } from "../types";

type Proforma = {
  id: number;
  number: string;
  order: number;
  order_number: string;
  customer_name: string;
  currency: string;
  gross_total: string;
  stage_sequence: number;
  stage_code: string;
  version: number;
  revised_from: number | null;
  issue_date: string;
  valid_until: string | null;
  payment_stage: string;
  payment_instructions: string;
  amount_due: string | null;
  effective_amount_due: string;
  paid_amount: string;
  outstanding_amount: string;
  status: string;
  status_label: string;
  can_issue: boolean;
  issue_block_reason: string;
};
const today = () => new Date().toISOString().slice(0, 10);
const money = (value: string | number, currency = "EUR") =>
  new Intl.NumberFormat("it-IT", { style: "currency", currency }).format(
    Number(value) || 0,
  );
const stageOptions = [
  { code: "deposit_30", label: "30% 定金" },
  { code: "first_payment_50", label: "50% 首款" },
  { code: "full_payment_100", label: "100% 全款" },
  { code: "remaining_balance", label: "剩余尾款" },
];

export default function ProformaPage({ token }: { token: string }) {
  const [rows, setRows] = useState<Proforma[]>([]),
    [orders, setOrders] = useState<SalesOrder[]>([]),
    [search, setSearch] = useState(""),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [createOpen, setCreateOpen] = useState(false),
    [revision, setRevision] = useState<Proforma | null>(null);
  const [statusFilter, setStatusFilter] = useState("all"),
    [stageFilter, setStageFilter] = useState("all"),
    [customerFilter, setCustomerFilter] = useState("all"),
    [dateFrom, setDateFrom] = useState(""),
    [dateTo, setDateTo] = useState("");
  const [form, setForm] = useState({
    order: 0,
    number: "",
    stage_sequence: 1,
    stage_code: "deposit_30",
    payment_stage: "30% 定金",
    amount_due: "",
    issue_date: today(),
    valid_until: "",
    payment_instructions: "",
  });
  async function load() {
    setError("");
    setLoading(true);
    try {
      const ordersRequest = api<Page<SalesOrder>>(
        "/sales-orders/?page_size=200",
        token,
      );
      const p = await api<Page<Proforma>>("/proformas/?page_size=200", token);
      setRows(p.results);
      setLoading(false);
      const o = await ordersRequest;
      setOrders(o.results);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, [token]);
  const visible = useMemo(
    () =>
      rows.filter(
        (x) =>
          `${x.number} ${x.order_number} ${x.customer_name} ${x.payment_stage}`
            .toLowerCase()
            .includes(search.toLowerCase()) &&
          (statusFilter === "all" || x.status === statusFilter) &&
          (stageFilter === "all" || x.stage_code === stageFilter) &&
          (customerFilter === "all" || x.customer_name === customerFilter) &&
          (!dateFrom || x.issue_date >= dateFrom) &&
          (!dateTo || x.issue_date <= dateTo),
      ),
    [rows, search, statusFilter, stageFilter, customerFilter, dateFrom, dateTo],
  );
  const groupedVisible = useMemo(() => {
    const groups = new Map<
      number,
      {
        order: number;
        order_number: string;
        customer_name: string;
        currency: string;
        items: Proforma[];
      }
    >();
    visible.forEach((item) => {
      const group = groups.get(item.order) || {
        order: item.order,
        order_number: item.order_number,
        customer_name: item.customer_name,
        currency: item.currency,
        items: [],
      };
      group.items.push(item);
      groups.set(item.order, group);
    });
    return [...groups.values()].map((group) => ({
      ...group,
      items: group.items.sort(
        (a, b) => a.stage_sequence - b.stage_sequence || b.version - a.version,
      ),
    }));
  }, [visible]);
  function stageDefaults(orderId: number, stageCode: string) {
    const order = orders.find((x) => x.id === orderId);
    const gross = Number(order?.gross_total || 0);
    const effectiveByStage = new Map<number, Proforma>();
    rows
      .filter((x) => x.order === orderId && x.status !== "cancelled")
      .forEach((x) => {
        const current = effectiveByStage.get(x.stage_sequence);
        if (!current || x.version > current.version)
          effectiveByStage.set(x.stage_sequence, x);
      });
    const committed = [...effectiveByStage.values()].reduce(
      (sum, x) => sum + Number(x.effective_amount_due || 0),
      0,
    );
    const amount =
      stageCode === "deposit_30"
        ? gross * 0.3
        : stageCode === "first_payment_50"
          ? gross * 0.5
          : stageCode === "full_payment_100"
            ? gross
            : Math.max(0, gross - committed);
    return {
      stage_sequence: Math.max(0, ...effectiveByStage.keys()) + 1,
      stage_code: stageCode,
      payment_stage:
        stageOptions.find((x) => x.code === stageCode)?.label || "",
      amount_due: amount.toFixed(2),
    };
  }
  function beginCreate() {
    setRevision(null);
    const order = orders[0]?.id || 0;
    setForm({
      order,
      number: `PI-${Date.now()}`,
      ...stageDefaults(order, "deposit_30"),
      issue_date: today(),
      valid_until: "",
      payment_instructions: "",
    });
    setCreateOpen(true);
  }
  function beginRevision(item: Proforma) {
    setRevision(item);
    setForm({
      order: item.order,
      number: `${item.number}-V${item.version + 1}`,
      stage_sequence: item.stage_sequence,
      stage_code: item.stage_code,
      payment_stage: item.payment_stage,
      amount_due: item.effective_amount_due,
      issue_date: today(),
      valid_until: item.valid_until || "",
      payment_instructions: item.payment_instructions,
    });
    setCreateOpen(true);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const payload = {
        ...form,
        valid_until: form.valid_until || null,
        amount_due: form.amount_due || undefined,
      };
      if (revision)
        await api(`/proformas/${revision.id}/revise/`, token, {
          method: "POST",
          body: JSON.stringify(payload),
        });
      else
        await api(`/sales-orders/${form.order}/create-proforma/`, token, {
          method: "POST",
          body: JSON.stringify(payload),
        });
      setCreateOpen(false);
      setNotice(
        revision
          ? "PI 修订草稿已创建，原签发版本保留。"
          : "PI 阶段草稿已创建。",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function act(item: Proforma, action: "issue" | "cancel") {
    setBusy(true);
    setError("");
    try {
      await api(`/proformas/${item.id}/${action}/`, token, {
        method: "POST",
        body: "{}",
      });
      setNotice(
        action === "issue" ? "PI 已签发，可登记该阶段回款。" : "PI 已取消。",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function preview(item: Proforma) {
    const r = await fetch(`/api/v1/proformas/${item.id}/printable/`, {
      headers: { Authorization: `Token ${token}` },
    });
    if (!r.ok) {
      setError(await r.text());
      return;
    }
    const url = URL.createObjectURL(await r.blob());
    window.open(url, "_blank", "noopener,noreferrer");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const outstanding = rows
    .filter((x) => !["draft", "cancelled", "paid"].includes(x.status))
    .reduce((n, x) => n + Number(x.outstanding_amount), 0);
  return (
    <section className="panel commercial-workbench">
      <div className="commercial-top">
        <div>
          <span className="eyebrow">PI 回款控制</span>
          <h2>PI 阶段与版本</h2>
          <p>
            一张订单可按定金、发货前尾款等阶段创建
            PI；签发版本只读，变更通过新版本保留审计链。
          </p>
        </div>
        <div className="actions">
          <button onClick={() => void load()}>
            <RefreshCcw size={16} />
            刷新
          </button>
          <button className="primary" onClick={beginCreate}>
            <Plus size={16} />
            新建阶段 PI
          </button>
        </div>
      </div>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <div className="commercial-metrics">
        <div>
          <span>全部 PI</span>
          <strong>{rows.length}</strong>
          <small>含历史版本</small>
        </div>
        <div>
          <span>待签发</span>
          <strong>{rows.filter((x) => x.status === "draft").length}</strong>
          <small>草稿版本</small>
        </div>
        <div>
          <span>收款中</span>
          <strong>
            {
              rows.filter((x) =>
                ["issued", "partially_paid"].includes(x.status),
              ).length
            }
          </strong>
          <small>已签发未结清</small>
        </div>
        <div>
          <span>PI 未收</span>
          <strong>{money(outstanding)}</strong>
          <small>已签发有效版本</small>
        </div>
      </div>
      <div className="commercial-toolbar pi-filter-grid">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜索 PI、订单、客户或收款阶段"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="all">全部状态</option>
          <option value="draft">草稿</option>
          <option value="issued">已签发</option>
          <option value="partially_paid">部分收款</option>
          <option value="paid">已结清</option>
          <option value="cancelled">已取消</option>
        </select>
        <select
          value={stageFilter}
          onChange={(e) => setStageFilter(e.target.value)}
        >
          <option value="all">全部收款阶段</option>
          {stageOptions.map((x) => (
            <option key={x.code} value={x.code}>
              {x.label}
            </option>
          ))}
        </select>
        <select
          value={customerFilter}
          onChange={(e) => setCustomerFilter(e.target.value)}
        >
          <option value="all">全部客户</option>
          {[...new Set(rows.map((x) => x.customer_name))].sort().map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </select>
        <label>
          <span>开具日期从</span>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
          />
        </label>
        <label>
          <span>至</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
          />
        </label>
        <button
          type="button"
          onClick={() => {
            setSearch("");
            setStatusFilter("all");
            setStageFilter("all");
            setCustomerFilter("all");
            setDateFrom("");
            setDateTo("");
          }}
        >
          重置筛选
        </button>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>PI / 版本</th>
              <th>订单 / 客户</th>
              <th>阶段</th>
              <th>日期</th>
              <th>阶段应收</th>
              <th>已收</th>
              <th>未收</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {groupedVisible.map((group) => (
              <Fragment key={group.order}>
                <tr className="pi-order-group">
                  <td colSpan={9}>
                    <b>{group.order_number}</b>
                    <span>{group.customer_name}</span>
                    <small>{group.items.length} 个阶段/版本</small>
                  </td>
                </tr>
                {group.items.map((x) => (
                  <tr key={x.id}>
                    <td>
                      <b>{x.number}</b>
                      <small>
                        V{x.version}
                        {x.revised_from ? ` · 修订自 #${x.revised_from}` : ""}
                      </small>
                    </td>
                    <td>
                      {x.order_number}
                      <small>{x.customer_name}</small>
                    </td>
                    <td>
                      第 {x.stage_sequence} 阶段
                      <small>{x.payment_stage || x.stage_code}</small>
                    </td>
                    <td>
                      {x.issue_date}
                      <small>有效至 {x.valid_until || "未设置"}</small>
                    </td>
                    <td>
                      <b>{money(x.effective_amount_due, x.currency)}</b>
                    </td>
                    <td>{money(x.paid_amount, x.currency)}</td>
                    <td>{money(x.outstanding_amount, x.currency)}</td>
                    <td>
                      <span className={`pill doc-${x.status}`}>
                        {x.status_label}
                      </span>
                    </td>
                    <td>
                      <div className="actions">
                        {x.status === "draft" && (
                          <button
                            className="primary"
                            disabled={busy || !x.can_issue}
                            title={x.issue_block_reason || ""}
                            onClick={() => void act(x, "issue")}
                          >
                            <CheckCircle2 size={14} />
                            {x.can_issue ? "签发" : "不可签发"}
                          </button>
                        )}
                        {["issued", "partially_paid"].includes(x.status) && (
                          <button
                            disabled={busy || Number(x.paid_amount) > 0}
                            onClick={() => beginRevision(x)}
                          >
                            <RotateCcw size={14} />
                            修订
                          </button>
                        )}
                        {!["cancelled", "paid"].includes(x.status) && (
                          <button
                            disabled={busy || Number(x.paid_amount) > 0}
                            onClick={() => void act(x, "cancel")}
                          >
                            <XCircle size={14} />
                            取消
                          </button>
                        )}
                        <button onClick={() => void preview(x)}>
                          <FileText size={14} />
                          预览
                        </button>
                        <EmailActionButton
                          token={token}
                          label="邮件"
                          context={{
                            entityType: "proforma",
                            entityId: x.id,
                            documentNumber: x.number,
                            customerName: x.customer_name,
                            subject: `PI ${x.number}`,
                            attachments: [
                              {
                                label: `${x.number}.pdf`,
                                kind: "proforma_pdf",
                              },
                            ],
                          }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
        {loading && <div className="empty">正在读取 PI…</div>}
        {!loading && !visible.length && <div className="empty">暂无 PI</div>}
      </div>
      {createOpen && (
        <Modal
          title={revision ? `修订 ${revision.number}` : "新建阶段 PI"}
          onClose={() => setCreateOpen(false)}
        >
          <form onSubmit={save}>
            <div className="form-grid">
              <label className="wide-field">
                销售订单
                <SearchableEntitySelect
                  required
                  clearable={false}
                  disabled={Boolean(revision)}
                  value={form.order || ""}
                  onChange={(value) => {
                    const order = Number(value);
                    setForm({
                      ...form,
                      order,
                      ...stageDefaults(order, form.stage_code),
                    });
                  }}
                  options={orders.map((o) => ({
                    value: o.id,
                    label: `${o.number} · ${o.customer_name}`,
                    description: `${money(o.gross_total, o.currency)} · 客户 PO ${o.customer_po || "—"}`,
                    keywords: `${o.customer_po || ""} ${o.external_order_id || ""}`,
                  }))}
                  placeholder="选择销售订单"
                  searchPlaceholder="搜索订单号、客户、客户 PO 或外部单号"
                />
              </label>
              <label>
                PI 编号
                <input
                  required
                  value={form.number}
                  onChange={(e) => setForm({ ...form, number: e.target.value })}
                />
              </label>
              <label>
                阶段序号
                <input
                  required
                  readOnly
                  type="number"
                  min="1"
                  value={form.stage_sequence}
                />
              </label>
              <label>
                收款阶段
                <select
                  required
                  disabled={Boolean(revision)}
                  value={form.stage_code}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      ...stageDefaults(form.order, e.target.value),
                    })
                  }
                >
                  {stageOptions.map((x) => (
                    <option key={x.code} value={x.code}>
                      {x.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                收款阶段说明
                <input readOnly value={form.payment_stage} />
              </label>
              <label>
                本阶段应收
                <input
                  required
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={form.amount_due}
                  onChange={(e) =>
                    setForm({ ...form, amount_due: e.target.value })
                  }
                />
              </label>
              <label>
                开具日期
                <input
                  required
                  type="date"
                  value={form.issue_date}
                  onChange={(e) =>
                    setForm({ ...form, issue_date: e.target.value })
                  }
                />
              </label>
              <label>
                有效期至
                <input
                  type="date"
                  value={form.valid_until}
                  onChange={(e) =>
                    setForm({ ...form, valid_until: e.target.value })
                  }
                />
              </label>
              <label className="wide-field">
                付款说明
                <textarea
                  value={form.payment_instructions}
                  onChange={(e) =>
                    setForm({ ...form, payment_instructions: e.target.value })
                  }
                />
              </label>
            </div>
            <div className="form-actions">
              <button type="button" onClick={() => setCreateOpen(false)}>
                取消
              </button>
              <button className="primary" disabled={busy}>
                {revision ? "保存修订草稿" : "创建阶段 PI"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
