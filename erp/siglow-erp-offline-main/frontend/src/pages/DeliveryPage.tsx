import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  Barcode,
  FileText,
  PackageCheck,
  Plus,
  RefreshCcw,
  Search,
  Truck,
  Upload,
} from "lucide-react";
import { all, api } from "../api";
import AuthenticatedProductImage from "../components/AuthenticatedProductImage";
import Modal from "../components/Modal";
import Notice from "../components/Notice";
import EmailActionButton from "../components/EmailActionButton";
import { dialog } from "../dialog";
import { consumeSalesFlowFocus } from "../salesFlowFocus";

type Line = {
  id: number;
  sku: string;
  source_reference: string;
  ean: string;
  product_name: string;
  product_image: string;
  base_uom: string;
  units_per_case: number;
  quantity: string;
  lot_code: string;
  invoiced_quantity: string;
  remaining_to_invoice: string;
};
type Carrier = {
  id: number;
  code: string;
  name: string;
  supplier: number | null;
  supplier_name: string;
  contact_name: string;
  email: string;
  phone: string;
  default_currency: string;
  payment_terms_days: number;
  active: boolean;
  notes: string;
};
type TrackingEvent = {
  id: number;
  status: string;
  event_at: string;
  location: string;
  description: string;
  source: string;
  recorded_by_name: string;
};
type Proof = {
  id: number;
  original_filename: string;
  checksum_sha256: string;
  captured_at: string;
  notes: string;
  document: string;
};
type Charge = {
  id: number;
  number: string;
  delivery_note: number;
  delivery_note_number: string;
  order_number: string;
  carrier: number;
  carrier_name: string;
  charge_date: string;
  amount: string;
  currency: string;
  exchange_rate_to_eur: string;
  allocation_method: string;
  invoice_number: string;
  invoice_date: string | null;
  due_date: string | null;
  status: string;
  supplier_invoice_id: number | null;
  supplier_invoice_number: string;
};
type DDT = {
  id: number;
  number: string;
  order: number;
  order_number: string;
  customer_name: string;
  customer_code: string;
  issue_date: string;
  source_location_code: string;
  shipping_address: string;
  carrier_account: number | null;
  carrier_name: string;
  carrier: string;
  tracking_number: string;
  tracking_status: string;
  shipped_at: string | null;
  delivered_at: string | null;
  last_tracking_at: string | null;
  status: string;
  status_label: string;
  packing_list_number: string;
  tracking_events: TrackingEvent[];
  proofs: Proof[];
  logistics_charges: Charge[];
  lines: Line[];
  created_at: string;
  updated_at: string;
};
type Rate = {
  id: number;
  rate_date: string;
  source_currency: string;
  target_currency: string;
  rate_to_eur: string;
  source: string;
  status: string;
  retrieved_at: string | null;
};

const qty = (value: string | number) =>
  Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 3 });
const today = () => new Date().toISOString().slice(0, 10);
const statusText: Record<string, string> = {
  pending: "待发货",
  in_transit: "运输中",
  out_for_delivery: "派送中",
  delivered: "已签收",
  exception: "运输异常",
  returned: "已退回",
};

