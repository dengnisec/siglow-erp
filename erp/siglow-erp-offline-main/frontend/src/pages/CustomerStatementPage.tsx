import { useEffect, useMemo, useState } from "react";
import {
  Download,
  FileSpreadsheet,
  Printer,
  RefreshCcw,
  Search,
} from "lucide-react";
import { all, api } from "../api";
import { dialog } from '../dialog'
import SearchableEntitySelect from '../components/SearchableEntitySelect'

type Customer = {
  id: number;
  code: string;
  name: string;
  email: string;
  billing_address: string;
};
type Currency = "EUR" | "USD" | "CNY";
type CompanyBankAccount = {
  id: number;
  code: string;
  beneficiary_name: string;
  bank_name: string;
  iban: string;
  bic_swift: string;
  currency: Currency;
  bank_address: string;
  active: boolean;
  is_default: boolean;
};
type AgingSnapshot = {
  as_of: string;
  buckets: Record<"current" | "days_1_30" | "days_31_60" | "days_61_90" | "days_90_plus" | "no_due_date", string>;
};
type LedgerEntry = {
  date: string;
  number: string;
  kind: "invoice" | "receipt" | "credit_note" | "refund";
  description: string;
  debit: string;
  credit: string;
  balance: string;
  status: string;
  source_id: number;
};
type Statement = {
  customer: number;
  customer_code: string;
  customer_name: string;
  currency: Currency;
  date_from: string | null;
  date_to: string;
  opening_balance: string;
  period_debit: string;
  period_credit: string;
  closing_balance: string;
  entries: LedgerEntry[];
  bank_account?: CompanyBankAccount | null;
  aging?: AgingSnapshot;
};
type ArchivedStatement = {
  id: number;
  number: string;
  customer: number;
  customer_name: string;
  currency: Currency;
  period_start: string;
  period_end: string;
  version: number;
  status: "draft" | "reviewed" | "queued" | "sent" | "confirmed" | "disputed" | "void";
  confirmed_at?: string | null;
  confirmation_reference?: string;
  confirmation_note?: string;
  opening_balance: string;
  period_debit: string;
  period_credit: string;
  closing_balance: string;
  snapshot?: Statement;
  bank_account_detail?: CompanyBankAccount | null;
};

const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => `${today().slice(0, 7)}-01`;
const money = (value: string | number, currency: Currency) =>
  new Intl.NumberFormat("it-IT", { style: "currency", currency }).format(
    Number(value || 0),
  );
const kindLabel: Record<LedgerEntry["kind"], string> = {
  invoice: "销售发票",
  receipt: "客户回款",
  credit_note: "贷项通知单",
  refund: "客户退款",
};

