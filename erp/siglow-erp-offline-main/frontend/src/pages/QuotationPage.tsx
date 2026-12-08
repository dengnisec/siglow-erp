import { FormEvent, useEffect, useMemo, useState } from "react";
import { useLayoutEffect, useRef } from "react";
import {
  CheckCircle2,
  Clock3,
  Download,
  Eye,
  FilePlus2,
  FileText,
  History,
  RefreshCcw,
  Search,
  Send,
  ShoppingCart,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import AuthenticatedProductImage from "../components/AuthenticatedProductImage";
import EmailActionButton from "../components/EmailActionButton";
import Notice from "../components/Notice";
import {
  GeneratedDocuments,
  loadAll,
  Quotation,
  QuoteFollowUp,
  QuoteSummary,
  quoteMoney,
  quoteQty,
  today,
} from "../quotation";
import { dialog } from "../dialog";

type HistoryEntry = {
  id: number;
  action: string;
  occurred_at: string;
  actor: string;
};
type Tab = "preview" | "lines" | "terms" | "followup" | "documents" | "history";
const actionLabels: Record<string, string> = {
  "sales.quotation.created": "创建报价",
  "sales.quotation.transitioned": "状态更新",
  "sales.quotation.approved": "批准报价",
  "sales.quotation.revised": "创建新版本",
  "sales.quotation.follow_up_added": "新增跟进",
  "sales.quotation.pdf_downloaded": "下载 PDF",
  "sales.quotation.contract_generated": "生成合同",
  "sales.quotation.commercial_invoice_generated": "生成商业发票",
  "sales.quotation.packing_list_generated": "生成装箱单",
};
const freshSummary: QuoteSummary = {
  draft: 0,
  pending_approval: 0,
  awaiting_customer: 0,
  expiring: 0,
  accepted_not_converted: 0,
  active_value: "0",
};
const numberFor = (prefix: string) =>
  `${prefix}-${today().replaceAll("-", "")}-`;
const PREVIEW: Record<string, Record<string, string>> = {
  it: {
    title: "OFFERTA COMMERCIALE",
    customer: "CLIENTE",
    trade: "INFORMAZIONI COMMERCIALI",
    contact: "Referente",
    email: "Email",
    valid: "Valida fino al",
    product: "Prodotto",
    qty: "Quantità",
    price: "Prezzo unitario",
    amount: "Importo",
    subtotal: "Imponibile",
    vat: "IVA",
    total: "TOTALE OFFERTA",
    payment: "Pagamento",
    delivery: "Consegna",
    prepared: "Preparato da SIGLOW",
    accepted: "Accettato dal cliente",
    pending: "Da definire",
  },
  en: {
    title: "COMMERCIAL QUOTATION",
    customer: "CUSTOMER",
    trade: "TRADE INFORMATION",
    contact: "Contact",
    email: "Email",
    valid: "Valid until",
    product: "Product",
    qty: "Quantity",
    price: "Unit price",
    amount: "Amount",
    subtotal: "Subtotal",
    vat: "VAT",
    total: "QUOTATION TOTAL",
    payment: "Payment",
    delivery: "Delivery",
    prepared: "Prepared by SIGLOW",
    accepted: "Accepted by Customer",
    pending: "To be confirmed",
  },
  zh: {
    title: "正式报价单",
    customer: "客户",
    trade: "贸易信息",
    contact: "联系人",
    email: "邮箱",
    valid: "有效期至",
    product: "产品",
    qty: "数量",
    price: "单价",
    amount: "金额",
    subtotal: "未税金额",
    vat: "VAT",
    total: "报价合计",
    payment: "付款条件",
    delivery: "交付条件",
    prepared: "SIGLOW 签字",
    accepted: "客户确认签字",
    pending: "待填写",
  },
};

function QuotePreview({ quote, token }: { quote: Quotation; token: string }) {
  const t = PREVIEW[quote.language] || PREVIEW.en;
  return (
    <div className="quote-document-preview">
      <div className="preview-brand">
        <span>
          SIGLOW<small>WHOLESALE ERP</small>
        </span>
        <b>{quote.issue_date}</b>
      </div>
      <h2>{t.title}</h2>
      <p>{quote.document_number}</p>
      <div className="preview-rule" />
      <div className="preview-parties">
        <div>
          <small>{t.customer}</small>
          <b>{quote.customer_name_snapshot || quote.customer_name}</b>
          <span>
            {t.contact}: {quote.contact_name || t.pending}
            <br />
            {t.email}: {quote.contact_email || t.pending}
          </span>
        </div>
        <div>
          <small>{t.trade}</small>
          <b>{quote.incoterm || t.pending}</b>
          <span>
            {quote.currency} · {t.valid} {quote.valid_until || t.pending}
          </span>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th>{t.product}</th>
            <th>{t.qty}</th>
            <th>{t.price}</th>
            <th>{t.amount}</th>
          </tr>
        </thead>
        <tbody>
          {quote.lines.map((line, index) => (
            <tr key={line.id ?? index}>
              <td>
                <div className="preview-product">
                  <AuthenticatedProductImage
                    url={line.product_image}
                    token={token}
                    alt={line.sku}
                  />
                  <span>
                    <b>{line.product_name || line.description}</b>
                    <small>{line.sku}</small>
                  </span>
                </div>
              </td>
              <td>{quoteQty(line.quantity)}</td>
              <td>{quoteMoney(line.unit_price, quote.currency)}</td>
              <td>
                {quoteMoney(
                  line.net_total ||
                    Number(line.quantity) *
                      Number(line.unit_price) *
                      (1 - Number(line.discount_percent) / 100),
                  quote.currency,
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="preview-total">
        <span>
          {t.subtotal} {quoteMoney(quote.subtotal, quote.currency)}
        </span>
        <span>
          {t.vat} {quoteMoney(quote.vat_total, quote.currency)}
        </span>
        <b>
          {t.total} {quoteMoney(quote.total, quote.currency)}
        </b>
      </div>
      <div className="preview-terms">
        <p>
          <b>{t.payment}: </b>
          {quote.payment_terms || t.pending}
        </p>
        <p>
          <b>{t.delivery}: </b>
          {quote.delivery_terms || t.pending}
        </p>
      </div>
      <div className="preview-sign">
        <span>{t.prepared}</span>
        <span>{t.accepted}</span>
      </div>
    </div>
  );
}

export default function QuotationPage({
  token,
  onOpenOrders,
  onOpenEditor,
  onNavigate,
}: {
  token: string;
  onOpenOrders: () => void;
  onOpenEditor: (id: number | null) => void;
  onNavigate: (id: string) => void;
}) {
  const [quotes, setQuotes] = useState<Quotation[]>([]),
    [summary, setSummary] = useState<QuoteSummary>(freshSummary);
  const [selectedId, setSelectedId] = useState<number | null>(null),
    [search, setSearch] = useState(""),
    [status, setStatus] = useState("all"),
    [tab, setTab] = useState<Tab>("preview");
  const [followups, setFollowups] = useState<QuoteFollowUp[]>([]),
    [history, setHistory] = useState<HistoryEntry[]>([]);
  const [stage, setStage] = useState("waiting_reply"),
    [content, setContent] = useState(""),
    [nextAction, setNextAction] = useState(""),
    [nextDate, setNextDate] = useState("");
  const [busy, setBusy] = useState(""),
    [notice, setNotice] = useState(""),
    [error, setError] = useState("");
  const masterDetailRef = useRef<HTMLDivElement>(null);
  const detailPaneRef = useRef<HTMLElement>(null);
  const load = async () => {
    const [q, s] = await Promise.all([
      loadAll<Quotation>("/quotations/", token),
      api<QuoteSummary>("/quotations/summary/", token),
    ]);
    setQuotes(q);
    setSummary(s);
    setSelectedId((current) =>
      q.some((item) => item.id === current) ? current : (q[0]?.id ?? null),
    );
  };
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [token]);
  const selected = quotes.find((q) => q.id === selectedId) || null;
  useEffect(() => {
    if (!selected) return;
    if (tab === "followup")
      api<QuoteFollowUp[]>(`/quotations/${selected.id}/follow-ups/`, token)
        .then(setFollowups)
        .catch((e) => setError(e.message));
    if (tab === "history")
      api<HistoryEntry[]>(`/quotations/${selected.id}/history/`, token)
        .then(setHistory)
        .catch((e) => setError(e.message));
  }, [selectedId, tab, token]);
  useLayoutEffect(() => {
    const master = masterDetailRef.current;
    const detail = detailPaneRef.current;
    if (!master || !detail || typeof ResizeObserver === "undefined") return;
    const syncHeight = () => {
      const height = Math.ceil(detail.getBoundingClientRect().height);
      if (height > 0)
        master.style.setProperty("--quote-detail-height", `${height}px`);
    };
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(detail);
    return () => observer.disconnect();
  }, [selectedId, tab]);
  const visible = useMemo(
    () =>
      quotes.filter((q) => {
        const state =
          status === "all" ||
          (status === "open"
            ? [
                "draft",
                "pending_approval",
                "approved",
                "sent",
                "accepted",
              ].includes(q.status)
            : q.status === status);
        return (
          state &&
          `${q.document_number} ${q.customer_name} ${q.customer_reference} ${q.contact_name}`
            .toLowerCase()
            .includes(search.toLowerCase())
        );
      }),
    [quotes, status, search],
  );
  async function post(
    path: string,
    body: Record<string, unknown>,
    message: string,
  ) {
    setBusy(path);
    setError("");
    try {
      await api(path, token, { method: "POST", body: JSON.stringify(body) });
      setNotice(message);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function transition(target: string, message: string) {
    if (selected)
      await post(
        `/quotations/${selected.id}/transition/`,
        { status: target },
        message,
      );
  }
  async function revise() {
    if (!selected) return;
    setBusy("revise");
    try {
      const q = await api<Quotation>(
        `/quotations/${selected.id}/revise/`,
        token,
        { method: "POST", body: "{}" },
      );
      await load();
      onOpenEditor(q.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function addFollowup(e: FormEvent) {
    e.preventDefault();
    if (!selected || !content.trim()) return;
    await post(
      `/quotations/${selected.id}/follow-ups/`,
      {
        stage,
        content,
        next_action: nextAction,
        contacted_at: new Date().toISOString(),
        next_follow_up_at: nextDate || null,
      },
      "跟进记录已保存",
    );
    setContent("");
    setNextAction("");
    setNextDate("");
    setFollowups(await api(`/quotations/${selected.id}/follow-ups/`, token));
  }
  async function generate(kind: "contract" | "commercial-invoice") {
    if (!selected) return;
    const prefix = kind === "contract" ? "CT" : "CI";
    const label = kind === "contract" ? "合同" : "商业发票";
    const number = await dialog.prompt(`请输入${label}编号`, numberFor(prefix));
    if (!number) return;
    await post(
      `/quotations/${selected.id}/generate-${kind}/`,
      { number },
      `${label}已生成`,
    );
  }
  async function convert() {
    if (!selected) return;
    const number = await dialog.prompt("请输入销售订单号", numberFor("SO"));
    if (!number) return;
    await post(
      `/quotations/${selected.id}/convert-to-order/`,
      { number, order_date: today() },
      "销售订单已生成",
    );
    onOpenOrders();
  }
  async function download(path: string, filename: string, preview = false) {
    if (!selected) return;
    setBusy(path);
    try {
      const res = await fetch(`/api/v1/quotations/${selected.id}/${path}/`, {
        headers: { Authorization: `Token ${token}` },
      });
      if (!res.ok) throw new Error("文件生成失败");
      const blob = await res.blob(),
        url = URL.createObjectURL(blob);
      if (preview) window.open(url, "_blank");
      else {
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.click();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  const docs: GeneratedDocuments | undefined = selected?.generated_documents;
  return (
    <section className="quote-workbench">
      <header className="quote-head">
        <div>
          <span className="eyebrow">报价单控制</span>
          <h2>报价单管理</h2>
        </div>
        <button className="primary" onClick={() => onOpenEditor(null)}>
          <FilePlus2 size={16} />
          新建报价单
        </button>
      </header>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <div className="quote-metrics">
        <button onClick={() => setStatus("draft")}>
          <FileText />
          <span>
            草稿<strong>{summary.draft}</strong>
            <small>待完善内容</small>
          </span>
        </button>
        <button onClick={() => setStatus("pending_approval")}>
          <Clock3 />
          <span>
            待审批<strong>{summary.pending_approval}</strong>
            <small>等待管理确认</small>
          </span>
        </button>
        <button onClick={() => setStatus("sent")}>
          <Send />
          <span>
            待客户回复<strong>{summary.awaiting_customer}</strong>
            <small>需要持续跟进</small>
          </span>
        </button>
        <button onClick={() => setStatus("approved")}>
          <Clock3 />
          <span>
            7天内到期<strong>{summary.expiring}</strong>
            <small>及时推进客户</small>
          </span>
        </button>
        <button onClick={() => setStatus("accepted")}>
          <CheckCircle2 />
          <span>
            待转订单<strong>{summary.accepted_not_converted}</strong>
            <small>{quoteMoney(summary.active_value)} 有效报价</small>
          </span>
        </button>
      </div>
      <div className="quote-toolbar">
        <label className="quote-search">
          <Search size={15} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索报价号、客户、RFQ 或联系人"
          />
        </label>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="open">处理中</option>
          <option value="all">全部状态</option>
          <option value="draft">草稿</option>
          <option value="pending_approval">待审批</option>
          <option value="approved">已批准</option>
          <option value="sent">已发送</option>
          <option value="accepted">已接受</option>
          <option value="rejected">已拒绝</option>
          <option value="converted">已转订单</option>
        </select>
        <button onClick={() => load()}>
          <RefreshCcw size={14} />
          刷新
        </button>
        <span>共 {visible.length} 份</span>
      </div>
      <div className="quote-master-detail" ref={masterDetailRef}>
        <div className="quote-list-pane">
          <div className="table-wrap">
            <table className="quote-table">
              <thead>
                <tr>
                  <th>报价单</th>
                  <th>客户</th>
                  <th>客户 RFQ</th>
                  <th>报价金额</th>
                  <th>有效期</th>
                  <th>状态</th>
                  <th>最近跟进</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((q) => (
                  <tr
                    key={q.id}
                    className={selected?.id === q.id ? "selected" : ""}
                    onClick={() => {
                      setSelectedId(q.id);
                      setTab("preview");
                    }}
                  >
                    <td>
                      <b>{q.document_number}</b>
                      <small>
                        {q.language_label} · {q.lines.length} 项
                      </small>
                      <span className="quote-list-meta">
                        <strong>{quoteMoney(q.total, q.currency)}</strong>
                        <span className={`pill quote-${q.status}`}>
                          {q.status_label}
                        </span>
                      </span>
                    </td>
                    <td>
                      <b>{q.customer_name}</b>
                      <small>{q.contact_name || "无联系人"}</small>
                    </td>
                    <td>{q.customer_reference || "—"}</td>
                    <td>
                      <b>{quoteMoney(q.total, q.currency)}</b>
                      <small>未税 {quoteMoney(q.subtotal, q.currency)}</small>
                    </td>
                    <td>{q.valid_until || "未设置"}</td>
                    <td>
                      <span className={`pill quote-${q.status}`}>
                        {q.status_label}
                      </span>
                    </td>
                    <td>
                      <small>
                        {q.latest_follow_up
                          ? `${q.latest_follow_up.stage_label} · ${q.latest_follow_up.content}`
                          : "尚无跟进"}
                      </small>
                    </td>
                    <td>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedId(q.id);
                          setTab("preview");
                        }}
                      >
                        查看详情
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!visible.length && (
            <div className="quote-empty">当前筛选没有报价单</div>
          )}
        </div>
        {selected ? (
          <section className="quote-detail-pane-inline" ref={detailPaneRef}>
            <header>
              <div>
                <span className={`pill quote-${selected.status}`}>
                  {selected.status_label}
                </span>
                <h2>{selected.document_number}</h2>
                <p>
                  {selected.customer_name} ·{" "}
                  {selected.customer_reference || "无客户 RFQ"}
                </p>
              </div>
              <span className="quote-detail-context">实时业务详情</span>
            </header>
            <div className="quote-detail-actions">
              {selected.status === "draft" && (
                <>
                  <button onClick={() => onOpenEditor(selected.id)}>
                    编辑报价
                  </button>
                  <button
                    className="primary"
                    onClick={() => transition("pending_approval", "已提交审批")}
                  >
                    提交审批
                  </button>
                </>
              )}
              {selected.status === "pending_approval" && (
                <button
                  className="primary"
                  onClick={() =>
                    post(
                      `/quotations/${selected.id}/approve/`,
                      {},
                      "报价已批准",
                    )
                  }
                >
                  批准报价
                </button>
              )}
              {selected.status === "approved" && (
                <button
                  className="primary"
                  onClick={() => transition("sent", "已标记发送给客户")}
                >
                  <Send size={14} />
                  标记已发送
                </button>
              )}
              {selected.status === "sent" && (
                <>
                  <button
                    className="primary"
                    onClick={() => transition("accepted", "客户已接受")}
                  >
                    <CheckCircle2 size={14} />
                    客户接受
                  </button>
                  <button onClick={() => transition("rejected", "客户已拒绝")}>
                    <XCircle size={14} />
                    客户拒绝
                  </button>
                </>
              )}
              {!["draft", "converted"].includes(selected.status) && (
                <button onClick={revise}>
                  <RefreshCcw size={14} />
                  创建新版本
                </button>
              )}
              <button
                onClick={() =>
                  download("download-pdf", `${selected.document_number}.pdf`)
                }
              >
                <Download size={14} />
                下载 PDF
              </button>
              <EmailActionButton
                token={token}
                label="发送报价"
                context={{
                  entityType: "quotation",
                  entityId: selected.id,
                  documentNumber: selected.document_number,
                  recipient: selected.contact_email,
                  language: (["zh", "en", "it"].includes(selected.language)
                    ? selected.language
                    : "it") as "zh" | "en" | "it",
                  customerName: selected.customer_name,
                  subject: `报价单 ${selected.document_number}`,
                  attachments: [
                    {
                      label: `${selected.document_number}.pdf`,
                      kind: "quotation_pdf",
                    },
                  ],
                }}
              />
            </div>
            <nav className="quote-detail-tabs">
              {(
                [
                  ["preview", "报价预览"],
                  ["lines", "商品价格"],
                  ["terms", "商务条款"],
                  ["followup", "客户跟进"],
                  ["documents", "后续单据"],
                  ["history", "历史记录"],
                ] as const
              ).map(([k, l]) => (
                <button
                  key={k}
                  className={tab === k ? "active" : ""}
                  onClick={() => setTab(k)}
                >
                  {l}
                </button>
              ))}
            </nav>
            <div className="quote-detail-body">
              {tab === "preview" && (
                <QuotePreview quote={selected} token={token} />
              )}{" "}
              {tab === "lines" && (
                <div className="quote-line-list">
                  {selected.lines.map((l, i) => (
                    <article key={l.id ?? i}>
                      <AuthenticatedProductImage
                        url={l.product_image}
                        token={token}
                        alt={l.sku}
                      />
                      <span>
                        <b>{l.sku}</b>
                        <small>
                          {l.ean || "无 EAN"} · {l.uom}
                        </small>
                      </span>
                      <p>{l.product_name || l.description}</p>
                      <em>
                        {quoteQty(l.quantity)} ×{" "}
                        {quoteMoney(l.unit_price, selected.currency)}
                        <small>
                          折扣 {l.discount_percent}% · VAT {l.vat_rate}%
                        </small>
                      </em>
                    </article>
                  ))}
                </div>
              )}
              {tab === "terms" && (
                <div className="quote-terms">
                  <span>
                    付款条件<b>{selected.payment_terms || "未设置"}</b>
                  </span>
                  <span>
                    交付条件<b>{selected.delivery_terms || "未设置"}</b>
                  </span>
                  <span>
                    Incoterm<b>{selected.incoterm || "未设置"}</b>
                  </span>
                  <span>
                    交货周期
                    <b>
                      {selected.delivery_lead_days
                        ? `${selected.delivery_lead_days} 天`
                        : "未设置"}
                    </b>
                  </span>
                  <span className="wide">
                    备注<b>{selected.notes || "无"}</b>
                  </span>
                </div>
              )}
              {tab === "followup" && (
                <div className="quote-followup-panel">
                  <div className="followup-timeline">
                    {followups.map((f) => (
                      <article key={f.id}>
                        <i />
                        <div>
                          <b>{f.stage_label}</b>
                          <p>{f.content}</p>
                          <small>
                            {new Date(f.contacted_at).toLocaleString()} ·{" "}
                            {f.created_by_name}
                            {f.next_action ? ` · 下一步：${f.next_action}` : ""}
                          </small>
                        </div>
                      </article>
                    ))}
                    {!followups.length && (
                      <p className="empty">尚无客户跟进记录</p>
                    )}
                  </div>
                  {!selected.converted_order && (
                    <form className="quote-followup-form" onSubmit={addFollowup}>
                      <label>
                        <span>跟进阶段</span>
                        <select
                          value={stage}
                          onChange={(e) => setStage(e.target.value)}
                        >
                          <option value="to_contact">待联系</option>
                          <option value="waiting_reply">等待回复</option>
                          <option value="price_negotiation">价格谈判</option>
                          <option value="sample_confirmation">样品确认</option>
                          <option value="waiting_confirmation">等待确认</option>
                          <option value="postponed">延期</option>
                          <option value="lost">丢单</option>
                        </select>
                      </label>
                      <label className="wide">
                        <span>沟通记录</span>
                        <textarea
                          required
                          value={content}
                          onChange={(e) => setContent(e.target.value)}
                          placeholder="记录客户反馈、异议、价格建议和沟通结果"
                        />
                      </label>
                      <label>
                        <span>下一步动作</span>
                        <input
                          value={nextAction}
                          onChange={(e) => setNextAction(e.target.value)}
                          placeholder="例如：补充价格方案或安排样品"
                        />
                      </label>
                      <label>
                        <span>计划跟进时间</span>
                        <input
                          type="datetime-local"
                          value={nextDate}
                          onChange={(e) => setNextDate(e.target.value)}
                        />
                      </label>
                      <div className="form-actions">
                        <button className="primary" disabled={Boolean(busy)}>
                          保存跟进
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
              {tab === "documents" && (
                <div className="quote-documents">
                  <article>
                    <Eye />
                    <span>
                      <b>客户版报价预览</b>
                      <small>按报价语言输出正式客户版</small>
                    </span>
                    <div>
                      <button
                        onClick={() =>
                          download(
                            "preview",
                            `${selected.document_number}.html`,
                            true,
                          )
                        }
                      >
                        打开网页预览
                      </button>
                      <button
                        onClick={() =>
                          download(
                            "download-pdf",
                            `${selected.document_number}.pdf`,
                          )
                        }
                      >
                        <Download size={14} />
                        PDF
                      </button>
                    </div>
                  </article>
                  {["accepted", "converted"].includes(selected.status) && (
                    <div className="quote-document-actions">
                      <button
                        disabled={Boolean(docs?.contract)}
                        onClick={() => generate("contract")}
                      >
                        {docs?.contract
                          ? `合同 ${docs.contract.number}`
                          : "生成合同"}
                      </button>
                      <button
                        disabled={Boolean(docs?.commercial_invoice)}
                        onClick={() => generate("commercial-invoice")}
                      >
                        {docs?.commercial_invoice
                          ? `商业发票 ${docs.commercial_invoice.number}`
                          : "生成商业发票"}
                      </button>
                      <button disabled={Boolean(docs?.order)} onClick={convert}>
                        <ShoppingCart size={14} />
                        {docs?.order
                          ? `销售订单 ${docs.order.number}`
                          : "生成销售订单"}
                      </button>
                    </div>
                  )}
                  <div className="generated-doc-list">
                    <button onClick={() => onNavigate("contracts")}>
                      查看合同
                    </button>
                    <button onClick={() => onNavigate("commercial-invoices")}>
                      查看商业发票
                    </button>
                    <button onClick={() => onNavigate("packing-lists")}>
                      查看由 DDT 生成的装箱单
                    </button>
                  </div>
                </div>
              )}
              {tab === "history" && (
                <div className="quote-history">
                  {history.map((h) => (
                    <article key={h.id}>
                      <History />
                      <span>
                        <b>{actionLabels[h.action] || h.action}</b>
                        <small>
                          {new Date(h.occurred_at).toLocaleString()} · {h.actor}
                        </small>
                      </span>
                    </article>
                  ))}
                </div>
              )}
            </div>
          </section>
        ) : (
          <div className="quote-detail-empty">
            <FileText size={34} />
            <b>选择一张报价单</b>
            <span>查看商品、条款、跟进和后续单据</span>
          </div>
        )}
      </div>
    </section>
  );
}
