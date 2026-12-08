import { FormEvent, useEffect, useState } from "react";
import { BookOpenCheck, Plus, RefreshCw, RotateCcw } from "lucide-react";
import { all, api } from "../api";
import Notice from "../components/Notice";
import { dialog } from '../dialog'

type Account = { id: number; code: string; name: string; account_type: string };
type Line = {
  id: number;
  account_code: string;
  account_name: string;
  debit: string;
  credit: string;
};
type Entry = {
  id: number;
  number: string;
  entry_date: string;
  description: string;
  currency: string;
  status: string;
  total_debit: string;
  total_credit: string;
  lines: Line[];
};
type ReportRow = {
  account__code: string;
  account__name: string;
  account__account_type: string;
  debit: string;
  credit: string;
  balance?: string;
};
type Trial = { rows: ReportRow[] };
type ReportKind =
  "trial-balance" | "profit-loss" | "balance-sheet" | "cash-flow";
type ReportData = Trial & {
  revenue?: string;
  expense?: string;
  profit?: string;
  operating?: string;
  investing?: string;
  financing?: string;
  net_change?: string;
};
export default function GeneralLedgerPage({ token }: { token: string }) {
  const today = new Date().toISOString().slice(0, 10),
    month = `${today.slice(0, 8)}01`;
  const [accounts, setAccounts] = useState<Account[]>([]),
    [entries, setEntries] = useState<Entry[]>([]),
    [reportKind, setReportKind] = useState<ReportKind>("trial-balance"),
    [reportData, setReportData] = useState<ReportData | null>(null),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [show, setShow] = useState(false);
  const [dates, setDates] = useState({ start: month, end: today });
  const [form, setForm] = useState({
    number: `JE-${today.replaceAll("-", "")}-`,
    entry_date: today,
    description: "",
    debit_account: "",
    credit_account: "",
    amount: "",
    currency: "EUR",
    exchange_rate_to_eur: "1",
  });
  const load = () =>
    Promise.all([
      all<Account>("/chart-of-accounts/?page_size=500", token).then(
        setAccounts,
      ),
      all<Entry>("/journal-entries/?page_size=200", token).then(setEntries),
    ]).catch((e) => setError(e.message));
  useEffect(() => {
    void load();
  }, [token]);
  async function create(e: FormEvent) {
    e.preventDefault();
    try {
      await api("/journal-entries/", token, {
        method: "POST",
        body: JSON.stringify({
          number: form.number,
          entry_date: form.entry_date,
          description: form.description,
          currency: form.currency,
          exchange_rate_to_eur: form.exchange_rate_to_eur,
          lines: [
            {
              account: Number(form.debit_account),
              debit: form.amount,
              credit: "0",
            },
            {
              account: Number(form.credit_account),
              debit: "0",
              credit: form.amount,
            },
          ],
        }),
      });
      setShow(false);
      setNotice("凭证草稿已保存，复核后再过账。");
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function postEntry(id: number) {
    try {
      await api(`/journal-entries/${id}/post/`, token, {
        method: "POST",
        body: "{}",
      });
      setNotice("凭证已过账并锁定。");
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function reverse(id: number) {
    const reason = await dialog.prompt("请输入冲销原因");
    if (!reason) return;
    try {
      await api(`/journal-entries/${id}/reverse/`, token, {
        method: "POST",
        body: JSON.stringify({ reason, entry_date: today }),
      });
      setNotice("已生成反向凭证，原凭证标记为已冲销。");
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function report() {
    try {
      const query =
        reportKind === "balance-sheet"
          ? `end=${dates.end}`
          : `start=${dates.start}&end=${dates.end}`;
      setReportData(
        await api(`/general-ledger-reports/${reportKind}/?${query}`, token),
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <section className="workflow-page">
      <header className="workflow-hero">
        <div>
          <span>GENERAL LEDGER</span>
          <h2>总账与财务报表</h2>
          <p>
            维护会计科目与双边凭证；已过账凭证不可编辑，只能生成反向凭证冲销。报表金额统一按入账汇率折算为
            EUR。
          </p>
        </div>
        <div className="actions">
          <button onClick={() => void load()}>
            <RefreshCw size={16} />
            刷新
          </button>
          <button className="primary" onClick={() => setShow(true)}>
            <Plus size={16} />
            新建凭证
          </button>
        </div>
      </header>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <div className="panel">
        <div className="panel-head">
          <h3>
            <BookOpenCheck size={18} />
            财务报表
          </h3>
          <div className="actions">
            <select
              value={reportKind}
              onChange={(e) => {
                setReportKind(e.target.value as ReportKind);
                setReportData(null);
              }}
            >
              <option value="trial-balance">试算平衡</option>
              <option value="profit-loss">利润表</option>
              <option value="balance-sheet">资产负债表</option>
              <option value="cash-flow">现金流量表</option>
            </select>
            <input
              type="date"
              aria-label="财务报表开始日期"
              title="财务报表开始日期"
              value={dates.start}
              onChange={(e) => setDates({ ...dates, start: e.target.value })}
            />
            <input
              type="date"
              aria-label="财务报表结束日期"
              title="财务报表结束日期"
              value={dates.end}
              onChange={(e) => setDates({ ...dates, end: e.target.value })}
            />
            <button onClick={() => void report()}>计算</button>
          </div>
        </div>
        {reportData && (
          <>
            {(reportKind === "profit-loss" || reportKind === "cash-flow") && (
              <div className="commercial-metrics">
                {reportKind === "profit-loss" ? (
                  <>
                    <div>
                      <span>收入</span>
                      <strong>{reportData.revenue} EUR</strong>
                    </div>
                    <div>
                      <span>费用</span>
                      <strong>{reportData.expense} EUR</strong>
                    </div>
                    <div>
                      <span>本期利润</span>
                      <strong>{reportData.profit} EUR</strong>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <span>经营活动</span>
                      <strong>{reportData.operating} EUR</strong>
                    </div>
                    <div>
                      <span>投资活动</span>
                      <strong>{reportData.investing} EUR</strong>
                    </div>
                    <div>
                      <span>融资活动</span>
                      <strong>{reportData.financing} EUR</strong>
                    </div>
                    <div>
                      <span>现金净变动</span>
                      <strong>{reportData.net_change} EUR</strong>
                    </div>
                  </>
                )}
              </div>
            )}
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>科目</th>
                    <th>类型</th>
                    <th>借方</th>
                    <th>贷方</th>
                    <th>余额</th>
                  </tr>
                </thead>
                <tbody>
                  {reportData.rows.map((row) => (
                    <tr key={row["account__code"]}>
                      <td>
                        {row["account__code"]} · {row["account__name"]}
                      </td>
                      <td>{row["account__account_type"]}</td>
                      <td>{row.debit}</td>
                      <td>{row.credit}</td>
                      <td>{row.balance}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
      <div className="workflow-table">
        <table>
          <thead>
            <tr>
              <th>凭证号</th>
              <th>日期</th>
              <th>摘要</th>
              <th>币种</th>
              <th>借/贷</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((row) => (
              <tr key={row.id}>
                <td>
                  <b>{row.number}</b>
                </td>
                <td>{row.entry_date}</td>
                <td>{row.description}</td>
                <td>{row.currency}</td>
                <td>
                  {row.total_debit} / {row.total_credit}
                </td>
                <td>{row.status}</td>
                <td>
                  {row.status === "draft" ? (
                    <button onClick={() => void postEntry(row.id)}>过账</button>
                  ) : row.status === "posted" ? (
                    <button onClick={() => void reverse(row.id)}>
                      <RotateCcw size={14} />
                      冲销
                    </button>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {show && (
        <div className="modal-layer">
          <form className="modal-card workflow-form" onSubmit={create}>
            <header>
              <h3>新建双边凭证</h3>
              <button type="button" onClick={() => setShow(false)}>
                关闭
              </button>
            </header>
            <div className="form-grid">
              <label>
                凭证号
                <input
                  required
                  value={form.number}
                  onChange={(e) => setForm({ ...form, number: e.target.value })}
                />
              </label>
              <label>
                日期
                <input
                  required
                  type="date"
                  value={form.entry_date}
                  onChange={(e) =>
                    setForm({ ...form, entry_date: e.target.value })
                  }
                />
              </label>
              <label className="wide-field">
                摘要
                <input
                  required
                  value={form.description}
                  onChange={(e) =>
                    setForm({ ...form, description: e.target.value })
                  }
                />
              </label>
              <label>
                借方科目
                <select
                  required
                  value={form.debit_account}
                  onChange={(e) =>
                    setForm({ ...form, debit_account: e.target.value })
                  }
                >
                  <option value="">请选择</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                贷方科目
                <select
                  required
                  value={form.credit_account}
                  onChange={(e) =>
                    setForm({ ...form, credit_account: e.target.value })
                  }
                >
                  <option value="">请选择</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                金额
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
                兑 EUR 入账汇率
                <input
                  required
                  type="number"
                  min="0.000001"
                  step="0.000001"
                  value={form.exchange_rate_to_eur}
                  onChange={(e) =>
                    setForm({ ...form, exchange_rate_to_eur: e.target.value })
                  }
                />
              </label>
            </div>
            <footer>
              <button className="primary">保存草稿</button>
            </footer>
          </form>
        </div>
      )}
    </section>
  );
}
