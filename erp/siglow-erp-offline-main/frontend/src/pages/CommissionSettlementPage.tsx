import { useEffect, useState } from "react";
import {
  Calculator,
  CheckCircle2,
  CreditCard,
  Eye,
  RotateCcw,
  ShieldCheck,
  X,
} from "lucide-react";
import { api } from "../api";
import CrudWorkspace from "../components/CrudWorkspace";
import { dialog } from '../dialog'

type Line = {
  id: number;
  payment_date: string;
  receipt_number: string;
  invoice_number: string;
  sku: string;
  product_name: string;
  customer_name: string;
  order_number: string;
  sales_amount: string;
  commission_rate: string;
  commission_amount: string;
  commission_source: string;
  promotion_code: string;
};
type RecalculationTask = {
  id: number;
  number: string;
  status: string;
  status_label: string;
  reason: string;
  result_settlement: number | null;
  result_settlement_number: string;
};
type Settlement = {
  id: number;
  number: string;
  salesperson_name: string;
  period_start: string;
  period_end: string;
  sales_amount: string;
  commission_rate: string;
  commission_amount: string;
  status: string;
  status_label: string;
  line_count: number;
  lines: Line[];
  payment_reference: string;
  reversal_reason: string;
  currency: string;
  exchange_rate_to_eur: string;
  sales_amount_eur: string;
  commission_amount_eur: string;
  paid_amount_eur: string | null;
  exchange_difference_eur: string | null;
  payment_account: string;
  actual_payment_amount: string | null;
  payment_exchange_rate_to_eur: string | null;
  payment_request_id: number | null;
  payment_request_number: string;
  payment_request_status: string;
  carry_forward_from_number: string;
  recalculation_tasks: RecalculationTask[];
};
type AnalysisRow = { key: string; label: string; currency: string; sales_amount: string; commission_amount: string; line_count: number };
type Analysis = {
  by_salesperson: AnalysisRow[];
  by_customer: AnalysisRow[];
  by_product: AnalysisRow[];
  by_order: AnalysisRow[];
};
const money = (value: unknown, currency = "EUR") =>
  new Intl.NumberFormat("it-IT", { style: "currency", currency }).format(
    Number(value) || 0,
  );