export default function CustomerStatementPage({ token }: { token: string }) {
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customer, setCustomer] = useState("");
  const [currency, setCurrency] = useState<Currency>("EUR");
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [query, setQuery] = useState("");
  const [statement, setStatement] = useState<Statement | null>(null);
  const [archives, setArchives] = useState<ArchivedStatement[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selectedArchiveIds, setSelectedArchiveIds] = useState<number[]>([]);
  const [bankAccounts, setBankAccounts] = useState<CompanyBankAccount[]>([]);
  const [bankAccount, setBankAccount] = useState("");
  const [bankDraft, setBankDraft] = useState({
    code: "", beneficiary_name: "SIGLOW SRL", bank_name: "", iban: "",
    bic_swift: "", bank_address: "", is_default: true,
  });

  useEffect(() => {
    all<Customer>("/customers/", token)
      .then((items) => {
        setCustomers(items);
        if (items[0]) setCustomer(String(items[0].id));
      })
      .catch((reason: Error) => setError(reason.message));
  }, [token]);

  async function loadBankAccounts() {
    try {
      const rows = await all<CompanyBankAccount>(
        `/customer-statements/bank-accounts/?currency=${currency}`, token,
      );
      setBankAccounts(rows);
      const preferred = rows.find((item) => item.active && item.is_default) || rows.find((item) => item.active);
      setBankAccount(preferred ? String(preferred.id) : "");
    } catch (reason) {
      setError((reason as Error).message);
    }
  }

  async function saveBankAccount() {
    setBusy(true); setError("");
    try {
      await api("/customer-statements/bank-accounts/", token, {
        method: "POST",
        body: JSON.stringify({ ...bankDraft, currency, active: true }),
      });
      setBankDraft({ code: "", beneficiary_name: "SIGLOW SRL", bank_name: "", iban: "", bic_swift: "", bank_address: "", is_default: false });
      await loadBankAccounts();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }

  async function manageBankAccount(item: CompanyBankAccount, operation: "update" | "delete") {
    setBusy(true); setError("");
    try {
      await api("/customer-statements/bank-accounts/", token, {
        method: "POST",
        body: JSON.stringify(operation === "delete"
          ? { operation, id: item.id }
          : { operation, id: item.id, active: !item.active }),
      });
      await loadBankAccounts();
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }

  async function loadStatement() {
    if (!customer) return;
    setBusy(true);
    setError("");
    try {
      const params = new URLSearchParams({
        customer,
        currency,
        date_from: from,
        date_to: to,
      });
      setStatement(
        await api<Statement>(
          `/payment-receipts/customer-statement/?${params}`,
          token,
        ),
      );
      setArchives(
        await all<ArchivedStatement>(
          `/customer-statements/?customer=${customer}&currency=${currency}`,
          token,
        ),
      );
    } catch (reason) {
      setStatement(null);
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function archiveCurrent() {
    if (!statement) return;
    setBusy(true);
    setError("");
    try {
      const item = await api<ArchivedStatement>(
        "/customer-statements/",
        token,
        {
          method: "POST",
          body: JSON.stringify({
            customer: Number(customer),
            currency,
            period_start: from,
            period_end: to,
            bank_account: bankAccount ? Number(bankAccount) : null,
          }),
        },
      );
      setArchives((current) => [item, ...current]);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function act(
    item: ArchivedStatement,
    action: "review" | "prepare-email" | "void",
  ) {
    setBusy(true);
    setError("");
    try {
      await api(`/customer-statements/${item.id}/${action}/`, token, {
        method: "POST",
        body: "{}",
      });
      setArchives(
        await all<ArchivedStatement>(
          `/customer-statements/?customer=${customer}&currency=${currency}`,
          token,
        ),
      );
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmStatement(item: ArchivedStatement) {
    const reference = await dialog.prompt("客户确认凭证号（邮件回执、签字文件号等，可留空）", item.confirmation_reference || "") || "";
    const note = await dialog.prompt("客户确认备注（凭证号为空时必填）", item.confirmation_note || "") || "";
    if (!reference.trim() && !note.trim()) {
      setError("客户确认凭证号或备注至少填写一项。");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api(`/customer-statements/${item.id}/confirm/`, token, {
        method: "POST",
        body: JSON.stringify({ reference, note }),
      });
      await loadStatement();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function generateMonthly() {
    setBusy(true);
    setError("");
    try {
      await api("/customer-statements/generate-monthly/", token, {
        method: "POST",
        body: JSON.stringify({ month: to.slice(0, 7) }),
      });
      await loadStatement();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function batchAction(action: "bulk-review" | "bulk-prepare-email") {
    if (!selectedArchiveIds.length) return;
    setBusy(true);
    setError("");
    try {
      await api(`/customer-statements/${action}/`, token, {
        method: "POST",
        body: JSON.stringify({ ids: selectedArchiveIds }),
      });
      setSelectedArchiveIds([]);
      await loadStatement();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function downloadArchived(
    item: ArchivedStatement,
    kind: "pdf" | "xlsx",
  ) {
    const response = await fetch(
      `/api/v1/customer-statements/${item.id}/download-${kind}/`,
      { headers: { Authorization: `Token ${token}` } },
    );
    if (!response.ok) {
      setError(`下载失败 (${response.status})`);
      return;
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = `${item.number}.${kind}`;
    link.click();
    URL.revokeObjectURL(url);
  }

  useEffect(() => { void loadBankAccounts(); }, [currency]);

  useEffect(() => {
    void loadStatement();
    // The selected dimensions define one independently balanced statement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer, currency, from, to, bankAccount]);

  const selected = customers.find((item) => item.id === Number(customer));
  const entries = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!statement) return [];
    if (!keyword) return statement.entries;
    return statement.entries.filter((item) =>
      `${item.number} ${item.description} ${kindLabel[item.kind]}`
        .toLowerCase()
        .includes(keyword),
    );
  }, [statement, query]);

  function download() {
    if (!statement) return;
    const rows = [
      ["客户", `${statement.customer_code} · ${statement.customer_name}`],
      ["币种", statement.currency],
      ["期间", `${statement.date_from || "最早"} 至 ${statement.date_to}`],
      ["期初余额", statement.opening_balance],
      [],
      ["日期", "单号", "类型", "说明", "借方/应收", "贷方/收款", "余额"],
      ...statement.entries.map((item) => [
        item.date,
        item.number,
        kindLabel[item.kind],
        item.description,
        item.debit,
        item.credit,
        item.balance,
      ]),
      [],
      ["期间借方", statement.period_debit],
      ["期间贷方", statement.period_credit],
      ["期末余额", statement.closing_balance],
    ];
    const csv = rows
      .map((row) =>
        row
          .map((value) => `"${String(value ?? "").replaceAll('"', '""')}"`)
          .join(","),
      )
      .join("\r\n");
    const blob = new Blob([`\ufeff${csv}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `客户对账单-${statement.customer_code}-${statement.currency}-${statement.date_to}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="workbench-page statement-workbench">
      <div className="panel-head">
        <div>
          <span className="eyebrow">应收管理</span>
          <h2>客户对账单</h2>
          <p>
            按客户、币种和期间独立结算；期初、发票、回款、贷项与退款均来自后端账本。
          </p>
        </div>
        <div className="actions">
          <button onClick={() => void loadStatement()} disabled={busy}>
            <RefreshCcw size={15} /> {busy ? "计算中" : "重新计算"}
          </button>
          <button onClick={() => window.print()} disabled={!statement}>
            <Printer size={15} /> 打印
          </button>
          <button className="primary" onClick={download} disabled={!statement}>
            <Download size={15} /> 导出 CSV
          </button>
          <button
            className="primary"
            onClick={() => void archiveCurrent()}
            disabled={!statement || busy}
          >
            归档正式版本
          </button>
          <button onClick={() => void generateMonthly()} disabled={busy}>
            批量生成 {to.slice(0, 7)} 月对账单
          </button>
        </div>
      </div>
      {error && <div className="error">{error}</div>}

      <div className="panel statement-filter">
        <label>
          客户
          <SearchableEntitySelect
            required
            clearable={false}
            value={customer}
            onChange={setCustomer}
            options={customers.map((item) => ({ value: item.id, label: `${item.code} · ${item.name}`, description: item.email || '未填写邮箱' }))}
            placeholder="选择客户"
            searchPlaceholder="搜索客户编码、名称或邮箱"
          />
        </label>
        <label>
          币种
          <select
            value={currency}
            onChange={(event) => setCurrency(event.target.value as Currency)}
          >
            <option value="EUR">EUR · 欧元</option>
            <option value="USD">USD · 美元</option>
            <option value="CNY">CNY · 人民币</option>
          </select>
        </label>
        <label>
          收款账户
          <SearchableEntitySelect
            value={bankAccount}
            onChange={setBankAccount}
            options={bankAccounts.filter((item) => item.active).map((item) => ({ value: item.id, label: `${item.code} · ${item.bank_name}`, description: `${item.currency} · ${item.iban}` }))}
            placeholder="未设置收款账户"
            searchPlaceholder="搜索账户编码、银行或 IBAN"
          />
        </label>
        <label>
          开始日期
          <input
            type="date"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
          />
        </label>
        <label>
          结束日期
          <input
            type="date"
            value={to}
            onChange={(event) => setTo(event.target.value)}
          />
        </label>
        <label className="search-box">
          <Search size={15} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索单号或说明"
          />
        </label>
      </div>

      <div className="panel">
        <div className="section-title"><div><h3>公司收款银行账户</h3><small>正式归档时固化账户信息；已引用账户只能停用，不能删除。</small></div></div>
        <div className="statement-filter">
          <label>代码<input value={bankDraft.code} onChange={(e) => setBankDraft({...bankDraft, code:e.target.value})}/></label>
          <label>收款人<input value={bankDraft.beneficiary_name} onChange={(e) => setBankDraft({...bankDraft, beneficiary_name:e.target.value})}/></label>
          <label>银行<input value={bankDraft.bank_name} onChange={(e) => setBankDraft({...bankDraft, bank_name:e.target.value})}/></label>
          <label>IBAN<input value={bankDraft.iban} onChange={(e) => setBankDraft({...bankDraft, iban:e.target.value})}/></label>
          <label>BIC/SWIFT<input value={bankDraft.bic_swift} onChange={(e) => setBankDraft({...bankDraft, bic_swift:e.target.value})}/></label>
          <label className="check-row"><input type="checkbox" checked={bankDraft.is_default} onChange={(e) => setBankDraft({...bankDraft,is_default:e.target.checked})}/>设为 {currency} 默认账户</label>
          <button className="primary" disabled={busy || !bankDraft.code || !bankDraft.bank_name || !bankDraft.iban} onClick={() => void saveBankAccount()}>保存账户</button>
        </div>
        <div className="table-wrap"><table><thead><tr><th>代码/币种</th><th>收款人/银行</th><th>IBAN</th><th>BIC/SWIFT</th><th>状态</th><th>操作</th></tr></thead><tbody>
          {bankAccounts.map((item) => <tr key={item.id}><td><b>{item.code}</b><small>{item.currency}{item.is_default ? " · 默认" : ""}</small></td><td>{item.beneficiary_name}<small>{item.bank_name}</small></td><td>{item.iban}</td><td>{item.bic_swift || "--"}</td><td>{item.active ? "启用" : "停用"}</td><td><div className="actions"><button onClick={() => void manageBankAccount(item, "update")}>{item.active ? "停用" : "启用"}</button><button className="danger-button" onClick={() => void manageBankAccount(item, "delete")}>删除</button></div></td></tr>)}
          {!bankAccounts.length && <tr><td colSpan={6}><div className="empty compact">当前币种尚未配置公司收款账户</div></td></tr>}
        </tbody></table></div>
      </div>

      {selected && statement ? (
        <div className="panel statement-document">
          <header>
            <div>
              <span className="eyebrow">
                SIGLOW · 客户对账单 · {statement.currency}
              </span>
              <h2>{selected.name}</h2>
              <p>
                {selected.code} · {selected.email || "未登记邮箱"}
              </p>
            </div>
            <div>
              <b>
                {statement.date_from || "最早"} 至 {statement.date_to}
              </b>
              <small>生成日期 {new Date().toLocaleDateString("zh-CN")}</small>
            </div>
          </header>
          <div className="statement-summary">
            <article>
              <span>期初余额</span>
              <strong>{money(statement.opening_balance, currency)}</strong>
            </article>
            <article>
              <span>期间应收/退款</span>
              <strong>{money(statement.period_debit, currency)}</strong>
            </article>
            <article>
              <span>期间回款/贷项</span>
              <strong>{money(statement.period_credit, currency)}</strong>
            </article>
            <article>
              <span>期末余额</span>
              <strong>{money(statement.closing_balance, currency)}</strong>
            </article>
          </div>
          {bankAccounts.find((item) => item.id === Number(bankAccount)) && (
            <div className="notice">收款账户：{bankAccounts.find((item) => item.id === Number(bankAccount))?.beneficiary_name} · {bankAccounts.find((item) => item.id === Number(bankAccount))?.bank_name} · IBAN {bankAccounts.find((item) => item.id === Number(bankAccount))?.iban}</div>
          )}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>日期</th>
                  <th>单号</th>
                  <th>类型</th>
                  <th>说明</th>
                  <th>借方/应收</th>
                  <th>贷方/收款</th>
                  <th>余额</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((item) => (
                  <tr key={`${item.kind}-${item.source_id}`}>
                    <td>{item.date}</td>
                    <td>
                      <b>{item.number}</b>
                    </td>
                    <td>{kindLabel[item.kind]}</td>
                    <td>{item.description}</td>
                    <td>
                      {Number(item.debit) ? money(item.debit, currency) : "--"}
                    </td>
                    <td>
                      {Number(item.credit)
                        ? money(item.credit, currency)
                        : "--"}
                    </td>
                    <td>
                      <b>{money(item.balance, currency)}</b>
                    </td>
                  </tr>
                ))}
                {!entries.length && (
                  <tr>
                    <td colSpan={8}>
                      <div className="empty compact">
                        <FileSpreadsheet /> 当前范围没有对账流水
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <footer>
            余额为正表示客户尚欠款；余额为负表示客户存在预收或贷方余额。正式发送仍需财务复核。
          </footer>
        </div>
      ) : (
        <div className="panel empty">请选择客户并等待后端生成对账账本</div>
      )}
      <div className="panel">
        <div className="section-title">
          <div>
            <h3>正式归档版本</h3>
            <small>复核后才可进入邮件队列；排队不等于已送达。</small>
          </div>
          <div className="actions">
            <button
              disabled={!selectedArchiveIds.length || busy}
              onClick={() => void batchAction("bulk-review")}
            >
              批量复核
            </button>
            <button
              disabled={!selectedArchiveIds.length || busy}
              onClick={() => void batchAction("bulk-prepare-email")}
            >
              批量进入邮件队列
            </button>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>选择</th>
                <th>编号</th>
                <th>期间/币种</th>
                <th>版本</th>
                <th>期末余额</th>
                <th>账龄快照</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {archives.map((item) => (
                <tr key={item.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`选择对账单 ${item.number || item.id}`}
                      title={`选择对账单 ${item.number || item.id}`}
                      checked={selectedArchiveIds.includes(item.id)}
                      onChange={() =>
                        setSelectedArchiveIds((current) =>
                          current.includes(item.id)
                            ? current.filter((id) => id !== item.id)
                            : [...current, item.id],
                        )
                      }
                    />
                  </td>
                  <td>
                    <b>{item.number}</b>
                  </td>
                  <td>
                    {item.period_start} 至 {item.period_end}
                    <small>{item.currency}</small>
                  </td>
                  <td>V{item.version}</td>
                  <td>{money(item.closing_balance, item.currency)}</td>
                  <td>{item.snapshot?.aging ? <><b>未到期 {money(item.snapshot.aging.buckets.current, item.currency)}</b><small>逾期 {money(Number(item.snapshot.aging.buckets.days_1_30) + Number(item.snapshot.aging.buckets.days_31_60) + Number(item.snapshot.aging.buckets.days_61_90) + Number(item.snapshot.aging.buckets.days_90_plus), item.currency)}</small></> : "--"}</td>
                  <td>
                    <span
                      className={`status ${item.status === "reviewed" || item.status === "sent" || item.status === "confirmed" ? "success" : item.status === "disputed" || item.status === "void" ? "danger" : ""}`}
                    >
                      {item.status}
                    </span>
                  </td>
                  <td>
                    <div className="actions">
                      <button
                        onClick={() => void downloadArchived(item, "pdf")}
                      >
                        PDF
                      </button>
                      <button
                        onClick={() => void downloadArchived(item, "xlsx")}
                      >
                        Excel
                      </button>
                      {item.status === "draft" && (
                        <button onClick={() => void act(item, "review")}>
                          复核
                        </button>
                      )}
                      {item.status === "reviewed" && (
                        <button onClick={() => void act(item, "prepare-email")}>
                          进入邮件队列
                        </button>
                      )}
                      {(item.status === "sent" || item.status === "disputed") && (
                        <button onClick={() => void confirmStatement(item)}>
                          登记客户确认
                        </button>
                      )}
                      {item.status === "confirmed" && (
                        <small>{item.confirmation_reference || item.confirmation_note || "已确认"}</small>
                      )}
                      {item.status !== "sent" && item.status !== "confirmed" && item.status !== "void" && (
                        <button onClick={() => void act(item, "void")}>
                          作废
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {!archives.length && (
                <tr>
                  <td colSpan={7}>
                    <div className="empty compact">
                      当前客户与币种尚无归档版本
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
