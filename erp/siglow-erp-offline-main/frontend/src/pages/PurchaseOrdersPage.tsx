import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Edit3,
  FileText,
  PackageCheck,
  Plus,
  Send,
  Ship,
  XCircle,
} from "lucide-react";
import { all, api, Page } from "../api";
import Modal from "../components/Modal";
import Notice from "../components/Notice";
import EmailActionButton from "../components/EmailActionButton";
import SearchableEntitySelect, { SearchableEntityMultiSelect } from '../components/SearchableEntitySelect'
import SearchableProductSelect from '../components/SearchableProductSelect'
import { Location, Product } from "../types";
import { dialog } from '../dialog'

type Supplier = { id: number; code: string; name: string; active: boolean };
type StorageBin = { id: number; code: string; location_code: string; bin_type: string; active: boolean };
type NewPurchaseLine = { product: number; quantity: string; unit_price: string; supplier_sku: string };

type PurchaseLine = {
  id: number;
  product: number;
  sku: string;
  product_name: string;
  quantity: string;
  received_quantity: string;
  outstanding_quantity: string;
  scheduled_quantity: string;
  unit_price: string;
  target_unit_price: string | null;
  price_tolerance_percent: string;
  supplier_sku: string;
  previous_sku: string;
  price_variance_percent: string | null;
  price_outside_tolerance: boolean;
};
type PurchaseOrder = {
  id: number;
  number: string;
  supplier: number;
  supplier_code: string;
  supplier_name: string;
  supplier_email: string;
  order_date: string;
  expected_date: string | null;
  currency: string;
  status: string;
  status_label: string;
  notes: string;
  total_value: string;
  outstanding_value: string;
  supplier_pi_number: string;
  supplier_pi_date: string | null;
  supplier_pi_confirmed: boolean;
  supplier_proformas: {id:number;number:string;revision:number;pi_date:string;status:string;status_label:string;currency:string;total_amount:string}[];
  price_exception_count: number;
  lines: PurchaseLine[];
};

const money = (value: number) =>
  new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" }).format(
    value || 0,
  );
const statusActions: Record<
  string,
  { status: string; label: string; icon: typeof CheckCircle2 }[]
> = {
  draft: [
    { status: "confirmed", label: "确认采购单", icon: CheckCircle2 },
    { status: "cancelled", label: "取消", icon: XCircle },
  ],
  confirmed: [
    { status: "sent", label: "标记已发送", icon: Send },
    { status: "cancelled", label: "取消", icon: XCircle },
  ],
  sent: [
    { status: "supplier_confirmed", label: "供应商已确认", icon: CheckCircle2 },
    { status: "cancelled", label: "取消", icon: XCircle },
  ],
  supplier_confirmed: [{ status: "cancelled", label: "取消", icon: XCircle }],
};

