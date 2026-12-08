import { ChangeEvent, FormEvent, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  FileUp,
  Landmark,
  Link2,
  Plus,
  Search,
} from "lucide-react";
import { all, api } from "../api";
import { labelOf } from "../labels";
import SearchableEntitySelect from '../components/SearchableEntitySelect'
type Line = {
  id: number;
  transaction_date: string;
  value_date: string | null;
  description: string;
  counterparty: string;
  bank_reference: string;
  amount: string;
  matched: boolean;
};
type Statement = {
  id: number;
  reference: string;
  bank_name: string;
  account_name: string;
  currency: string;
  period_start: string;
  period_end: string;
  opening_balance: string;
  closing_balance: string;
  status: string;
  matched_count: number;
  lines: Line[];
};
type Customer = { id: number; code: string; name: string };
type Invoice = {
  id: number;
  number: string;
  customer: number;
  customer_name: string;
  outstanding_amount: string;
  currency: string;
};
type Receipt = {
  id: number;
  number: string;
  customer: number;
  customer_name: string;
  amount: string;
  currency: string;
};
type Match = {
  id: number;
  statement_line: number;
  invoice: number | null;
  receipt: number | null;
  customer: number | null;
  amount: string;
  invoice_amount: string;
  exchange_rate: string;
  fee_amount: string;
  tolerance_amount: string;
  rate_source: string;
  status: string;
  note: string;
};
const initial = {
  reference: "",
  bank_name: "",
  account_name: "",
  currency: "EUR",
  period_start: "",
  period_end: "",
  opening_balance: "0",
  closing_balance: "0",
};
const splitCsvRow = (row: string, delimiter: string) => {
  const cells: string[] = [];
  let value = "",
    quoted = false;
  for (let i = 0; i < row.length; i++) {
    const char = row[i];
    if (char === '"') {
      if (quoted && row[i + 1] === '"') {
        value += '"';
        i++;
      } else quoted = !quoted;
    } else if (char === delimiter && !quoted) {
      cells.push(value.trim());
      value = "";
    } else value += char;
  }
  cells.push(value.trim());
  return cells;
};
const parseCsv = (text: string) => {
  const rows = text
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  const delimiter =
    (rows[0]?.match(/;/g)?.length || 0) > (rows[0]?.match(/,/g)?.length || 0)
      ? ";"
      : ",";
  return rows
    .slice(1)
    .map((row) => {
      const cells = splitCsvRow(row, delimiter);
      return {
        transaction_date: cells[0],
        value_date: cells[1] || null,
        description: cells[2] || "",
        counterparty: cells[3] || "",
        bank_reference: cells[4] || "",
        amount: (cells[5] || "0").replace(",", "."),
      };
    })
    .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.transaction_date));
};
export default function BankReconciliationPage({ token }: { token: string }) {
  const [rows, setRows] = useState<Statement[]>([]),
    [customers, setCustomers] = useState<Customer[]>([]),
    [invoices, setInvoices] = useState<Invoice[]>([]),
    [receipts, setReceipts] = useState<Receipt[]>([]),
    [matches, setMatches] = useState<Match[]>([]),
    [selected, setSelected] = useState<number | null>(null),
    [form, setForm] = useState(initial),
    [showCreate, setShowCreate] = useState(false),
    [importLines, setImportLines] = useState<Omit<Line, "id" | "matched">[]>(
      [],
    ),
    [matchLine, setMatchLine] = useState<Line | null>(null),
    [match, setMatch] = useState({
      customer: "",
      invoice: "",
      receipt: "",
      amount: "",
      invoice_amount: "",
      exchange_rate: "1",
      fee_amount: "0",
      tolerance_amount: "0",
      rate_source: "",
      note: "",
    }),
    [query, setQuery] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const load = async () => {
    try {
      const [s, c, i, r, m] = await Promise.all([
        all<Statement>("/bank-statements/", token),
        all<Customer>("/customers/", token),
        all<Invoice>("/sales-invoices/", token),
        all<Receipt>("/payment-receipts/", token),
        all<Match>("/reconciliation-matches/", token),
      ]);
      setRows(s);
      setCustomers(c);
      setInvoices(i);
      setReceipts(r);
      setMatches(m);
      setSelected((current) =>
        current && s.some((x) => x.id === current)
          ? current
          : (s[0]?.id ?? null),
      );
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    }
  };
  useEffect(() => {
    void load();
  }, [token]);
  const current = rows.find((x) => x.id === selected) || null;
  const visibleLines = useMemo(
    () =>
      current?.lines.filter((x) =>
        `${x.description} ${x.counterparty} ${x.bank_reference}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      ) || [],
    [current, query],
  );
  const pickFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const parsed = parseCsv(await file.text());
    setImportLines(parsed);
    if (!parsed.length)
      setError(
        "未识别到流水。CSV 列顺序应为：交易日期,入账日期,摘要,对方,银行参考号,金额",
      );
  };
  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const created = await api<Statement>("/bank-statements/", token, {
        method: "POST",
        body: JSON.stringify({ ...form, lines: importLines }),
      });
      setForm(initial);
      setImportLines([]);
      setShowCreate(false);
      setNotice(
        `对账单 ${created.reference} 已导入，共 ${created.lines.length} 条流水`,
      );
      await load();
      setSelected(created.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建失败");
    }
  };
  const openMatch = (line: Line) => {
    setMatchLine(line);
    setMatch({
      customer: "",
      invoice: "",
      receipt: "",
      amount: String(Math.abs(Number(line.amount))),
      invoice_amount: "",
      exchange_rate: "1",
      fee_amount: "0",
      tolerance_amount: "0",
      rate_source: "",
      note: "",
    });
  };
  const saveMatch = async (e: FormEvent) => {
    e.preventDefault();
    if (!matchLine) return;
    try {
      await api("/reconciliation-matches/", token, {
        method: "POST",
        body: JSON.stringify({
          statement_line: matchLine.id,
          customer: match.customer || null,
          invoice: match.invoice || null,
          receipt: match.receipt || null,
          amount: match.amount,
          invoice_amount: match.invoice_amount || "0",
          exchange_rate: match.exchange_rate,
          fee_amount: match.fee_amount,
          tolerance_amount: match.tolerance_amount,
          rate_source: match.rate_source,
          note: match.note,
        }),
      });
      setNotice("已保存候选匹配，财务确认后才会生成回款并入账。");
      setMatchLine(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "匹配失败");
    }
  };
  const autoMatch = async () => {
    if (!current) return;
    try {
      const result = await api<{
        matched: number[];
        ambiguous_lines: number[];
      }>(`/bank-statements/${current.id}/auto-match/`, token, {
        method: "POST",
        body: "{}",
      });
      setNotice(
        `生成 ${result.matched.length} 条候选；${result.ambiguous_lines.length} 条存在歧义需手工处理。`,
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "自动匹配失败");
    }
  };
  const reviewMatch = async (item: Match, action: "confirm" | "reject") => {
    try {
      await api(`/reconciliation-matches/${item.id}/${action}/`, token, {
        method: "POST",
        body: JSON.stringify(
          action === "reject" ? { note: "人工拒绝候选" } : {},
        ),
      });
      setNotice(
        action === "confirm" ? "匹配已确认并完成入账。" : "候选匹配已拒绝。",
      );
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "复核失败");
    }
  };
  const totalLines = rows.reduce((n, x) => n + x.lines.length, 0),
    matched = rows.reduce((n, x) => n + x.matched_count, 0);
  return (
    <section className="workbench-page bank-workbench">
      <div className="panel-head">
        <div>
          <span className="eyebrow">财务执行</span>
          <h2>银行对账工作台</h2>
          <p>
            导入银行流水，将每笔收支匹配到客户、回款或销售发票，并持续追踪未匹配项目。
          </p>
        </div>
        <button className="primary" onClick={() => setShowCreate(!showCreate)}>
          <Plus size={16} />
          导入对账单
        </button>
      </div>
      {notice && <div className="notice">{notice}</div>}
      {error && <div className="error">{error}</div>}
      <div className="mini-metrics">
        <article>
          <Landmark />
          <span>
            对账单<strong>{rows.length}</strong>
          </span>
        </article>
        <article>
          <CheckCircle2 />
          <span>
            已匹配流水<strong>{matched}</strong>
          </span>
        </article>
        <article>
          <Link2 />
          <span>
            待匹配流水<strong>{totalLines - matched}</strong>
          </span>
        </article>
      </div>
      {showCreate && (
        <form className="panel bank-import" onSubmit={create}>
          <div className="form-grid">
            <label>
              对账单号
              <input
                required
                value={form.reference}
                onChange={(e) =>
                  setForm({ ...form, reference: e.target.value })
                }
              />
            </label>
            <label>
              银行
              <input
                required
                value={form.bank_name}
                onChange={(e) =>
                  setForm({ ...form, bank_name: e.target.value })
                }
              />
            </label>
            <label>
              账户
              <input
                value={form.account_name}
                onChange={(e) =>
                  setForm({ ...form, account_name: e.target.value })
                }
              />
            </label>
            <label>
              币种
              <select
                value={form.currency}
                onChange={(e) => setForm({ ...form, currency: e.target.value })}
              >
                <option>EUR</option>
                <option>USD</option>
              </select>
            </label>
            <label>
              开始日期
              <input
                required
                type="date"
                value={form.period_start}
                onChange={(e) =>
                  setForm({ ...form, period_start: e.target.value })
                }
              />
            </label>
            <label>
              结束日期
              <input
                required
                type="date"
                value={form.period_end}
                onChange={(e) =>
                  setForm({ ...form, period_end: e.target.value })
                }
              />
            </label>
            <label>
              期初余额
              <input
                type="number"
                step="0.01"
                value={form.opening_balance}
                onChange={(e) =>
                  setForm({ ...form, opening_balance: e.target.value })
                }
              />
            </label>
            <label>
              期末余额
              <input
                type="number"
                step="0.01"
                value={form.closing_balance}
                onChange={(e) =>
                  setForm({ ...form, closing_balance: e.target.value })
                }
              />
            </label>
          </div>
          <label className="file-drop">
            <FileUp />
            <span>
              <b>选择 CSV 银行流水</b>
              <small>
                列顺序：交易日期、入账日期、摘要、对方、银行参考号、金额
              </small>
            </span>
            <input
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => void pickFile(e)}
            />
          </label>
          <footer>
            <span>已识别 {importLines.length} 条流水</span>
            <button className="primary">创建并导入</button>
          </footer>
        </form>
      )}
      <div className="bank-layout">
        <aside className="panel bank-list">
          {rows.map((x) => (
            <button
              className={selected === x.id ? "active" : ""}
              key={x.id}
              onClick={() => setSelected(x.id)}
            >
              <b>{x.reference}</b>
              <span>
                {x.bank_name} · {x.currency}
              </span>
              <small>
                {x.period_start} 至 {x.period_end}
              </small>
              <em>
                {x.matched_count}/{x.lines.length} 已匹配
              </em>
            </button>
          ))}
          {!rows.length && <div className="empty compact">暂无银行对账单</div>}
        </aside>
        <main className="panel bank-detail">
          {current ? (
            <>
              <header>
                <div>
                  <span className="status">{labelOf(current.status)}</span>
                  <h3>{current.reference}</h3>
                  <p>
                    {current.bank_name} · {current.account_name || "未填写账户"}
                  </p>
                </div>
                <div>
                  <small>期末余额</small>
                  <strong>
                    {Number(current.closing_balance).toLocaleString()}{" "}
                    {current.currency}
                  </strong>
                </div>
              </header>
              <div className="workbench-toolbar">
                <label className="search-box">
                  <Search size={15} />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索摘要、对方或银行参考号"
                  />
                </label>
                <button onClick={() => void autoMatch()}>自动生成候选</button>
                <span>
                  {current.matched_count}/{current.lines.length} 已入账
                </span>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>交易日期</th>
                      <th>摘要/对方</th>
                      <th>参考号</th>
                      <th>金额</th>
                      <th>状态</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleLines.map((x) => {
                      const candidate = matches.find(
                        (m) =>
                          m.statement_line === x.id && m.status === "suggested",
                      );
                      return (
                        <tr key={x.id}>
                          <td>{x.transaction_date}</td>
                          <td>
                            <b>{x.description}</b>
                            <br />
                            <small>{x.counterparty || "--"}</small>
                          </td>
                          <td>{x.bank_reference || "--"}</td>
                          <td
                            className={
                              Number(x.amount) < 0 ? "negative" : "positive"
                            }
                          >
                            {Number(x.amount).toLocaleString()}{" "}
                            {current.currency}
                          </td>
                          <td>
                            <span
                              className={`status ${x.matched ? "success" : ""}`}
                            >
                              {x.matched
                                ? "已入账"
                                : candidate
                                  ? "待复核"
                                  : "待匹配"}
                            </span>
                          </td>
                          <td>
                            {candidate ? (
                              <>
                                <button
                                  onClick={() =>
                                    void reviewMatch(candidate, "confirm")
                                  }
                                >
                                  确认入账
                                </button>
                                <button
                                  onClick={() =>
                                    void reviewMatch(candidate, "reject")
                                  }
                                >
                                  拒绝
                                </button>
                              </>
                            ) : (
                              !x.matched && (
                                <button onClick={() => openMatch(x)}>
                                  <Link2 size={14} />
                                  匹配
                                </button>
                              )
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    {!visibleLines.length && (
                      <tr>
                        <td colSpan={6}>
                          <div className="empty compact">暂无流水</div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="empty">请选择对账单</div>
          )}
        </main>
      </div>
      {matchLine && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={saveMatch}>
            <header>
              <div>
                <span className="eyebrow">手工匹配</span>
                <h3>{matchLine.description}</h3>
                <p>
                  {matchLine.transaction_date} · {matchLine.amount}
                </p>
              </div>
              <button type="button" onClick={() => setMatchLine(null)}>
                ×
              </button>
            </header>
            <label>
              客户
              <SearchableEntitySelect value={match.customer} onChange={(value) => setMatch({ ...match, customer: value, invoice: '', receipt: '' })} options={customers.map((x) => ({ value: x.id, label: `${x.code} · ${x.name}` }))} placeholder="不关联客户" searchPlaceholder="搜索客户编码或名称"/>
            </label>
            <label>
              销售发票
              <SearchableEntitySelect value={match.invoice} onChange={(value) => setMatch({ ...match, invoice: value })} options={invoices.filter((x) => !match.customer || x.customer === Number(match.customer)).map((x) => ({ value: x.id, label: x.number, description: `未结 ${x.outstanding_amount} ${x.currency}` }))} placeholder="不关联发票" searchPlaceholder="搜索发票号或金额"/>
            </label>
            <label>
              回款记录
              <SearchableEntitySelect value={match.receipt} onChange={(value) => setMatch({ ...match, receipt: value })} options={receipts.filter((x) => !match.customer || x.customer === Number(match.customer)).map((x) => ({ value: x.id, label: x.number, description: `${x.amount} ${x.currency}` }))} placeholder="不关联回款" searchPlaceholder="搜索回款单号或金额"/>
            </label>
            <label>
              匹配金额
              <input
                required
                type="number"
                min="0.01"
                step="0.01"
                value={match.amount}
                onChange={(e) => setMatch({ ...match, amount: e.target.value })}
              />
            </label>
            {match.invoice &&
              (() => {
                const invoice = invoices.find(
                  (x) => x.id === Number(match.invoice),
                );
                const crossCurrency = Boolean(
                  invoice && current && invoice.currency !== current.currency,
                );
                return (
                  <>
                    <label>
                      发票核销金额（{invoice?.currency || "-"}）
                      <input
                        required
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={match.invoice_amount}
                        onChange={(e) =>
                          setMatch({ ...match, invoice_amount: e.target.value })
                        }
                        placeholder={
                          crossCurrency ? "输入发票币种金额" : match.amount
                        }
                      />
                    </label>
                    <label>
                      对账汇率（发票币种/银行币种）
                      <input
                        required
                        type="number"
                        min="0.00000001"
                        step="0.00000001"
                        value={match.exchange_rate}
                        onChange={(e) =>
                          setMatch({ ...match, exchange_rate: e.target.value })
                        }
                      />
                    </label>
                    <label>
                      汇率来源 {crossCurrency && "（必填）"}
                      <input
                        required={crossCurrency}
                        value={match.rate_source}
                        onChange={(e) =>
                          setMatch({ ...match, rate_source: e.target.value })
                        }
                        placeholder="ECB / 银行成交回单 / 人工审批"
                      />
                    </label>
                  </>
                );
              })()}
            <label>
              银行手续费（{current?.currency || "-"}）
              <input
                type="number"
                min="0"
                step="0.01"
                value={match.fee_amount}
                onChange={(e) =>
                  setMatch({ ...match, fee_amount: e.target.value })
                }
              />
            </label>
            <label>
              差额核销（发票币种，最多 ±5）
              <input
                type="number"
                min="-5"
                max="5"
                step="0.01"
                value={match.tolerance_amount}
                onChange={(e) =>
                  setMatch({ ...match, tolerance_amount: e.target.value })
                }
              />
            </label>
            <label>
              对账备注
              <textarea
                rows={3}
                value={match.note}
                onChange={(e) => setMatch({ ...match, note: e.target.value })}
              />
            </label>
            <footer>
              <button type="button" onClick={() => setMatchLine(null)}>
                取消
              </button>
              <button className="primary">确认匹配</button>
            </footer>
          </form>
        </div>
      )}
    </section>
  );
}
