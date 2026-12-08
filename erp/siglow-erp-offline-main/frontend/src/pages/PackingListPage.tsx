import { useEffect, useMemo, useState } from "react";
import { Download, PackageCheck, RefreshCcw, Save, Search } from "lucide-react";
import { api } from "../api";
import Notice from "../components/Notice";
import EmailActionButton from "../components/EmailActionButton";
import AuthenticatedProductImage from "../components/AuthenticatedProductImage";
import { loadAll, quoteQty } from "../quotation";
import { dialog } from "../dialog";
import { consumeSalesFlowFocus } from "../salesFlowFocus";

type Line = {
  id: number;
  product: number;
  product_image: string;
  sku_snapshot: string;
  description: string;
  quantity: string;
  units_per_carton: string;
  carton_count: number;
  net_weight_kg: string | null;
  gross_weight_kg: string | null;
  volume_cbm: string | null;
  dimensions_cm: string;
};
type CartonItem = { packing_line: number; product?: number; quantity: string };
type Carton = {
  id?: number;
  carton_number: string;
  sscc: string;
  pallet_number: string;
  net_weight_kg: string;
  gross_weight_kg: string;
  length_cm: string;
  width_cm: string;
  height_cm: string;
  volume_cbm?: string;
  label_printed: boolean;
  items: CartonItem[];
};
type Packing = {
  id: number;
  number: string;
  quotation_number: string;
  order_number: string | null;
  delivery_note_number: string | null;
  revision: number;
  customer_name_snapshot: string;
  shipping_address_snapshot: string;
  issue_date: string;
  status: string;
  status_label: string;
  notes: string;
  total_cartons: number;
  total_net_weight: string;
  total_gross_weight: string;
  total_volume: string;
  lines: Line[];
  cartons: Carton[];
};