export default function PurchaseOrdersPage({
  token,
  onOpenInbound,
}: {
  token: string;
  onOpenInbound: () => void;
}) {
  const [orders, setOrders] = useState<PurchaseOrder[]>([]),
    [locations, setLocations] = useState<Location[]>([]),
    [storageBins, setStorageBins] = useState<StorageBin[]>([]),
    [suppliers, setSuppliers] = useState<Supplier[]>([]),
    [products, setProducts] = useState<Product[]>([]);
  const [showCreate, setShowCreate] = useState(false),
    [newOrder, setNewOrder] = useState({
      number: `PO-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${Date.now().toString().slice(-4)}`,
      supplier: 0,
      order_date: new Date().toISOString().slice(0, 10),
      expected_date: "",
      currency: "CNY",
      exchange_rate_to_eur: "1",
      notes: "",
      lines: [{ product: 0, quantity: "1", unit_price: "0", supplier_sku: "" }] as NewPurchaseLine[],
    });
  const [filter, setFilter] = useState("open"),
    [editing, setEditing] = useState<PurchaseOrder | null>(null),
    [inbound, setInbound] = useState<PurchaseOrder | null>(null);
  const [piOrder, setPiOrder] = useState<PurchaseOrder | null>(null),
    [piForm, setPiForm] = useState({
      supplier_pi_number: "",
      supplier_pi_date: new Date().toISOString().slice(0, 10),
      purchase_order_ids: [] as number[],
    });
  const [inboundQuantities, setInboundQuantities] = useState<
    Record<number, string>
  >({});
  const [busy, setBusy] = useState(""),
    [productLoading, setProductLoading] = useState(false),
    [notice, setNotice] = useState(""),
    [error, setError] = useState("");
  const [inboundForm, setInboundForm] = useState({
    reference: "",
    container_number: "",
    transport_mode: "sea",
    etd: "",
    eta: "",
    target_location: "",
    receiving_bin: "",
    notes: "",
  });
  const load = () =>
    api<Page<PurchaseOrder>>("/purchase-orders/?page_size=200", token).then((payload) => {
      setOrders(payload.results);
    });
  const loadReferences = () =>
    Promise.all([
      all<Location>("/locations/", token),
      all<StorageBin>("/storage-bins/?bin_type=buffer&active=true", token),
      all<Supplier>("/suppliers/", token),
    ]).then(([locationRows, binRows, supplierRows]) => {
      setLocations(locationRows);
      setStorageBins(binRows);
      setSuppliers(supplierRows.filter((item) => item.active));
    });
  const loadProducts = async () => {
    if (products.length || productLoading) return;
    setProductLoading(true);
    try {
      const productRows = await all<Product>("/products/?active=true", token);
      setProducts(productRows.filter((item) => item.active));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProductLoading(false);
    }
  };
  useEffect(() => {
    void load().catch((e) => setError(e.message));
    void loadReferences().catch((e) => setError(e.message));
  }, [token]);
  const visible = useMemo(
    () =>
      orders.filter(
        (order) =>
          filter === "all" ||
          (filter === "open"
            ? !["received", "cancelled"].includes(order.status)
            : order.status === filter),
      ),
    [orders, filter],
  );

  async function transition(order: PurchaseOrder, status: string) {
    if (
      status === "cancelled" &&
      !await dialog.confirm(`确认取消采购单 ${order.number}？`)
    )
      return;
    setBusy(`transition-${order.id}`);
    setError("");
    try {
      await api(`/purchase-orders/${order.id}/transition/`, token, {
        method: "POST",
        body: JSON.stringify({ status }),
      });
      setNotice(`${order.number} 状态已更新`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function createOrder(e: FormEvent) {
    e.preventDefault();
    setBusy("create");
    setError("");
    try {
      await api("/purchase-orders/", token, {
        method: "POST",
        body: JSON.stringify({
          ...newOrder,
          expected_date: newOrder.expected_date || null,
          lines: newOrder.lines,
        }),
      });
      setShowCreate(false);
      setNotice("采购单草稿已创建，可继续确认、发送供应商并登记供应商 PI。");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function saveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setBusy("edit");
    setError("");
    try {
      await api(`/purchase-orders/${editing.id}/`, token, {
        method: "PATCH",
        body: JSON.stringify({
          expected_date: editing.expected_date || null,
          notes: editing.notes,
          lines: editing.lines.map((line) => ({
            id: line.id,
            product: line.product,
            quantity: line.quantity,
            unit_price: line.unit_price,
            target_unit_price: line.target_unit_price || null,
            price_tolerance_percent: line.price_tolerance_percent,
            supplier_sku: line.supplier_sku,
            previous_sku: line.previous_sku,
          })),
        }),
      });
      setNotice(`${editing.number} 已保存`);
      setEditing(null);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function createInbound(e: FormEvent) {
    e.preventDefault();
    if (!inbound) return;
    setBusy("inbound");
    setError("");
    try {
      await api(`/purchase-orders/${inbound.id}/create-inbound/`, token, {
        method: "POST",
        body: JSON.stringify({
          ...inboundForm,
          target_location: inboundForm.target_location
            ? Number(inboundForm.target_location)
            : null,
          receiving_bin: inboundForm.receiving_bin
            ? Number(inboundForm.receiving_bin)
            : null,
          etd: inboundForm.etd || null,
          eta: inboundForm.eta || null,
          lines: inbound.lines.map((line) => ({
            id: line.id,
            quantity: inboundQuantities[line.id] || "0",
          })),
        }),
      });
      setNotice(`${inbound.number} 已创建在途货物`);
      setInbound(null);
      await load();
      onOpenInbound();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  function openInbound(order: PurchaseOrder) {
    setInboundForm({
      reference: `IN-${order.number}-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}`,
      container_number: "",
      transport_mode: "sea",
      etd: "",
      eta: order.expected_date || "",
      target_location: "",
      receiving_bin: "",
      notes: `采购单 ${order.number}`,
    });
    setInboundQuantities(
      Object.fromEntries(
        order.lines.map((line) => [
          line.id,
          String(
            Math.max(
              Number(line.outstanding_quantity) -
                Number(line.scheduled_quantity),
              0,
            ),
          ),
        ]),
      ),
    );
    setInbound(order);
  }
  function openPi(order: PurchaseOrder) {
    setPiOrder(order);
    setPiForm({
      supplier_pi_number: "",
      supplier_pi_date: new Date().toISOString().slice(0, 10),
      purchase_order_ids: [order.id],
    });
  }
  async function savePi(e: FormEvent) {
    e.preventDefault();
    if (!piOrder) return;
    setBusy("pi");
    setError("");
    try {
      await api(`/purchase-orders/${piOrder.id}/confirm-supplier-pi/`, token, {
        method: "POST",
        body: JSON.stringify(piForm),
      });
      setPiOrder(null);
      setNotice(`${piOrder.number} 的供应商 PI 已确认`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="panel table-panel purchase-workbench">
      <div className="panel-head">
        <div>
          <span className="eyebrow">采购控制</span>
          <h2>采购单管理</h2>
          <p>从采购确认、供应商回签到在途和收货，按未到数量持续跟踪。</p>
        </div>
        <button className="primary" onClick={() => { setShowCreate(true); void loadProducts(); }}>
          <Plus size={16} />手工新建采购单
        </button>
      </div>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <div className="purchase-filters">
        <button
          className={filter === "open" ? "active" : ""}
          onClick={() => setFilter("open")}
        >
          处理中
        </button>
        <button
          className={filter === "draft" ? "active" : ""}
          onClick={() => setFilter("draft")}
        >
          草稿
        </button>
        <button
          className={filter === "supplier_confirmed" ? "active" : ""}
          onClick={() => setFilter("supplier_confirmed")}
        >
          待发运
        </button>
        <button
          className={filter === "partially_received" ? "active" : ""}
          onClick={() => setFilter("partially_received")}
        >
          部分到货
        </button>
        <button
          className={filter === "received" ? "active" : ""}
          onClick={() => setFilter("received")}
        >
          已完成
        </button>
        <button
          className={filter === "all" ? "active" : ""}
          onClick={() => setFilter("all")}
        >
          全部
        </button>
      </div>
      {visible.map((order) => (
        <article className="purchase-card" key={order.id}>
          <div className="work-head">
            <div>
              <strong>{order.number}</strong>
              <span>
                {order.supplier_code} · {order.supplier_name} · 下单{" "}
                {order.order_date} · 预计到货 {order.expected_date || "未设置"}
              </span>
            </div>
            <div className="actions">
              <span className={`pill po-${order.status}`}>
                {order.status_label}
              </span>
              {order.status === "draft" && (
                <button onClick={() => setEditing(structuredClone(order))}>
                  <Edit3 size={15} />
                  编辑
                </button>
              )}
              {order.status !== "draft" && order.status !== "cancelled" && (
                <button
                  className={order.supplier_proformas?.length ? "" : "primary"}
                  onClick={() => openPi(order)}
                >
                  <FileText size={15} />
                  {order.supplier_proformas?.length ? `PI 历史（${order.supplier_proformas.length}）` : "登记供应商 PI"}
                </button>
              )}
              {statusActions[order.status]?.map((action) => {
                const Icon = action.icon;
                return (
                  <button
                    key={action.status}
                    className={action.status === "confirmed" ? "primary" : ""}
                    disabled={Boolean(busy)}
                    onClick={() => transition(order, action.status)}
                  >
                    <Icon size={15} />
                    {action.label}
                  </button>
                );
              })}
              {[
                "confirmed",
                "sent",
                "supplier_confirmed",
                "partially_received",
              ].includes(order.status) && (
                <button className="primary" onClick={() => openInbound(order)}>
                  <Ship size={15} />
                  创建在途
                </button>
              )}
              <EmailActionButton
                token={token}
                label="供应商邮件"
                context={{
                  entityType: "purchase_order",
                  entityId: order.id,
                  documentNumber: order.number,
                  recipient: order.supplier_email || "",
                  customerName: order.supplier_name,
                  subject: `Purchase Order ${order.number}`,
                  attachments: [
                    {
                      label: `${order.number}.pdf`,
                      kind: "purchase_order_pdf",
                    },
                  ],
                }}
              />
            </div>
          </div>
          <div className="purchase-summary">
            <span>
              采购金额 <b>{money(Number(order.total_value))}</b>
            </span>
            <span>
              未到金额 <b>{money(Number(order.outstanding_value))}</b>
            </span>
            <span>
              供应商 PI{" "}
              <b>
                {order.supplier_pi_confirmed
                  ? order.supplier_pi_number
                  : "待确认"}
              </b>
            </span>
            <span className={order.price_exception_count ? "warning" : ""}>
              价格异常 <b>{order.price_exception_count}</b>
            </span>
            <span>
              商品 <b>{order.lines.length}</b>
            </span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>SKU / 供应商 SKU</th>
                  <th>商品</th>
                  <th>采购数量</th>
                  <th>当前在途</th>
                  <th>已到货</th>
                  <th>未到</th>
                  <th>目标价</th>
                  <th>采购价 / 偏差</th>
                  <th>金额</th>
                </tr>
              </thead>
              <tbody>
                {order.lines.map((line) => (
                  <tr
                    key={line.id}
                    className={
                      line.price_outside_tolerance ? "row-warning" : ""
                    }
                  >
                    <td>
                      <b>{line.sku}</b>
                      <small>
                        {line.supplier_sku || "未设供应商 SKU"}
                        {line.previous_sku ? ` · 原 ${line.previous_sku}` : ""}
                      </small>
                    </td>
                    <td>{line.product_name}</td>
                    <td>{line.quantity}</td>
                    <td>{line.scheduled_quantity}</td>
                    <td>{line.received_quantity}</td>
                    <td>{line.outstanding_quantity}</td>
                    <td>
                      {line.target_unit_price
                        ? money(Number(line.target_unit_price))
                        : "—"}
                      <small>容差 {line.price_tolerance_percent}%</small>
                    </td>
                    <td>
                      <b>{money(Number(line.unit_price))}</b>
                      <small>
                        {line.price_variance_percent === null
                          ? "未设目标价"
                          : `${Number(line.price_variance_percent) > 0 ? "+" : ""}${line.price_variance_percent}%`}
                      </small>
                    </td>
                    <td>
                      {money(Number(line.quantity) * Number(line.unit_price))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </article>
      ))}
      {visible.length === 0 && <div className="empty">当前筛选没有采购单</div>}
      {showCreate && (
        <Modal title="手工新建采购单" onClose={() => setShowCreate(false)}>
          <form className="form-grid workflow-form" onSubmit={createOrder}>
            <label>采购单号<input required value={newOrder.number} onChange={(e) => setNewOrder({ ...newOrder, number: e.target.value })} /></label>
            <label>供应商<SearchableEntitySelect required clearable={false} value={newOrder.supplier||''} onChange={(value)=>setNewOrder({...newOrder,supplier:Number(value)})} options={suppliers.filter((item)=>item.active).map((item)=>({value:item.id,label:`${item.code} · ${item.name}`}))} placeholder="选择供应商" searchPlaceholder="搜索供应商编码或名称"/></label>
            <label>下单日期<input type="date" required value={newOrder.order_date} onChange={(e) => setNewOrder({ ...newOrder, order_date: e.target.value })} /></label>
            <label>预计到货<input type="date" value={newOrder.expected_date} onChange={(e) => setNewOrder({ ...newOrder, expected_date: e.target.value })} /></label>
            <label>采购币种<select value={newOrder.currency} onChange={(e) => setNewOrder({ ...newOrder, currency: e.target.value, exchange_rate_to_eur: e.target.value === "EUR" ? "1" : newOrder.exchange_rate_to_eur })}><option value="CNY">CNY 人民币</option><option value="EUR">EUR 欧元</option><option value="USD">USD 美元</option></select></label>
            <label>折 EUR 汇率<input type="number" min="0.000001" step="0.000001" required value={newOrder.exchange_rate_to_eur} onChange={(e) => setNewOrder({ ...newOrder, exchange_rate_to_eur: e.target.value })} /></label>
            <label className="wide-field">备注<input value={newOrder.notes} onChange={(e) => setNewOrder({ ...newOrder, notes: e.target.value })} /></label>
            <div className="wide-field table-wrap">{productLoading&&<div className="notice">商品目录正在后台读取，采购单列表不受影响。</div>}<table><thead><tr><th>商品</th><th>数量</th><th>采购单价</th><th>供应商 SKU</th><th /></tr></thead><tbody>{newOrder.lines.map((line, index) => <tr key={index}><td><SearchableProductSelect token={token} products={products} value={line.product||''} onChange={(product)=>{const lines=[...newOrder.lines];lines[index]={...line,product};setNewOrder({...newOrder,lines})}} placeholder={productLoading?"商品目录读取中":"选择采购商品"}/></td><td><input type="number" min="0.001" step="0.001" required value={line.quantity} onChange={(e) => { const lines = [...newOrder.lines]; lines[index] = { ...line, quantity: e.target.value }; setNewOrder({ ...newOrder, lines }) }} /></td><td><input type="number" min="0" step="0.0001" required value={line.unit_price} onChange={(e) => { const lines = [...newOrder.lines]; lines[index] = { ...line, unit_price: e.target.value }; setNewOrder({ ...newOrder, lines }) }} /></td><td><input value={line.supplier_sku} onChange={(e) => { const lines = [...newOrder.lines]; lines[index] = { ...line, supplier_sku: e.target.value }; setNewOrder({ ...newOrder, lines }) }} /></td><td><button type="button" disabled={newOrder.lines.length === 1} onClick={() => setNewOrder({ ...newOrder, lines: newOrder.lines.filter((_, i) => i !== index) })}>×</button></td></tr>)}</tbody></table></div>
            <button type="button" className="wide-field" onClick={() => setNewOrder({ ...newOrder, lines: [...newOrder.lines, { product: 0, quantity: "1", unit_price: "0", supplier_sku: "" }] })}><Plus size={14} />增加商品行</button>
            <div className="form-actions wide-field"><button type="button" onClick={() => setShowCreate(false)}>取消</button><button className="primary" disabled={Boolean(busy)}>创建草稿</button></div>
          </form>
        </Modal>
      )}
      {editing && (
        <Modal
          title={`编辑采购单 · ${editing.number}`}
          onClose={() => setEditing(null)}
        >
          <form onSubmit={saveEdit}>
            <div className="form-grid">
              <label>
                预计到货日期
                <input
                  type="date"
                  value={editing.expected_date || ""}
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      expected_date: e.target.value || null,
                    })
                  }
                />
              </label>
              <label className="wide-field">
                备注
                <input
                  value={editing.notes}
                  onChange={(e) =>
                    setEditing({ ...editing, notes: e.target.value })
                  }
                />
              </label>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>供应商 SKU</th>
                    <th>原 SKU</th>
                    <th>数量</th>
                    <th>目标价</th>
                    <th>容差 %</th>
                    <th>采购价</th>
                  </tr>
                </thead>
                <tbody>
                  {editing.lines.map((line, index) => (
                    <tr key={line.id}>
                      <td>{line.sku}</td>
                      <td>
                        <input
                          className="table-input"
                          value={line.supplier_sku}
                          onChange={(e) => {
                            const lines = [...editing.lines];
                            lines[index] = {
                              ...line,
                              supplier_sku: e.target.value,
                            };
                            setEditing({ ...editing, lines });
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="table-input"
                          value={line.previous_sku}
                          onChange={(e) => {
                            const lines = [...editing.lines];
                            lines[index] = {
                              ...line,
                              previous_sku: e.target.value,
                            };
                            setEditing({ ...editing, lines });
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="table-input"
                          type="number"
                          min="0.001"
                          step="0.001"
                          value={line.quantity}
                          onChange={(e) => {
                            const lines = [...editing.lines];
                            lines[index] = {
                              ...line,
                              quantity: e.target.value,
                            };
                            setEditing({ ...editing, lines });
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="table-input"
                          type="number"
                          min="0"
                          step="0.0001"
                          value={line.target_unit_price || ""}
                          onChange={(e) => {
                            const lines = [...editing.lines];
                            lines[index] = {
                              ...line,
                              target_unit_price: e.target.value || null,
                            };
                            setEditing({ ...editing, lines });
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="table-input"
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.price_tolerance_percent}
                          onChange={(e) => {
                            const lines = [...editing.lines];
                            lines[index] = {
                              ...line,
                              price_tolerance_percent: e.target.value,
                            };
                            setEditing({ ...editing, lines });
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="table-input"
                          type="number"
                          min="0"
                          step="0.0001"
                          value={line.unit_price}
                          onChange={(e) => {
                            const lines = [...editing.lines];
                            lines[index] = {
                              ...line,
                              unit_price: e.target.value,
                            };
                            setEditing({ ...editing, lines });
                          }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="form-actions">
              <button type="button" onClick={() => setEditing(null)}>
                取消
              </button>
              <button className="primary" disabled={Boolean(busy)}>
                保存
              </button>
            </div>
          </form>
        </Modal>
      )}
      {piOrder && (
        <Modal
          title={`供应商 PI · ${piOrder.number}`}
          onClose={() => setPiOrder(null)}
        >
          <form className="form-grid" onSubmit={savePi}>
            {piOrder.supplier_proformas?.length > 0 && <div className="wide-field notice"><b>历史版本</b>{piOrder.supplier_proformas.map(pi=><div key={pi.id}>{pi.number} · V{pi.revision} · {pi.pi_date} · {pi.status_label}</div>)}</div>}
            <label>
              供应商 PI 号
              <input
                required
                value={piForm.supplier_pi_number}
                onChange={(e) =>
                  setPiForm({ ...piForm, supplier_pi_number: e.target.value })
                }
              />
            </label>
            <label className="wide-field">
              关联采购订单（同一供应商，可多选）
              <SearchableEntityMultiSelect
                values={piForm.purchase_order_ids}
                onChange={(values) =>
                  setPiForm({
                    ...piForm,
                    purchase_order_ids: values.map(Number),
                  })
                }
                options={orders
                  .filter(
                    (item) =>
                      item.supplier === piOrder.supplier &&
                      !["draft", "cancelled"].includes(item.status),
                  )
                  .map((item) => ({
                    value: item.id,
                    label: item.number,
                    description: `${item.lines.length} 项 · ${item.status_label}`,
                  }))}
                placeholder="选择同一供应商的采购订单"
                searchPlaceholder="搜索采购单号或状态"
              />
              <small>一张 PI 可覆盖多个 PO；明细按采购行保存，不会覆盖其他 PO 关系。</small>
            </label>
            <label>
              PI 日期
              <input
                required
                type="date"
                value={piForm.supplier_pi_date}
                onChange={(e) =>
                  setPiForm({ ...piForm, supplier_pi_date: e.target.value })
                }
              />
            </label>
            <div className="wide-field notice">
              新增 PI 版本
              每次保存生成不可覆盖的新版本，并把上一已确认版本标记为已替代；不会自动收货或修改库存。
            </div>
            <div className="form-actions wide-field">
              <button type="button" onClick={() => setPiOrder(null)}>
                取消
              </button>
              <button className="primary" disabled={Boolean(busy)}>
                保存新 PI 版本
              </button>
            </div>
          </form>
        </Modal>
      )}
      {inbound && (
        <Modal
          title={`创建在途 · ${inbound.number}`}
          onClose={() => setInbound(null)}
        >
          <form className="form-grid" onSubmit={createInbound}>
            <label>
              在途批次号
              <input
                required
                value={inboundForm.reference}
                onChange={(e) =>
                  setInboundForm({ ...inboundForm, reference: e.target.value })
                }
              />
            </label>
            <label>
              柜号
              <input
                value={inboundForm.container_number}
                onChange={(e) =>
                  setInboundForm({
                    ...inboundForm,
                    container_number: e.target.value,
                  })
                }
              />
            </label>
            <label>
              运输方式
              <select
                value={inboundForm.transport_mode}
                onChange={(e) =>
                  setInboundForm({
                    ...inboundForm,
                    transport_mode: e.target.value,
                  })
                }
              >
                <option value="sea">海运</option>
                <option value="rail">铁路</option>
                <option value="air">空运</option>
                <option value="road">陆运</option>
              </select>
            </label>
            <label>
              目标仓库
              <SearchableEntitySelect
                required
                value={inboundForm.target_location}
                onChange={(value) =>
                  setInboundForm({
                    ...inboundForm,
                    target_location: String(value),
                    receiving_bin: "",
                  })
                }
                options={locations
                  .filter((l) => l.kind === "internal")
                  .map((l) => ({
                    value: l.id,
                    label: `${l.code} · ${l.name}`,
                  }))}
                placeholder="选择目标仓库"
                searchPlaceholder="搜索仓库编码或名称"
                clearable={false}
              />
            </label>
            <label>
              收货暂存位
              <SearchableEntitySelect
                required
                value={inboundForm.receiving_bin}
                onChange={(value) =>
                  setInboundForm({
                    ...inboundForm,
                    receiving_bin: String(value),
                  })
                }
                options={storageBins
                  .filter((bin) => {
                    const location = locations.find((item) => String(item.id) === inboundForm.target_location);
                    return bin.active && bin.bin_type === "buffer" && (!location || bin.location_code === location.code);
                  })
                  .map((bin) => ({ value: bin.id, label: bin.code }))}
                placeholder="选择收货缓冲库位"
                searchPlaceholder="搜索库位编码"
                clearable={false}
              />
            </label>
            <label>
              ETD
              <input
                type="date"
                value={inboundForm.etd}
                onChange={(e) =>
                  setInboundForm({ ...inboundForm, etd: e.target.value })
                }
              />
            </label>
            <label>
              ETA
              <input
                type="date"
                value={inboundForm.eta}
                onChange={(e) =>
                  setInboundForm({ ...inboundForm, eta: e.target.value })
                }
              />
            </label>
            <label className="wide-field">
              备注
              <input
                value={inboundForm.notes}
                onChange={(e) =>
                  setInboundForm({ ...inboundForm, notes: e.target.value })
                }
              />
            </label>
            <div className="wide-field table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>商品</th>
                    <th>未到</th>
                    <th>已安排</th>
                    <th>本次发运</th>
                  </tr>
                </thead>
                <tbody>
                  {inbound.lines.map((line) => (
                    <tr key={line.id}>
                      <td>{line.sku}</td>
                      <td>{line.product_name}</td>
                      <td>{line.outstanding_quantity}</td>
                      <td>{line.scheduled_quantity}</td>
                      <td>
                        <input
                          className="table-input"
                          type="number"
                          min="0"
                          max={Math.max(
                            Number(line.outstanding_quantity) -
                              Number(line.scheduled_quantity),
                            0,
                          )}
                          step="0.001"
                          value={inboundQuantities[line.id] || "0"}
                          onChange={(e) =>
                            setInboundQuantities({
                              ...inboundQuantities,
                              [line.id]: e.target.value,
                            })
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="wide-field purchase-inbound-note">
              <PackageCheck size={18} />
              <span>
                可以只填写本次实际发运数量；剩余数量后续可继续创建下一批在途。
              </span>
            </div>
            <div className="form-actions wide-field">
              <button type="button" onClick={() => setInbound(null)}>
                取消
              </button>
              <button className="primary" disabled={Boolean(busy)}>
                创建并进入在途管理
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