export default function DeliveryPage({ token }: { token: string }) {
  const [rows, setRows] = useState<DDT[]>([]);
  const [carriers, setCarriers] = useState<Carrier[]>([]);
  const [rates, setRates] = useState<Rate[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("");
  const [edit, setEdit] = useState<DDT | null>(null);
  const [ship, setShip] = useState<DDT | null>(null);
  const [packing, setPacking] = useState<DDT | null>(null);
  const [packingNumber, setPackingNumber] = useState("");
  const [tracking, setTracking] = useState<DDT | null>(null);
  const [trackingForm, setTrackingForm] = useState({
    status: "in_transit",
    event_at: new Date().toISOString().slice(0, 16),
    location: "",
    description: "",
  });
  const [proofFor, setProofFor] = useState<DDT | null>(null);
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [chargeFor, setChargeFor] = useState<DDT | null>(null);
  const [chargeForm, setChargeForm] = useState({
    number: "",
    charge_date: today(),
    amount: "",
    currency: "EUR",
    exchange_rate_to_eur: "1",
    exchange_rate_source: "EUR base",
    exchange_rate_date: today(),
    allocation_method: "order",
    invoice_number: "",
    invoice_date: "",
    due_date: "",
    notes: "",
  });
  const [carrierManager, setCarrierManager] = useState(false);
  const [carrierForm, setCarrierForm] = useState({
    code: "",
    name: "",
    contact_name: "",
    email: "",
    phone: "",
    default_currency: "EUR",
    payment_terms_days: "30",
    notes: "",
  });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const selected = rows.find((row) => row.id === selectedId) || rows[0] || null;
  const visible = useMemo(
    () =>
      rows.filter(
        (row) =>
          (!filter || row.status === filter) &&
          `${row.number} ${row.order_number} ${row.customer_name} ${row.tracking_number} ${row.carrier_name}`
            .toLowerCase()
            .includes(search.toLowerCase()),
      ),
    [rows, filter, search],
  );

  async function load() {
    setError("");
    setLoading(true);
    try {
      const [notes, carrierRows, ratePayload] = await Promise.all([
        all<DDT>("/delivery-notes/", token),
        all<Carrier>("/carriers/?ordering=name", token),
        api<{ results: Rate[] }>("/exchange-rates/latest/", token),
      ]);
      setRows(notes);
      setCarriers(carrierRows);
      setRates(ratePayload.results || []);
      const focus = consumeSalesFlowFocus("delivery");
      setSelectedId((current) =>
        focus?.entityId && notes.some((item) => item.id === focus.entityId)
          ? focus.entityId
          : current && notes.some((item) => item.id === current)
          ? current
          : (notes[0]?.id ?? null),
      );
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, [token]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!edit) return;
    setBusy(true);
    setError("");
    try {
      await api(`/delivery-notes/${edit.id}/`, token, {
        method: "PATCH",
        body: JSON.stringify({
          carrier_account: edit.carrier_account,
          tracking_number: edit.tracking_number,
          shipping_address: edit.shipping_address,
        }),
      });
      setNotice("DDT 承运与送货信息已保存");
      setEdit(null);
      await load();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function confirmShip() {
    if (!ship) return;
    setBusy(true);
    setError("");
    try {
      await api(`/delivery-notes/${ship.id}/ship/`, token, { method: "POST" });
      setNotice("DDT 已发货，库存流水和运输状态已生成");
      setShip(null);
      await load();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function createPacking(event: FormEvent) {
    event.preventDefault();
    if (!packing) return;
    setBusy(true);
    setError("");
    try {
      await api(`/delivery-notes/${packing.id}/create-packing-list/`, token, {
        method: "POST",
        body: JSON.stringify({
          number: packingNumber,
          issue_date: packing.issue_date,
        }),
      });
      setNotice("装箱单草稿已生成");
      setPacking(null);
      await load();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function addTracking(event: FormEvent) {
    event.preventDefault();
    if (!tracking) return;
    setBusy(true);
    setError("");
    try {
      await api(`/delivery-notes/${tracking.id}/tracking-events/`, token, {
        method: "POST",
        body: JSON.stringify({
          ...trackingForm,
          event_at: new Date(trackingForm.event_at).toISOString(),
        }),
      });
      setNotice("物流轨迹已登记");
      setTracking(null);
      await load();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function uploadProof(event: FormEvent) {
    event.preventDefault();
    if (!proofFor || !proofFile) return;
    setBusy(true);
    setError("");
    try {
      const formData = new FormData();
      formData.append("document", proofFile);
      const response = await fetch(
        `/api/v1/delivery-notes/${proofFor.id}/proofs/`,
        {
          method: "POST",
          headers: { Authorization: `Token ${token}` },
          body: formData,
        },
      );
      if (!response.ok) {
        const detail = await response.json();
        throw new Error(
          detail.detail || detail.document?.[0] || "签收凭证上传失败",
        );
      }
      setNotice("签收凭证已上传并记录 SHA-256");
      setProofFor(null);
      setProofFile(null);
      await load();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function rateFor(currency: string) {
    if (currency === "EUR")
      return { rate: "1", source: "EUR base", date: today() };
    const row = rates.find(
      (item) =>
        item.source_currency === currency && item.target_currency === "EUR",
    );
    return {
      rate: row?.rate_to_eur || "",
      source: row?.source || "",
      date: row?.rate_date || "",
    };
  }
  function openCharge(note: DDT) {
    const carrier = carriers.find((item) => item.id === note.carrier_account);
    const currency = carrier?.default_currency || "EUR";
    const fx = rateFor(currency);
    setChargeFor(note);
    setChargeForm({
      number: `LOG-${note.number}-${note.logistics_charges.length + 1}`,
      charge_date: today(),
      amount: "",
      currency,
      exchange_rate_to_eur: fx.rate,
      exchange_rate_source: fx.source,
      exchange_rate_date: fx.date,
      allocation_method: "order",
      invoice_number: "",
      invoice_date: "",
      due_date: "",
      notes: "",
    });
  }

  async function createCharge(event: FormEvent) {
    event.preventDefault();
    if (!chargeFor || !chargeFor.carrier_account) return;
    setBusy(true);
    setError("");
    try {
      const result = await api<Charge>("/logistics-charges/", token, {
        method: "POST",
        body: JSON.stringify({
          ...chargeForm,
          delivery_note: chargeFor.id,
          carrier: chargeFor.carrier_account,
          invoice_date: chargeForm.invoice_date || null,
          due_date: chargeForm.due_date || null,
        }),
      });
      await api(`/logistics-charges/${result.id}/confirm/`, token, {
        method: "POST",
      });
      if (chargeForm.invoice_number)
        await api(`/logistics-charges/${result.id}/match-invoice/`, token, {
          method: "POST",
          body: JSON.stringify({
            invoice_number: chargeForm.invoice_number,
            invoice_date: chargeForm.invoice_date || chargeForm.charge_date,
            due_date: chargeForm.due_date || null,
          }),
        });
      setNotice(
        chargeForm.invoice_number
          ? "物流费用已确认、分摊并生成供应商发票草稿"
          : "物流费用已确认并归集到订单利润",
      );
      setChargeFor(null);
      await load();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function matchInvoice(charge: Charge) {
    const invoiceNumber = (
      await dialog.prompt("请输入物流发票号", charge.invoice_number || "")
    )?.trim();
    if (!invoiceNumber) return;
    setBusy(true);
    setError("");
    try {
      await api(`/logistics-charges/${charge.id}/match-invoice/`, token, {
        method: "POST",
        body: JSON.stringify({
          invoice_number: invoiceNumber,
          invoice_date: today(),
        }),
      });
      setNotice("物流费用已匹配供应商发票草稿");
      await load();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function createPaymentRequest(charge: Charge) {
    setBusy(true);
    setError("");
    try {
      await api(
        `/logistics-charges/${charge.id}/create-payment-request/`,
        token,
        { method: "POST" },
      );
      setNotice("付款申请草稿已生成，请到“应付与付款”提交审批");
      await load();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function createCarrier(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/carriers/", token, {
        method: "POST",
        body: JSON.stringify({
          ...carrierForm,
          payment_terms_days: Number(carrierForm.payment_terms_days),
        }),
      });
      setCarrierForm({
        code: "",
        name: "",
        contact_name: "",
        email: "",
        phone: "",
        default_currency: "EUR",
        payment_terms_days: "30",
        notes: "",
      });
      setNotice("承运商已创建");
      await load();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function toggleCarrier(carrier: Carrier) {
    try {
      await api(`/carriers/${carrier.id}/`, token, {
        method: "PATCH",
        body: JSON.stringify({ active: !carrier.active }),
      });
      await load();
    } catch (error) {
      setError((error as Error).message);
    }
  }
  async function print(id: number) {
    try {
      const response = await fetch(`/api/v1/delivery-notes/${id}/printable/`, {
        headers: { Authorization: `Token ${token}` },
      });
      if (!response.ok) throw new Error("打印页读取失败");
      const blob = new Blob([await response.text()], { type: "text/html" });
      window.open(URL.createObjectURL(blob), "_blank");
    } catch (error) {
      setError((error as Error).message);
    }
  }

  return (
    <section className="delivery-workbench">
      <div className="commercial-top">
        <div>
          <span className="eyebrow">发货控制</span>
          <h2>DDT 发货与物流闭环</h2>
          <p>
            装箱确认、承运商、轨迹、签收凭证、物流账单、供应商发票和付款申请统一留痕。
          </p>
        </div>
        <div className="actions">
          <button onClick={() => setCarrierManager(true)}>
            <Truck size={15} />
            承运商管理
          </button>
          <button onClick={() => void load()}>
            <RefreshCcw size={15} />
            刷新
          </button>
        </div>
      </div>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <div className="commercial-metrics">
        <button onClick={() => setFilter("draft")}>
          <span>待发货</span>
          <strong>
            {rows.filter((item) => item.status === "draft").length}
          </strong>
          <small>需完成装箱和承运资料</small>
        </button>
        <button onClick={() => setFilter("shipped")}>
          <span>运输中</span>
          <strong>
            {
              rows.filter(
                (item) =>
                  item.status === "shipped" &&
                  item.tracking_status !== "delivered",
              ).length
            }
          </strong>
          <small>持续登记物流轨迹</small>
        </button>
        <div>
          <span>已签收</span>
          <strong>
            {rows.filter((item) => item.tracking_status === "delivered").length}
          </strong>
          <small>需留存签收凭证</small>
        </div>
        <div>
          <span>待补物流账单</span>
          <strong>
            {
              rows.filter(
                (item) =>
                  item.status === "shipped" && !item.logistics_charges.length,
              ).length
            }
          </strong>
          <small>费用可后补并归集</small>
        </div>
      </div>
      <div className="document-toolbar">
        <Search size={16} />
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="搜索 DDT、订单、客户、承运商或物流单号"
        />
        <button
          className={!filter ? "active" : ""}
          onClick={() => setFilter("")}
        >
          全部
        </button>
        <button
          className={filter === "draft" ? "active" : ""}
          onClick={() => setFilter("draft")}
        >
          待发货
        </button>
        <button
          className={filter === "shipped" ? "active" : ""}
          onClick={() => setFilter("shipped")}
        >
          已发货
        </button>
        <span>共 {visible.length} 张</span>
      </div>
      <div className="delivery-master-detail">
        <div className="delivery-list">
          {visible.map((row) => (
            <button
              key={row.id}
              className={selected?.id === row.id ? "active" : ""}
              onClick={() => setSelectedId(row.id)}
            >
              <span className="delivery-list-copy">
                <b>{row.number}</b>
                <strong>{row.customer_name}</strong>
                <small>{row.order_number} · {row.issue_date}</small>
                <small>{row.carrier_name || row.carrier || "承运商未填写"} · {row.tracking_number || "无物流单号"}</small>
              </span>
              <span className="delivery-list-side">
                <em className={`pill picking-${row.status}`}>
                  {row.status === "shipped" ? statusText[row.tracking_status] || row.status_label : row.status_label}
                </em>
                <small>DDT 状态</small>
              </span>
            </button>
          ))}
          {loading && <div className="empty">正在读取 DDT…</div>}
          {!loading && !visible.length && (
            <div className="empty">当前筛选没有 DDT</div>
          )}
        </div>
        {selected ? (
          <article className="delivery-detail">
            <header>
              <div>
                <span className={`pill picking-${selected.status}`}>
                  {selected.status === "shipped"
                    ? statusText[selected.tracking_status] ||
                      selected.status_label
                    : selected.status_label}
                </span>
                <h3>{selected.number}</h3>
                <p>
                  {selected.customer_code} · {selected.customer_name} · 订单{" "}
                  {selected.order_number}
                </p>
              </div>
              <Truck size={25} />
            </header>
            <div className="document-actions">
              <button onClick={() => void print(selected.id)}>
                <FileText size={15} />
                打印 DDT
              </button>
              <EmailActionButton
                token={token}
                label="发货邮件"
                context={{
                  entityType: "delivery_note",
                  entityId: selected.id,
                  documentNumber: selected.number,
                  customerName: selected.customer_name,
                  subject: `DDT ${selected.number} · 发货通知`,
                  attachments: [
                    {
                      label: `${selected.number}.pdf`,
                      kind: "delivery_note_pdf",
                    },
                  ],
                  contextSnapshot: {
                    carrier: selected.carrier_name || selected.carrier,
                    tracking_number: selected.tracking_number,
                  },
                }}
              />
              {selected.status === "draft" && (
                <button onClick={() => setEdit({ ...selected })}>
                  承运与地址
                </button>
              )}
              {!selected.packing_list_number && selected.status === "draft" && (
                <button
                  onClick={() => {
                    setPacking(selected);
                    setPackingNumber(`PL-${selected.number}`);
                  }}
                >
                  <PackageCheck size={15} />
                  生成装箱单
                </button>
              )}
              {selected.status === "draft" && (
                <button className="primary" onClick={() => setShip(selected)}>
                  <Truck size={15} />
                  确认发货
                </button>
              )}
              {selected.status === "shipped" && (
                <>
                  <button
                    onClick={() => {
                      setTracking(selected);
                      setTrackingForm({
                        status:
                          selected.tracking_status === "pending"
                            ? "in_transit"
                            : selected.tracking_status,
                        event_at: new Date().toISOString().slice(0, 16),
                        location: "",
                        description: "",
                      });
                    }}
                  >
                    登记轨迹
                  </button>
                  <button onClick={() => setProofFor(selected)}>
                    <Upload size={15} />
                    签收凭证
                  </button>
                  <button onClick={() => openCharge(selected)}>
                    <Plus size={15} />
                    物流费用
                  </button>
                </>
              )}
            </div>
            <div className="order-detail-grid">
              <span>
                出库仓库<b>{selected.source_location_code}</b>
              </span>
              <span>
                DDT 日期<b>{selected.issue_date}</b>
              </span>
              <span>
                承运商
                <b>{selected.carrier_name || selected.carrier || "未填写"}</b>
              </span>
              <span>
                物流单号<b>{selected.tracking_number || "未填写"}</b>
              </span>
              <span>
                装箱单<b>{selected.packing_list_number || "尚未生成"}</b>
              </span>
              <span>
                签收凭证<b>{selected.proofs.length} 份</b>
              </span>
            </div>
            <div className="delivery-address">
              <b>送货地址</b>
              <p>{selected.shipping_address || "未填写送货地址"}</p>
            </div>
            {selected.status === "shipped" && (
              <div className="delivery-lines">
                <div className="section-title">
                  <h3>物流轨迹</h3>
                  <small>{selected.tracking_events.length} 条</small>
                </div>
                {selected.tracking_events.map((item) => (
                  <article key={item.id}>
                    <span>
                      <b>
                        {statusText[item.status] || item.status} ·{" "}
                        {new Date(item.event_at).toLocaleString()}
                      </b>
                      <small>
                        {item.location || "未填写地点"} ·{" "}
                        {item.description || "无说明"}
                      </small>
                    </span>
                  </article>
                ))}
                {!selected.tracking_events.length && (
                  <div className="empty">尚未登记物流轨迹</div>
                )}
                <div className="section-title">
                  <h3>物流费用与财务</h3>
                  <small>{selected.logistics_charges.length} 单</small>
                </div>
                {selected.logistics_charges.map((charge) => (
                  <article key={charge.id}>
                    <span>
                      <b>
                        {charge.number} · {charge.amount} {charge.currency}
                      </b>
                      <small>
                        {charge.carrier_name} · {charge.status} ·{" "}
                        {charge.supplier_invoice_number || "未匹配发票"}
                      </small>
                    </span>
                    <em>
                      {charge.status === "confirmed" &&
                        !charge.supplier_invoice_id && (
                          <button onClick={() => void matchInvoice(charge)}>
                            匹配发票
                          </button>
                        )}
                      {charge.supplier_invoice_id && (
                        <button
                          onClick={() => void createPaymentRequest(charge)}
                        >
                          付款申请
                        </button>
                      )}
                    </em>
                  </article>
                ))}
                {!selected.logistics_charges.length && (
                  <div className="empty">尚未登记物流费用</div>
                )}
              </div>
            )}
            <div className="delivery-lines">
              <div className="section-title">
                <h3>发货商品</h3>
                <small>{selected.lines.length} 项</small>
              </div>
              {selected.lines.map((line) => (
                <article key={line.id}>
                  <AuthenticatedProductImage
                    url={line.product_image}
                    token={token}
                    alt={line.product_name}
                  />
                  <span>
                    <b>
                      {line.source_reference || line.sku} · {line.product_name}
                    </b>
                    <small>
                      SKU {line.sku} · EAN {line.ean || "—"} · {line.base_uom} ·
                      每箱 {line.units_per_case || 1}
                    </small>
                  </span>
                  <em>
                    <b>{qty(line.quantity)}</b>
                    <small>
                      已开票 {qty(line.invoiced_quantity)} · 待开票{" "}
                      {qty(line.remaining_to_invoice)}
                    </small>
                  </em>
                </article>
              ))}
            </div>
          </article>
        ) : (
          <div className="empty">请选择一张 DDT</div>
        )}
      </div>
      {edit && (
        <Modal
          title={`承运与地址 · ${edit.number}`}
          onClose={() => setEdit(null)}
        >
          <form onSubmit={save}>
            <div className="form-grid">
              <label>
                承运商
                <select
                  required
                  value={edit.carrier_account ?? ""}
                  onChange={(event) =>
                    setEdit({
                      ...edit,
                      carrier_account: event.target.value
                        ? Number(event.target.value)
                        : null,
                    })
                  }
                >
                  <option value="">请选择</option>
                  {carriers
                    .filter((item) => item.active)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.code} · {item.name}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                扫描 / 粘贴物流单号
                <span className="scanner-input">
                  <Barcode size={17} />
                  <input
                    required
                    autoFocus
                    inputMode="text"
                    autoComplete="off"
                    placeholder="扫码枪扫描后回车保存"
                    value={edit.tracking_number}
                    onChange={(event) =>
                      setEdit({
                        ...edit,
                        tracking_number: event.target.value.trim(),
                      })
                    }
                  />
                </span>
                <small>支持 USB/蓝牙扫码枪键盘输入；回车直接保存。</small>
              </label>
              <label className="wide-field">
                送货地址
                <textarea
                  required
                  rows={4}
                  value={edit.shipping_address}
                  onChange={(event) =>
                    setEdit({ ...edit, shipping_address: event.target.value })
                  }
                />
              </label>
            </div>
            <div className="form-actions">
              <button type="button" onClick={() => setEdit(null)}>
                取消
              </button>
              <button className="primary" disabled={busy}>
                保存
              </button>
            </div>
          </form>
        </Modal>
      )}
      {packing && (
        <Modal
          title={`生成装箱单 · ${packing.number}`}
          onClose={() => setPacking(null)}
        >
          <form onSubmit={createPacking}>
            <label>
              装箱单号
              <input
                required
                value={packingNumber}
                onChange={(event) => setPackingNumber(event.target.value)}
              />
            </label>
            <p>
              系统按本次 DDT
              实发数量建立草稿，仓库须补录实际箱数、重量和体积后确认。
            </p>
            <div className="form-actions">
              <button type="button" onClick={() => setPacking(null)}>
                取消
              </button>
              <button className="primary" disabled={busy}>
                生成草稿
              </button>
            </div>
          </form>
        </Modal>
      )}
      {ship && (
        <Modal
          title={`确认发货 · ${ship.number}`}
          onClose={() => setShip(null)}
        >
          <div className="action-confirm">
            <Truck size={28} />
            <span>
              <b>确认后扣减实际库存并消耗预留</b>
              <p>
                {ship.lines.length} 项，共{" "}
                {qty(
                  ship.lines.reduce(
                    (sum, line) => sum + Number(line.quantity),
                    0,
                  ),
                )}{" "}
                件。承运商：{ship.carrier_name || "未填写"}；物流单号：
                {ship.tracking_number || "未填写"}。
              </p>
            </span>
          </div>
          <div className="form-actions">
            <button onClick={() => setShip(null)}>返回检查</button>
            <button
              className="primary"
              disabled={busy}
              onClick={() => void confirmShip()}
            >
              确认发货
            </button>
          </div>
        </Modal>
      )}
      {tracking && (
        <Modal
          title={`登记物流轨迹 · ${tracking.number}`}
          onClose={() => setTracking(null)}
        >
          <form className="form-grid" onSubmit={addTracking}>
            <label>
              物流状态
              <select
                value={trackingForm.status}
                onChange={(event) =>
                  setTrackingForm({
                    ...trackingForm,
                    status: event.target.value,
                  })
                }
              >
                <option value="in_transit">运输中</option>
                <option value="out_for_delivery">派送中</option>
                <option value="delivered">已签收</option>
                <option value="exception">运输异常</option>
                <option value="returned">已退回</option>
              </select>
            </label>
            <label>
              发生时间
              <input
                required
                type="datetime-local"
                value={trackingForm.event_at}
                onChange={(event) =>
                  setTrackingForm({
                    ...trackingForm,
                    event_at: event.target.value,
                  })
                }
              />
            </label>
            <label>
              地点
              <input
                value={trackingForm.location}
                onChange={(event) =>
                  setTrackingForm({
                    ...trackingForm,
                    location: event.target.value,
                  })
                }
              />
            </label>
            <label className="wide-field">
              说明
              <textarea
                value={trackingForm.description}
                onChange={(event) =>
                  setTrackingForm({
                    ...trackingForm,
                    description: event.target.value,
                  })
                }
              />
            </label>
            <div className="form-actions wide-field">
              <button type="button" onClick={() => setTracking(null)}>
                取消
              </button>
              <button className="primary" disabled={busy}>
                保存轨迹
              </button>
            </div>
          </form>
        </Modal>
      )}
      {proofFor && (
        <Modal
          title={`上传签收凭证 · ${proofFor.number}`}
          onClose={() => setProofFor(null)}
        >
          <form onSubmit={uploadProof}>
            <label>
              签收单、照片或 PDF
              <input
                required
                type="file"
                accept="image/*,.pdf"
                onChange={(event) =>
                  setProofFile(event.target.files?.[0] || null)
                }
              />
            </label>
            <p>
              文件将保留原名、上传人、时间和 SHA-256
              校验值，不能用页面状态代替真实凭证。
            </p>
            <div className="form-actions">
              <button type="button" onClick={() => setProofFor(null)}>
                取消
              </button>
              <button className="primary" disabled={busy || !proofFile}>
                上传
              </button>
            </div>
          </form>
        </Modal>
      )}
      {chargeFor && (
        <Modal
          title={`物流费用 · ${chargeFor.number}`}
          onClose={() => setChargeFor(null)}
        >
          <form className="form-grid" onSubmit={createCharge}>
            <label>
              费用单号
              <input
                required
                value={chargeForm.number}
                onChange={(event) =>
                  setChargeForm({ ...chargeForm, number: event.target.value })
                }
              />
            </label>
            <label>
              费用日期
              <input
                required
                type="date"
                value={chargeForm.charge_date}
                onChange={(event) =>
                  setChargeForm({
                    ...chargeForm,
                    charge_date: event.target.value,
                  })
                }
              />
            </label>
            <label>
              金额
              <input
                required
                type="number"
                min="0.01"
                step="0.01"
                value={chargeForm.amount}
                onChange={(event) =>
                  setChargeForm({ ...chargeForm, amount: event.target.value })
                }
              />
            </label>
            <label>
              币种
              <select
                value={chargeForm.currency}
                onChange={(event) => {
                  const currency = event.target.value;
                  const fx = rateFor(currency);
                  setChargeForm({
                    ...chargeForm,
                    currency,
                    exchange_rate_to_eur: fx.rate,
                    exchange_rate_source: fx.source,
                    exchange_rate_date: fx.date,
                  });
                }}
              >
                <option>EUR</option>
                <option>USD</option>
                <option>CNY</option>
              </select>
            </label>
            <label>
              折算 EUR 汇率
              <input
                required
                type="number"
                min="0.000001"
                step="0.000001"
                value={chargeForm.exchange_rate_to_eur}
                onChange={(event) =>
                  setChargeForm({
                    ...chargeForm,
                    exchange_rate_to_eur: event.target.value,
                    exchange_rate_source: "manual",
                  })
                }
              />
              <small>
                {chargeForm.exchange_rate_source
                  ? `${chargeForm.exchange_rate_source} · ${chargeForm.exchange_rate_date || "日期未记录"}`
                  : "未找到汇率，请先到汇率管理同步并审核"}
              </small>
            </label>
            <label>
              分摊方法
              <select
                value={chargeForm.allocation_method}
                onChange={(event) =>
                  setChargeForm({
                    ...chargeForm,
                    allocation_method: event.target.value,
                  })
                }
              >
                <option value="order">整单</option>
                <option value="quantity">按数量</option>
                <option value="value">按销售金额</option>
                <option value="weight">按重量</option>
              </select>
            </label>
            <label>
              物流发票号（可后补）
              <input
                value={chargeForm.invoice_number}
                onChange={(event) =>
                  setChargeForm({
                    ...chargeForm,
                    invoice_number: event.target.value,
                  })
                }
              />
            </label>
            <label>
              发票日期
              <input
                type="date"
                value={chargeForm.invoice_date}
                onChange={(event) =>
                  setChargeForm({
                    ...chargeForm,
                    invoice_date: event.target.value,
                  })
                }
              />
            </label>
            <label>
              到期日
              <input
                type="date"
                value={chargeForm.due_date}
                onChange={(event) =>
                  setChargeForm({ ...chargeForm, due_date: event.target.value })
                }
              />
            </label>
            <label className="wide-field">
              备注
              <textarea
                value={chargeForm.notes}
                onChange={(event) =>
                  setChargeForm({ ...chargeForm, notes: event.target.value })
                }
              />
            </label>
            <div className="form-actions wide-field">
              <button type="button" onClick={() => setChargeFor(null)}>
                取消
              </button>
              <button className="primary" disabled={busy}>
                确认并分摊
              </button>
            </div>
          </form>
        </Modal>
      )}
      {carrierManager && (
        <Modal title="承运商主数据" onClose={() => setCarrierManager(false)}>
          <form className="form-grid" onSubmit={createCarrier}>
            <label>
              代码
              <input
                required
                value={carrierForm.code}
                onChange={(event) =>
                  setCarrierForm({ ...carrierForm, code: event.target.value })
                }
              />
            </label>
            <label>
              名称
              <input
                required
                value={carrierForm.name}
                onChange={(event) =>
                  setCarrierForm({ ...carrierForm, name: event.target.value })
                }
              />
            </label>
            <label>
              联系人
              <input
                value={carrierForm.contact_name}
                onChange={(event) =>
                  setCarrierForm({
                    ...carrierForm,
                    contact_name: event.target.value,
                  })
                }
              />
            </label>
            <label>
              邮箱
              <input
                type="email"
                value={carrierForm.email}
                onChange={(event) =>
                  setCarrierForm({ ...carrierForm, email: event.target.value })
                }
              />
            </label>
            <label>
              电话
              <input
                value={carrierForm.phone}
                onChange={(event) =>
                  setCarrierForm({ ...carrierForm, phone: event.target.value })
                }
              />
            </label>
            <label>
              默认币种
              <select
                value={carrierForm.default_currency}
                onChange={(event) =>
                  setCarrierForm({
                    ...carrierForm,
                    default_currency: event.target.value,
                  })
                }
              >
                <option>EUR</option>
                <option>USD</option>
                <option>CNY</option>
              </select>
            </label>
            <label>
              账期天数
              <input
                type="number"
                min="0"
                value={carrierForm.payment_terms_days}
                onChange={(event) =>
                  setCarrierForm({
                    ...carrierForm,
                    payment_terms_days: event.target.value,
                  })
                }
              />
            </label>
            <div className="form-actions wide-field">
              <button className="primary" disabled={busy}>
                新增承运商
              </button>
            </div>
          </form>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>承运商</th>
                  <th>联系人</th>
                  <th>默认币种</th>
                  <th>账期</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {carriers.map((carrier) => (
                  <tr key={carrier.id}>
                    <td>
                      <b>{carrier.code}</b>
                      <small>{carrier.name}</small>
                    </td>
                    <td>
                      {carrier.contact_name || "—"}
                      <small>{carrier.email || carrier.phone || "—"}</small>
                    </td>
                    <td>{carrier.default_currency}</td>
                    <td>{carrier.payment_terms_days} 天</td>
                    <td>{carrier.active ? "启用" : "停用"}</td>
                    <td>
                      <button
                        type="button"
                        onClick={() => void toggleCarrier(carrier)}
                      >
                        {carrier.active ? "停用" : "启用"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Modal>
      )}
    </section>
  );
}