export default function PackingListPage({ token }: { token: string }) {
  const [rows, setRows] = useState<Packing[]>([]),
    [selectedId, setSelectedId] = useState<number | null>(null),
    [draft, setDraft] = useState<Packing | null>(null),
    [search, setSearch] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [cartonPage, setCartonPage] = useState(1);
  const load = async () => {
    setLoading(true);
    try {
      const data = await loadAll<Packing>("/packing-lists/", token);
      setRows(data);
      const focus = consumeSalesFlowFocus("packing-lists");
      setSelectedId((id) =>
        focus?.entityId && data.some((x) => x.id === focus.entityId)
          ? focus.entityId
          : id && data.some((x) => x.id === id)
            ? id
            : (data[0]?.id ?? null),
      );
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load().catch((e) => setError(e.message));
  }, [token]);
  useEffect(() => {
    const item = rows.find((x) => x.id === selectedId);
    setDraft(item ? JSON.parse(JSON.stringify(item)) : null);
  }, [selectedId, rows]);
  const visible = useMemo(
    () =>
      rows.filter((x) =>
        `${x.number} ${x.customer_name_snapshot} ${x.quotation_number} ${x.order_number || ""} ${x.delivery_note_number || ""}`
          .toLowerCase()
          .includes(search.toLowerCase()),
      ),
    [rows, search],
  );
  const integrityIssues = useMemo(() => {
    if (!draft || draft.status === "draft") return [] as string[];
    const issues: string[] = [];
    if (draft.lines.some((item) => !item.dimensions_cm?.trim()))
      issues.push("部分商品行缺少实际单箱尺寸");
    if (draft.total_cartons > 0 && !(draft.cartons || []).length)
      issues.push("有总箱数但缺少逐箱 / SSCC 明细");
    if ((draft.cartons || []).length && draft.total_cartons !== draft.cartons.length)
      issues.push("总箱数与逐箱明细数量不一致");
    if (draft.lines.some((item) => !item.dimensions_cm?.trim() && Number(item.volume_cbm || 0) > 0))
      issues.push("存在无法由尺寸复算的历史体积");
    return issues;
  }, [draft]);
  function derivedVolume(item: Line) {
    const parts = item.dimensions_cm
      .trim()
      .split(/[xX×*]/)
      .map(Number);
    if (
      parts.length !== 3 ||
      parts.some((value) => !Number.isFinite(value) || value <= 0)
    )
      return null;
    return (
      (parts[0] * parts[1] * parts[2] * Number(item.carton_count || 0)) /
      1000000
    ).toFixed(4);
  }
  const displayedTotals = useMemo(() => {
    if (!draft || draft.status !== "draft") {
      return {
        cartons: draft?.total_cartons ?? 0,
        netWeight: draft?.total_net_weight ?? "0.000",
        grossWeight: draft?.total_gross_weight ?? "0.000",
        volume: draft?.total_volume ?? "0.0000",
      };
    }
    return {
      cartons: draft.lines.reduce((total, item) => total + Number(item.carton_count || 0), 0),
      netWeight: draft.lines.reduce((total, item) => total + Number(item.net_weight_kg || 0), 0).toFixed(3),
      grossWeight: draft.lines.reduce((total, item) => total + Number(item.gross_weight_kg || 0), 0).toFixed(3),
      volume: draft.lines.reduce((total, item) => total + Number(derivedVolume(item) ?? item.volume_cbm ?? 0), 0).toFixed(4),
    };
  }, [draft]);
  function line(index: number, patch: Partial<Line>) {
    if (!draft) return;
    const lines = [...draft.lines];
    const next = { ...lines[index], ...patch };
    next.volume_cbm = derivedVolume(next);
    lines[index] = next;
    setDraft({ ...draft, lines });
  }
  function cartonVolume(carton: Carton) {
    const values = [carton.length_cm, carton.width_cm, carton.height_cm].map(
      Number,
    );
    if (values.some((value) => !Number.isFinite(value) || value <= 0))
      return "";
    return ((values[0] * values[1] * values[2]) / 1000000).toFixed(4);
  }
  function updateCarton(index: number, patch: Partial<Carton>) {
    if (!draft) return;
    const cartons = [...(draft.cartons || [])];
    cartons[index] = { ...cartons[index], ...patch };
    setDraft({ ...draft, cartons });
  }
  function generateCartons() {
    if (!draft) return;
    const cartons: Carton[] = [];
    draft.lines.forEach((item) => {
      const count = Math.max(1, Number(item.carton_count || 1));
      const quantity = Number(item.quantity || 0);
      const net = Number(item.net_weight_kg || 0);
      const gross = Number(item.gross_weight_kg || 0);
      const dims = item.dimensions_cm
        .split(/[xX×*]/)
        .map((value) => value.trim());
      for (let index = 0; index < count; index += 1) {
        const allocated =
          index === count - 1
            ? quantity - Number((quantity / count).toFixed(3)) * (count - 1)
            : Number((quantity / count).toFixed(3));
        cartons.push({
          carton_number: "C" + String(cartons.length + 1).padStart(3, "0"),
          sscc: "",
          pallet_number: "",
          net_weight_kg: net > 0 ? (net / count).toFixed(3) : "",
          gross_weight_kg: gross > 0 ? (gross / count).toFixed(3) : "",
          length_cm: dims[0] || "",
          width_cm: dims[1] || "",
          height_cm: dims[2] || "",
          label_printed: false,
          items: [{ packing_line: item.id, quantity: String(allocated) }],
        });
      }
    });
    setDraft({ ...draft, cartons });
    setCartonPage(1);
    setNotice(
      "已生成 " +
        cartons.length +
        " 个逐箱明细，请核对箱号、SSCC、托盘和逐箱数据。",
    );
  }
  async function save() {
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      await api(`/packing-lists/${draft.id}/`, token, {
        method: "PATCH",
        body: JSON.stringify({
          issue_date: draft.issue_date,
          notes: draft.notes,
          lines: draft.lines.map((l) => ({
            id: l.id,
            carton_count: Number(l.carton_count),
            net_weight_kg: l.net_weight_kg || null,
            gross_weight_kg: l.gross_weight_kg || null,
            dimensions_cm: l.dimensions_cm,
          })),
          cartons: (draft.cartons || []).map((carton) => ({
            carton_number: carton.carton_number,
            sscc: carton.sscc,
            pallet_number: carton.pallet_number,
            net_weight_kg: carton.net_weight_kg,
            gross_weight_kg: carton.gross_weight_kg,
            length_cm: carton.length_cm,
            width_cm: carton.width_cm,
            height_cm: carton.height_cm,
            label_printed: carton.label_printed,
            items: carton.items.map((item) => ({
              packing_line: item.packing_line,
              quantity: item.quantity,
            })),
          })),
        }),
      });
      setNotice("实际装箱数据已保存");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function finalize() {
    if (!draft) return;
    const missing = draft.lines.some(
      (l) =>
        l.net_weight_kg == null ||
        l.net_weight_kg === "" ||
        l.gross_weight_kg == null ||
        l.gross_weight_kg === "" ||
        !l.dimensions_cm.trim(),
    );
    if (missing) {
      setError(
        "正式确认前，请填写每行实际箱数、净重、毛重和外箱尺寸；体积由系统计算。",
      );
      return;
    }
    if (!(draft.cartons || []).length) {
      setError(
        "正式确认前必须生成并核对逐箱明细，包括箱号、逐箱重量尺寸和每箱 SKU 数量。",
      );
      return;
    }
    if (
      !(await dialog.confirm(
        `确认装箱单 ${draft.number} 的实际数据并转为正式？`,
      ))
    )
      return;
    setBusy(true);
    try {
      await save();
      await api(`/packing-lists/${draft.id}/finalize/`, token, {
        method: "POST",
        body: "{}",
      });
      setNotice("装箱单已正式确认");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function download() {
    if (!draft) return;
    const res = await fetch(`/api/v1/packing-lists/${draft.id}/download-pdf/`, {
      headers: { Authorization: `Token ${token}` },
    });
    if (!res.ok) {
      setError("PDF 下载失败");
      return;
    }
    const blob = await res.blob(),
      url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = `${draft.number}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return (
    <section className="document-workbench">
      <header className="commercial-top">
        <div>
          <span className="eyebrow">装箱单控制</span>
          <h2>装箱单</h2>
          <p>
            装箱单只从 DDT
            实发批次生成；仓库填写实际箱数、重量与体积，确认后才可下载或发送正式单据。
          </p>
        </div>
        <button onClick={() => load()}>
          <RefreshCcw size={15} />
          刷新
        </button>
      </header>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <div className="document-toolbar">
        <Search size={16} />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜索装箱单、客户、订单或 DDT"
        />
        <span>共 {visible.length} 份</span>
      </div>
      <div className="document-master-detail">
        <div className="document-list packing-document-list">
          {visible.map((x) => (
            <button
              key={x.id}
              className={selectedId === x.id ? "active" : ""}
              onClick={() => setSelectedId(x.id)}
            >
              <span className="packing-list-copy">
                <b>{x.number}</b>
                <strong>{x.customer_name_snapshot}</strong>
                <small>{x.delivery_note_number || "历史单据"} · {x.issue_date}</small>
              </span>
              <span className="packing-list-side">
                <em className={`pill doc-${x.status}`}>{x.status_label}</em>
                <small>{x.total_cartons} 箱 · V{x.revision}</small>
              </span>
            </button>
          ))}
        </div>
        {loading ? (
          <div className="empty">正在读取装箱单…</div>
        ) : draft ? (
          <article className="document-detail packing-detail">
            <header>
              <div>
                <small>装箱单 · V{draft.revision}</small>
                <h3>{draft.number}</h3>
                <p>{draft.customer_name_snapshot}</p>
              </div>
              <span className={`pill doc-${draft.status}`}>
                {draft.status_label}
              </span>
            </header>
            <div className="document-actions">
              {draft.status === "finalized" && (
                <>
                  <button onClick={download}>
                    <Download size={15} />
                    下载 PDF
                  </button>
                  <EmailActionButton
                    token={token}
                    label="发送装箱单"
                    context={{
                      entityType: "packing_list",
                      entityId: draft.id,
                      documentNumber: draft.number,
                      customerName: draft.customer_name_snapshot,
                      subject: `Packing List ${draft.number}`,
                      attachments: [
                        {
                          label: `${draft.number}.pdf`,
                          kind: "packing_list_pdf",
                        },
                      ],
                    }}
                  />
                </>
              )}
              {draft.status === "draft" && (
                <>
                  <button onClick={generateCartons} disabled={busy}>
                    按箱数生成逐箱明细
                  </button>
                  <button onClick={save} disabled={busy}>
                    <Save size={15} />
                    保存实装
                  </button>
                  <button
                    className="primary"
                    onClick={finalize}
                    disabled={busy}
                  >
                    <PackageCheck size={15} />
                    确认正式
                  </button>
                </>
              )}
            </div>
            <div className="quote-detail-grid">
              <span>
                来源 DDT<b>{draft.delivery_note_number || "历史装箱单"}</b>
              </span>
              <span>
                销售订单<b>{draft.order_number || "尚未生成"}</b>
              </span>
              <span>
                开具日期<b>{draft.issue_date}</b>
              </span>
              <span>
                收货地址<b>{draft.shipping_address_snapshot || "未设置"}</b>
              </span>
            </div>
            {!!integrityIssues.length && (
              <div className="packing-integrity-warning" role="alert">
                <b>历史装箱数据待补录</b>
                <span>{integrityIssues.join("；")}。系统不会根据占位尺寸自动改写体积，请按实物资料复核。</span>
              </div>
            )}
            <div className="packing-lines">
              <div className="packing-row head">
                <span>SKU / 商品</span>
                <span>数量</span>
                <span>实际箱数</span>
                <span>净重合计 kg</span>
                <span>毛重合计 kg</span>
                <span>体积合计 m³</span>
                <span>单箱尺寸 cm</span>
              </div>
              {draft.lines.map((l, i) => (
                <div className="packing-row" key={l.id}>
                  <span className="packing-product-cell">
                    <AuthenticatedProductImage
                      url={l.product_image}
                      token={token}
                      alt={l.description}
                      className="packing-product-thumb"
                    />
                    <span>
                      <b>{l.sku_snapshot}</b>
                      <small>{l.description}</small>
                    </span>
                  </span>
                  <span>
                    {quoteQty(l.quantity)}
                    <small>{l.units_per_carton}/箱</small>
                  </span>
                  {draft.status === "draft" ? <input type="number" min="0" value={l.carton_count} onChange={(e) => line(i, { carton_count: Number(e.target.value) })}/> : <span className="packing-readonly-value">{l.carton_count || "—"}</span>}
                  {draft.status === "draft" ? <input type="number" min="0" step="0.001" value={l.net_weight_kg ?? ""} onChange={(e) => line(i, { net_weight_kg: e.target.value })}/> : <span className="packing-readonly-value">{l.net_weight_kg || "未记录"}</span>}
                  {draft.status === "draft" ? <input type="number" min="0" step="0.001" value={l.gross_weight_kg ?? ""} onChange={(e) => line(i, { gross_weight_kg: e.target.value })}/> : <span className="packing-readonly-value">{l.gross_weight_kg || "未记录"}</span>}
                  {draft.status === "draft" ? <input readOnly aria-label="系统计算体积" value={derivedVolume(l) ?? ""} title="按单箱长×宽×高×实际箱数自动计算"/> : <span className={`packing-readonly-value ${!l.dimensions_cm?.trim() && Number(l.volume_cbm || 0) > 0 ? "unverified" : ""}`}>{derivedVolume(l) ?? l.volume_cbm ?? "未记录"}</span>}
                  {draft.status === "draft" ? <input value={l.dimensions_cm} onChange={(e) => line(i, { dimensions_cm: e.target.value })} placeholder="例如 60×40×35"/> : <span className={`packing-readonly-value ${!l.dimensions_cm?.trim() ? "missing" : ""}`}>{l.dimensions_cm || "未记录"}</span>}
                </div>
              ))}
            </div>
            <section className="carton-workbench">
              <header>
                <div>
                  <b>逐箱 / 托盘 / SSCC</b>
                  <small>
                    每个箱号独立维护物理数据；同一箱可显示多个 SKU 分配。
                  </small>
                </div>
                <span>{(draft.cartons || []).length} 箱</span>
              </header>
              {(draft.cartons || []).length ? (
                <div className="carton-grid">
                  {(draft.cartons || [])
                    .slice((cartonPage - 1) * 20, cartonPage * 20)
                    .map((carton, visibleIndex) => {
                      const cartonIndex = (cartonPage - 1) * 20 + visibleIndex;
                      return (
                        <article
                          className="carton-card"
                          key={carton.carton_number + "-" + cartonIndex}
                        >
                          <div className="carton-card-title">
                            <input
                              aria-label="箱号"
                              disabled={draft.status !== "draft"}
                              value={carton.carton_number}
                              onChange={(event) =>
                                updateCarton(cartonIndex, {
                                  carton_number: event.target.value,
                                })
                              }
                            />
                            <label>
                              <input
                                type="checkbox"
                                disabled={draft.status !== "draft"}
                                checked={carton.label_printed}
                                onChange={(event) =>
                                  updateCarton(cartonIndex, {
                                    label_printed: event.target.checked,
                                  })
                                }
                              />
                              标签已打印
                            </label>
                          </div>
                          <div className="carton-fields">
                            <label>
                              SSCC
                              <input
                                disabled={draft.status !== "draft"}
                                value={carton.sscc}
                                maxLength={18}
                                placeholder="18位，可选"
                                onChange={(event) =>
                                  updateCarton(cartonIndex, {
                                    sscc: event.target.value,
                                  })
                                }
                              />
                            </label>
                            <label>
                              托盘号
                              <input
                                disabled={draft.status !== "draft"}
                                value={carton.pallet_number}
                                onChange={(event) =>
                                  updateCarton(cartonIndex, {
                                    pallet_number: event.target.value,
                                  })
                                }
                              />
                            </label>
                            <label>
                              净重 kg
                              <input
                                disabled={draft.status !== "draft"}
                                type="number"
                                step="0.001"
                                value={carton.net_weight_kg}
                                onChange={(event) =>
                                  updateCarton(cartonIndex, {
                                    net_weight_kg: event.target.value,
                                  })
                                }
                              />
                            </label>
                            <label>
                              毛重 kg
                              <input
                                disabled={draft.status !== "draft"}
                                type="number"
                                step="0.001"
                                value={carton.gross_weight_kg}
                                onChange={(event) =>
                                  updateCarton(cartonIndex, {
                                    gross_weight_kg: event.target.value,
                                  })
                                }
                              />
                            </label>
                            <label>
                              长 cm
                              <input
                                disabled={draft.status !== "draft"}
                                type="number"
                                value={carton.length_cm}
                                onChange={(event) =>
                                  updateCarton(cartonIndex, {
                                    length_cm: event.target.value,
                                  })
                                }
                              />
                            </label>
                            <label>
                              宽 cm
                              <input
                                disabled={draft.status !== "draft"}
                                type="number"
                                value={carton.width_cm}
                                onChange={(event) =>
                                  updateCarton(cartonIndex, {
                                    width_cm: event.target.value,
                                  })
                                }
                              />
                            </label>
                            <label>
                              高 cm
                              <input
                                disabled={draft.status !== "draft"}
                                type="number"
                                value={carton.height_cm}
                                onChange={(event) =>
                                  updateCarton(cartonIndex, {
                                    height_cm: event.target.value,
                                  })
                                }
                              />
                            </label>
                            <label>
                              体积 m³
                              <input readOnly value={cartonVolume(carton)} />
                            </label>
                          </div>
                          <div className="carton-items">
                            {(carton.items || []).map((item, itemIndex) => {
                              const source = draft.lines.find(
                                (value) =>
                                  value.id === Number(item.packing_line),
                              );
                              return (
                                <span
                                  key={
                                    String(item.packing_line) + "-" + itemIndex
                                  }
                                >
                                  <b>
                                    {source?.sku_snapshot ||
                                      "商品行 " + item.packing_line}
                                  </b>{" "}
                                  × {item.quantity}
                                </span>
                              );
                            })}
                          </div>
                        </article>
                      );
                    })}
                </div>
              ) : (
                <div className={`empty compact ${draft.status !== "draft" ? "packing-history-gap" : ""}`}>
                  {draft.status === "draft" ? "尚未建立逐箱明细。请先填写行级实装数据，再按箱数生成。" : "此历史单据未记录逐箱明细，当前无法核验箱号、SSCC 和体积来源。"}
                </div>
              )}
              {(draft.cartons || []).length > 20 && (
                <div className="carton-pagination">
                  <button
                    disabled={cartonPage <= 1}
                    onClick={() =>
                      setCartonPage((value) => Math.max(1, value - 1))
                    }
                  >
                    上一页
                  </button>
                  <span>
                    第 {cartonPage} /{" "}
                    {Math.ceil((draft.cartons || []).length / 20)} 页 · 每页20箱
                  </span>
                  <button
                    disabled={
                      cartonPage >= Math.ceil((draft.cartons || []).length / 20)
                    }
                    onClick={() =>
                      setCartonPage((value) =>
                        Math.min(
                          Math.ceil((draft.cartons || []).length / 20),
                          value + 1,
                        ),
                      )
                    }
                  >
                    下一页
                  </button>
                </div>
              )}
            </section>
            <div className="document-totals">
              <span>总箱数 {displayedTotals.cartons}</span>
              <span>净重 {displayedTotals.netWeight} kg</span>
              <span>毛重 {displayedTotals.grossWeight} kg</span>
              <strong>体积 {displayedTotals.volume} m³</strong>
            </div>
          </article>
        ) : (
          <div className="empty">尚未生成装箱单</div>
        )}
      </div>
    </section>
  );
}
