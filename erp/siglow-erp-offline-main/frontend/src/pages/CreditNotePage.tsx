import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Download, RefreshCcw, Send } from "lucide-react";
import { api, Page } from "../api";
import Notice from "../components/Notice";
import EmailActionButton from "../components/EmailActionButton";

type CreditNote = {
  id: number;
  number: string;
  customer_name: string;
  invoice_number: string;
  return_number: string;
  issue_date: string;
  currency: string;
  status: string;
  status_label: string;
  sdi_status: string;
  sdi_status_label: string;
  sdi_last_error: string;
  subtotal: string;
  vat_total: string;
  total: string;
  applied_amount: string;
  refunded_amount: string;
  available_amount: string;
  reason: string;
};
const money = (value: string, currency: string) =>
  new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency: currency || "EUR",
  }).format(Number(value || 0));

export default function CreditNotePage({ token }: { token: string }) {
  const [rows, setRows] = useState<CreditNote[]>([]),
    [search, setSearch] = useState(""),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const load = () =>
    api<Page<CreditNote>>("/credit-notes/", token)
      .then((r) => setRows(r.results))
      .catch((e) => setError(e.message));
  useEffect(() => {
    void load();
  }, [token]);
  const visible = useMemo(
    () =>
      rows.filter((x) =>
        `${x.number} ${x.customer_name} ${x.invoice_number} ${x.return_number}`
          .toLowerCase()
          .includes(search.toLowerCase()),
      ),
    [rows, search],
  );
  const totalsByCurrency = useMemo(() => {
    const result: Record<
      string,
      { total: number; applied: number; available: number }
    > = {};
    rows.forEach((item) => {
      const value = result[item.currency] || {
        total: 0,
        applied: 0,
        available: 0,
      };
      value.total += Number(item.total);
      value.applied += Number(item.applied_amount);
      value.available += Number(item.available_amount);
      result[item.currency] = value;
    });
    return result;
  }, [rows]);
  const groupedMoney = (field: "total" | "applied" | "available") =>
    Object.entries(totalsByCurrency)
      .map(([currency, values]) => money(String(values[field]), currency))
      .join(" · ") || "—";
  async function issue(item: CreditNote) {
    setBusy(true);
    setError("");
    try {
      await api(`/credit-notes/${item.id}/issue/`, token, {
        method: "POST",
        body: "{}",
      });
      setNotice("贷项通知单已开具；可抵扣部分已自动冲减原发票应收。");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function download(
    item: CreditNote,
    kind: "pdf" | "fatturapa-xml" = "pdf",
  ) {
    const response = await fetch(
      `/api/v1/credit-notes/${item.id}/download-${kind}/`,
      { headers: { Authorization: `Token ${token}` } },
    );
    if (!response.ok) {
      setError(await response.text());
      return;
    }
    const blob = await response.blob(),
      url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = `${item.number}.${kind === "fatturapa-xml" ? "xml" : "pdf"}`;
    a.click();
    URL.revokeObjectURL(url);
  }
  async function prepareSdi(item: CreditNote) {
    setBusy(true);
    setError("");
    try {
      await api(`/credit-notes/${item.id}/prepare-sdi/`, token, {
        method: "POST",
        body: "{}",
      });
      setNotice(
        "已生成 SDI 待发送任务；只有收到外部回执后才会更新为送达或拒收。",
      );
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel commercial-workbench">
      <div className="commercial-top">
        <div>
          <span className="eyebrow">贷项管理</span>
          <h2>贷项通知单</h2>
          <p>
            贷项单来源于已收货销售退货；确认后冲减原发票应收，剩余余额可用于退款。
          </p>
        </div>
        <button onClick={() => void load()}>
          <RefreshCcw size={16} />
          刷新
        </button>
      </div>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <div className="commercial-metrics">
        <div>
          <span>贷项单</span>
          <strong>{rows.length}</strong>
          <small>全部记录</small>
        </div>
        <div>
          <span>贷项总额</span>
          <strong>{groupedMoney("total")}</strong>
          <small>按原币分别汇总</small>
        </div>
        <div>
          <span>已抵扣</span>
          <strong>{groupedMoney("applied")}</strong>
          <small>冲减发票应收</small>
        </div>
        <div>
          <span>待处理余额</span>
          <strong>{groupedMoney("available")}</strong>
          <small>可退款或后续处理</small>
        </div>
      </div>
      <div className="commercial-toolbar">
        <input
          placeholder="搜索贷项单、客户、发票或退货单"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>贷项单</th>
              <th>客户</th>
              <th>原发票 / 退货</th>
              <th>日期</th>
              <th>未税</th>
              <th>VAT</th>
              <th>总额</th>
              <th>已抵扣</th>
              <th>待处理</th>
              <th>状态</th>
              <th>SDI</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((x) => (
              <tr key={x.id}>
                <td>
                  <b>{x.number}</b>
                  <small>{x.reason}</small>
                </td>
                <td>{x.customer_name}</td>
                <td>
                  {x.invoice_number}
                  <small>{x.return_number}</small>
                </td>
                <td>{x.issue_date}</td>
                <td>{money(x.subtotal, x.currency)}</td>
                <td>{money(x.vat_total, x.currency)}</td>
                <td>
                  <b>{money(x.total, x.currency)}</b>
                </td>
                <td>{money(x.applied_amount, x.currency)}</td>
                <td>{money(x.available_amount, x.currency)}</td>
                <td>
                  <span className="pill">{x.status_label}</span>
                </td>
                <td>
                  <span className={`pill sdi-${x.sdi_status}`}>
                    {x.sdi_status_label}
                  </span>
                  {x.sdi_last_error && <small>{x.sdi_last_error}</small>}
                </td>
                <td>
                  <div className="actions">
                    {x.status === "draft" && (
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() => void issue(x)}
                      >
                        <CheckCircle2 size={14} />
                        确认开具
                      </button>
                    )}
                    {x.status !== "draft" && x.status !== "cancelled" && (
                      <button
                        disabled={busy}
                        onClick={() => void prepareSdi(x)}
                      >
                        <Send size={14} />
                        准备 SDI
                      </button>
                    )}
                    <button onClick={() => void download(x, "pdf")}>
                      <Download size={14} />
                      PDF
                    </button>
                    {x.status !== "draft" && x.status !== "cancelled" && (
                      <button onClick={() => void download(x, "fatturapa-xml")}>
                        <Download size={14} />
                        FatturaPA XML
                      </button>
                    )}
                    <EmailActionButton
                      token={token}
                      context={{
                        entityType: "credit_note",
                        entityId: x.id,
                        documentNumber: x.number,
                        customerName: x.customer_name,
                        subject: `Credit Note ${x.number}`,
                        attachments: [
                          { label: `${x.number}.pdf`, kind: "credit_note_pdf" },
                        ],
                      }}
                    />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!visible.length && <div className="empty">暂无贷项通知单</div>}
      </div>
    </section>
  );
}