export default function CommissionSettlementPage({ token }: { token: string }) {
  const [selected, setSelected] = useState<Settlement | null>(null),
    [analysis, setAnalysis] = useState<Analysis | null>(null),
    [error, setError] = useState("");
  const loadAnalysis = () => api<Analysis>("/commission-settlements/analysis/", token).then(setAnalysis);
  useEffect(() => { loadAnalysis().catch((reason) => setError((reason as Error).message)); }, [token]);
  async function action(
    row: Record<string, unknown>,
    name: "calculate" | "approve" | "pay" | "reverse",
    reload: () => void,
  ) {
    let body: Record<string, string> = {};
    if (name === "pay") {
      const reference = await dialog.prompt(
        "请输入付款参考号（银行流水号/凭证号）",
        "",
      );
      if (reference === null) return;
      const account = await dialog.prompt("请输入付款账户", "EUR bank");
      if (account === null) return;
      const amount = await dialog.prompt("请输入实际付款金额", String(row.commission_amount ?? ""));
      if (amount === null) return;
      const rate = await dialog.prompt("请输入付款日兑 EUR 汇率", String(row.exchange_rate_to_eur ?? "1"));
      if (rate === null) return;
      body = {
        payment_reference: reference,
        payment_account: account,
        actual_payment_amount: amount,
        payment_exchange_rate_to_eur: rate,
      };
    }
    if (name === "reverse") {
      const reason = await dialog.prompt("请输入冲销原因");
      if (!reason) return;
      body = { reason };
    }
    try {
      const result = await api<Settlement>(
        `/commission-settlements/${row.id}/${name}/`,
        token,
        { method: "POST", body: JSON.stringify(body) },
      );
      setSelected(result);
      setError("");
      await reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function createPaymentRequest(row: Record<string, unknown>, reload: () => void) {
    try {
      await api(`/commission-settlements/${row.id}/create-payment-request/`, token, {
        method: "POST",
        body: JSON.stringify({ reason: "销售佣金结算" }),
      });
      setError("");
      await reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function submitPaymentRequest(row: Record<string, unknown>, reload: () => void) {
    try {
      await api(`/payment-requests/${row.payment_request_id}/submit/`, token, {
        method: "POST",
        body: "{}",
      });
      setError("");
      await reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function completeRecalculation(task: RecalculationTask) {
    if (!selected) return;
    const result = await dialog.prompt("请输入重算后佣金结算单的系统 ID");
    if (!result) return;
    try {
      await api(`/commission-recalculation-tasks/${task.id}/complete/`, token, {
        method: "POST",
        body: JSON.stringify({ result_settlement: Number(result) }),
      });
      setSelected(await api<Settlement>(`/commission-settlements/${selected.id}/`, token));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <section className="commission-settlement-page">
      <header className="workflow-hero commission-hero">
        <div><span>财务与销售协同</span><h2>销售佣金结算工作台</h2><p>按实际回款和订单锁定的佣金快照计算、审核、付款与冲销；佣金政策统一在“促销与佣金”页面维护。</p></div>
      </header>
      <div className="control-info"><ShieldCheck size={18}/><div><b>规则来源已统一</b><p>本页不再重复维护佣金政策，只展示结算结果、来源分析和多人归属。修改政策请前往销售管理 → 促销与佣金。</p></div></div>
      {analysis && (
        <section className="panel commercial-workbench">
          <div className="commercial-top"><div><span className="eyebrow">佣金追溯</span><h2>佣金来源分析</h2><p>按业务员、客户、商品和订单汇总已计算且未冲销的佣金明细，可继续在结算明细中追溯回款与发票。</p></div><button onClick={() => void loadAnalysis()}>刷新分析</button></div>
          <div className="receivable-split">
            {([
              ["业务员", analysis.by_salesperson], ["客户", analysis.by_customer],
              ["商品", analysis.by_product], ["订单", analysis.by_order],
            ] as [string, AnalysisRow[]][]).map(([title, rows]) => (
              <section key={title}><div className="section-title"><h3>按{title}</h3></div><div className="workflow-table"><table><thead><tr><th>{title}</th><th>计佣净额</th><th>佣金</th><th>明细</th></tr></thead><tbody>{rows.map((row) => <tr key={row.key}><td>{row.label}<br/><small>{row.currency}</small></td><td>{money(row.sales_amount, row.currency)}</td><td>{money(row.commission_amount, row.currency)}</td><td>{row.line_count}</td></tr>)}{!rows.length && <tr><td colSpan={4} className="empty-cell">暂无数据</td></tr>}</tbody></table></div></section>
            ))}
          </div>
        </section>
      )}
      <CrudWorkspace
        token={token}
        endpoint="/commission-settlements/"
        eyebrow="销售佣金"
        title="销售佣金结算"
        description="按实际回款日期自动分摊到发票净额，并使用订单保存的佣金快照计算；计算后审核，审核后支付，异常款项可冲销并重新结算。"
        createLabel="新建结算周期"
        fields={[
          { key: "number", label: "结算号", required: true },
          {
            key: "salesperson",
            label: "业务员",
            type: "select",
            required: true,
            optionsEndpoint: "/team-members/",
            optionLabels: ["display_name", "username"],
          },
          {
            key: "period_start",
            label: "回款开始日期",
            type: "date",
            required: true,
          },
          {
            key: "period_end",
            label: "回款结束日期",
            type: "date",
            required: true,
          },
          { key: "notes", label: "备注", type: "textarea" },
          {
            key: "currency",
            label: "结算币种",
            type: "select",
            required: true,
            defaultValue: "EUR",
            options: [
              { value: "EUR", label: "EUR 欧元" },
              { value: "USD", label: "USD 美元" },
              { value: "CNY", label: "CNY 人民币" },
            ],
          },
          {
            key: "exchange_rate_to_eur",
            label: "结算日兑 EUR 汇率",
            type: "number",
            required: true,
            defaultValue: 1,
          },
        ]}
        columns={[
          { key: "number", label: "结算号" },
          { key: "salesperson_name", label: "业务员" },
          { key: "period_start", label: "开始" },
          { key: "period_end", label: "结束" },
          {
            key: "sales_amount",
            label: "回款净额",
            render: (row) => money(row.sales_amount, String(row.currency || "EUR")),
          },
          { key: "commission_rate", label: "综合比例%" },
          {
            key: "commission_amount",
            label: "佣金",
            render: (row) => money(row.commission_amount, String(row.currency || "EUR")),
          },
          { key: "line_count", label: "明细数" },
          { key: "status_label", label: "状态" },
        ]}
        extraActions={(row, reload) => (
          <>
            {row.status === "draft" && (
              <button onClick={() => action(row, "calculate", reload)}>
                <Calculator size={14} />
                自动计算
              </button>
            )}
            {row.status === "draft" && (
              <button onClick={() => action(row, "approve", reload)}>
                <CheckCircle2 size={14} />
                审核
              </button>
            )}
            {row.status === "approved" && Number(row.commission_amount) > 0 && !row.payment_request_id && (
              <button onClick={() => createPaymentRequest(row, reload)}>
                <CreditCard size={14} />
                创建付款申请
              </button>
            )}
            {row.status === "approved" && row.payment_request_status === "draft" && (
              <button onClick={() => submitPaymentRequest(row, reload)}>
                <CheckCircle2 size={14} />
                提交付款审批
              </button>
            )}
            {row.status === "approved" && row.payment_request_status === "approved" && (
              <button onClick={() => action(row, "pay", reload)}>
                <CreditCard size={14} />
                登记支付
              </button>
            )}
            {row.status === "approved" && row.payment_request_status === "pending" && (
              <span className="status-badge">付款审批中</span>
            )}
            {row.status === "approved" && Number(row.commission_amount) <= 0 && (
              <span className="status-badge">待下期追回</span>
            )}
            {["approved", "paid"].includes(String(row.status)) && (
              <button onClick={() => action(row, "reverse", reload)}>
                <RotateCcw size={14} />
                冲销
              </button>
            )}
            <button onClick={() => setSelected(row as unknown as Settlement)}>
              <Eye size={14} />
              明细
            </button>
          </>
        )}
      />
      <CrudWorkspace
        token={token}
        endpoint="/sales-commission-assignments/"
        eyebrow="佣金归属"
        title="订单多人佣金分配"
        description="可按订单分配多个业务员及其佣金份额；同一订单合计不得超过 100%，结算时会固化份额、费率和促销来源快照。"
        createLabel="新增佣金归属"
        fields={[
          {
            key: "order",
            label: "销售订单",
            type: "select",
            required: true,
            optionsEndpoint: "/sales-orders/?status=draft",
            optionLabels: ["number", "customer_name"],
          },
          {
            key: "salesperson",
            label: "业务员",
            type: "select",
            required: true,
            optionsEndpoint: "/team-members/",
            optionLabels: ["display_name", "username"],
          },
          {
            key: "share_percent",
            label: "份额 %",
            type: "number",
            required: true,
            defaultValue: 100,
          },
          { key: "role", label: "职责" },
        ]}
        columns={[
          { key: "order", label: "订单 ID" },
          { key: "salesperson_name", label: "业务员" },
          { key: "share_percent", label: "份额 %" },
          { key: "role_snapshot", label: "确认时职责" },
          { key: "share_percent_snapshot", label: "确认时份额 %" },
          { key: "is_locked", label: "锁定" },
        ]}
      />
      {error && <div className="notice error">{error}</div>}
      {selected && (
        <div className="modal-layer">
          <div className="modal-card workflow-form">
            <header>
              <div>
                <small>{selected.status_label}</small>
                <h3>{selected.number} · 佣金明细</h3>
              </div>
              <button className="icon-button" onClick={() => setSelected(null)}>
                <X size={18} />
              </button>
            </header>
            <div className="workflow-kpis">
              <article>
                <small>回款净额</small>
                <strong>{money(selected.sales_amount, selected.currency)}</strong>
                <small>本位币 {money(selected.sales_amount_eur)}</small>
              </article>
              <article>
                <small>综合佣金率</small>
                <strong>{selected.commission_rate}%</strong>
              </article>
              <article>
                <small>佣金合计</small>
                <strong>{money(selected.commission_amount, selected.currency)}</strong>
                <small>本位币 {money(selected.commission_amount_eur)}</small>
              </article>
            </div>
            {selected.payment_reference && (
              <p>
                付款参考号：<b>{selected.payment_reference}</b> · 账户：
                <b>{selected.payment_account}</b> · 实付：
                <b>{money(selected.actual_payment_amount, selected.currency)}</b>
                {selected.exchange_difference_eur !== null && (
                  <> · 汇兑差额：<b>{money(selected.exchange_difference_eur)}</b></>
                )}
              </p>
            )}
            {selected.payment_request_number && (
              <p>
                付款申请：<b>{selected.payment_request_number}</b>（{selected.payment_request_status}）
              </p>
            )}
            {selected.carry_forward_from_number && (
              <div className="notice warning">
                已承接上期追回余额：<b>{selected.carry_forward_from_number}</b>
              </div>
            )}
            {selected.reversal_reason && (
              <div className="notice error">
                冲销原因：{selected.reversal_reason}
              </div>
            )}
            {selected.recalculation_tasks?.length > 0 && (
              <div className="notice warning">
                <b>佣金重算任务</b>
                {selected.recalculation_tasks.map((task) => (
                  <div key={task.id}>
                    {task.number} · {task.status_label} · {task.reason}
                    {task.result_settlement_number && <> · 结果：{task.result_settlement_number}</>}
                    {task.status === "pending" && (
                      <button onClick={() => void completeRecalculation(task)}>登记重算结果</button>
                    )}
                  </div>
                ))}
              </div>
            )}
            <div className="workflow-table">
              <table>
                <thead>
                  <tr>
                    <th>回款日期</th>
                    <th>收款/发票</th>
                    <th>客户/订单</th>
                    <th>商品</th>
                    <th>计佣净额</th>
                    <th>比例</th>
                    <th>佣金</th>
                    <th>来源</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.lines.map((line) => (
                    <tr key={line.id}>
                      <td>{line.payment_date}</td>
                      <td>
                        {line.receipt_number || (line.commission_source === "recovery_carryforward" ? "上期追回结转" : "—")}
                        <br />
                        <small>{line.invoice_number}</small>
                      </td>
                      <td>
                        {line.customer_name}
                        <br />
                        <small>{line.order_number}</small>
                      </td>
                      <td>
                        {line.sku}
                        <br />
                        <small>{line.product_name}</small>
                      </td>
                      <td>{money(line.sales_amount, selected.currency)}</td>
                      <td>{line.commission_rate}%</td>
                      <td>{money(line.commission_amount, selected.currency)}</td>
                      <td>{line.promotion_code || line.commission_source}</td>
                    </tr>
                  ))}
                  {!selected.lines.length && (
                    <tr>
                      <td colSpan={8} className="empty-cell">
                        尚未计算，或该周期没有符合条件的已分配回款。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
