import { FormEvent, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  PackageCheck,
  RefreshCw,
  ScanLine,
  Search,
  TriangleAlert,
  X,
} from "lucide-react";
import { all, api } from "../api";
import AuthenticatedProductImage from "../components/AuthenticatedProductImage";
import Notice from "../components/Notice";
import { Picking, PickingLine } from "../types";
import { consumeSalesFlowFocus } from "../salesFlowFocus";

type DeliveryResult = { id: number; number: string; status: string };
type Filter = "all" | "draft" | "in_progress" | "exception" | "completed";

const qty = (value: string | number) =>
  Number(value || 0).toLocaleString("zh-CN", { maximumFractionDigits: 0 });
const when = (value: string | null) =>
  value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "—";
const exceptionOptions = [
  ["", "无异常"],
  ["shortage", "库存短缺"],
  ["damaged", "商品破损"],
  ["not_found", "未找到商品"],
  ["bin_mismatch", "库位不符"],
  ["other", "其他异常"],
];

export default function WarehousePage({ token }: { token: string }) {
  const [rows, setRows] = useState<Picking[]>([]),
    [selectedId, setSelectedId] = useState<number | null>(null);
  const [query, setQuery] = useState(""),
    [filter, setFilter] = useState<Filter>("all"),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(""),
    [loading, setLoading] = useState(true);
  const [completeOpen, setCompleteOpen] = useState(false),
    [ddtNumber, setDdtNumber] = useState(""),
    [issueDate, setIssueDate] = useState(new Date().toISOString().slice(0, 10));
  const [scanLineId, setScanLineId] = useState<number | null>(null),
    [scanToken, setScanToken] = useState(""),
    [scanBin, setScanBin] = useState(""),
    [scanQuantity, setScanQuantity] = useState("1");

  const load = async () => {
    setLoading(true);
    try {
      const data = await all<Picking>("/picking-lists/?page_size=500", token);
      setRows(data);
      const focus = consumeSalesFlowFocus("picking");
      setSelectedId((current) =>
        focus?.entityId && data.some((row) => row.id === focus.entityId)
          ? focus.entityId
          : current && data.some((row) => row.id === current)
            ? current
            : null,
      );
      setError("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, [token]);
  const selected = rows.find((row) => row.id === selectedId) || null;
  const metrics = useMemo(
    () => ({
      waiting: rows.filter((row) => row.status === "draft").length,
      working: rows.filter((row) => row.status === "in_progress").length,
      exception: rows.filter((row) =>
        row.lines.some((line) => Boolean(line.exception_code)),
      ).length,
      completed: rows.filter((row) => row.status === "completed").length,
    }),
    [rows],
  );
  const visible = useMemo(() => {
    const text = query.trim().toLowerCase();
    return rows.filter((row) => {
      const exception = row.lines.some((line) => Boolean(line.exception_code));
      const stateOk =
        filter === "all" ||
        (filter === "exception" ? exception : row.status === filter);
      const queryOk =
        !text ||
        [
          row.number,
          row.order_number,
          row.customer_name,
          row.customer_code,
          row.customer_po,
          row.location_code,
          ...row.lines.flatMap((line) => [
            line.sku,
            line.source_reference,
            line.ean,
            line.product_name,
          ]),
        ].some((value) => (value || "").toLowerCase().includes(text));
      return stateOk && queryOk;
    });
  }, [rows, query, filter]);

  function replace(item: Picking) {
    setRows((current) =>
      current.map((row) => (row.id === item.id ? item : row)),
    );
  }
  function updateLine(lineId: number, patch: Partial<PickingLine>) {
    if (!selected) return;
    replace({
      ...selected,
      lines: selected.lines.map((line) =>
        line.id === lineId ? { ...line, ...patch } : line,
      ),
    });
  }
  async function start() {
    if (!selected) return;
    setBusy("start");
    setError("");
    try {
      const item = await api<Picking>(
        `/picking-lists/${selected.id}/start/`,
        token,
        { method: "POST" },
      );
      replace(item);
      setNotice(`配货任务 ${item.number} 已开始`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function save(showNotice = true) {
    if (!selected) return null;
    setBusy("save");
    setError("");
    try {
      const item = await api<Picking>(
        `/picking-lists/${selected.id}/save-lines/`,
        token,
        {
          method: "POST",
          body: JSON.stringify({
            lines: selected.lines.map((line) => ({
              id: line.id,
              picked_quantity: line.picked_quantity || "0",
              lot_code: line.lot_code || "",
              expiry_date: line.expiry_date || null,
              storage_bin: line.storage_bin,
              exception_code: line.exception_code || "",
              exception_note: line.exception_note || "",
            })),
          }),
        },
      );
      replace(item);
      if (showNotice) setNotice("实配数量、批次和差异记录已保存");
      return item;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy("");
    }
  }
  async function scan(e: FormEvent) {
    e.preventDefault();
    if (!selected || !scanLineId) return;
    setBusy("scan");
    setError("");
    try {
      const item = await api<Picking>(
        `/picking-lists/${selected.id}/scan/`,
        token,
        {
          method: "POST",
          body: JSON.stringify({
            line_id: scanLineId,
            token: scanToken,
            bin_code: scanBin,
            quantity: scanQuantity,
          }),
        },
      );
      replace(item);
      setScanToken("");
      setNotice("扫码成功，实配数量已同步更新");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy("");
    }
  }
  function openComplete() {
    if (!selected) return;
    setDdtNumber(
      `DDT-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${selected.id}`,
    );
    setIssueDate(new Date().toISOString().slice(0, 10));
    setCompleteOpen(true);
  }
  async function complete() {
    if (!selected) return;
    const saved = await save(false);
    if (!saved) return;
    setBusy("complete");
    setError("");
    try {
      const note = await api<DeliveryResult>(
        `/picking-lists/${selected.id}/complete/`,
        token,
        {
          method: "POST",
          body: JSON.stringify({
            delivery_note_number: ddtNumber,
            issue_date: issueDate,
          }),
        },
      );
      setNotice(`配货已完成，已生成 DDT 草稿 ${note.number}`);
      setCompleteOpen(false);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  if (selected)
    return (
      <section className="picking-workbench picking-detail-page">
        <div className="picking-detail-head">
          <button
            className="back-button"
            onClick={() => {
              setSelectedId(null);
              setScanLineId(null);
            }}
          >
            <ArrowLeft size={16} />
            返回配货任务
          </button>
          <div>
            <span className="eyebrow">配货执行</span>
            <h2>{selected.number}</h2>
            <p>
              {selected.order_number} · {selected.customer_code}{" "}
              {selected.customer_name}
            </p>
          </div>
          <div className="actions">
            <span className={`pill picking-${selected.status}`}>
              {selected.status_label}
            </span>
            <button onClick={() => void load()}>
              <RefreshCw size={15} />
              刷新
            </button>
            {selected.status === "draft" && (
              <button
                className="primary"
                disabled={Boolean(busy)}
                onClick={() => void start()}
              >
                <PackageCheck size={15} />
                开始配货
              </button>
            )}
            {selected.status === "in_progress" && (
              <>
                <button disabled={Boolean(busy)} onClick={() => void save()}>
                  <ClipboardCheck size={15} />
                  保存进度
                </button>
                <button
                  className="primary"
                  disabled={Boolean(busy)}
                  onClick={openComplete}
                >
                  <CheckCircle2 size={15} />
                  完成本批配货
                </button>
              </>
            )}
          </div>
        </div>
        <Notice text={notice} />
        <Notice text={error} kind="error" />
        <div className="picking-order-summary">
          <div>
            <span>客户订单</span>
            <strong>{selected.order_number}</strong>
            <small>客户 PO：{selected.customer_po || "—"}</small>
          </div>
          <div>
            <span>配货仓库</span>
            <strong>{selected.location_code}</strong>
            <small>要求交期：{selected.requested_delivery_date || "—"}</small>
          </div>
          <div>
            <span>配货进度</span>
            <strong>
              {qty(selected.picked_total)} / {qty(selected.requested_total)}
            </strong>
            <i>
              <b style={{ width: `${selected.progress_percent}%` }} />
            </i>
          </div>
          <div>
            <span>操作记录</span>
            <strong>
              {selected.completed_by_name ||
                selected.started_by_name ||
                "尚未开始"}
            </strong>
            <small>
              {selected.completed_at
                ? `完成 ${when(selected.completed_at)}`
                : `开始 ${when(selected.started_at)}`}
            </small>
          </div>
        </div>
        {selected.status === "in_progress" && scanLineId && (
          <form className="picking-scanner" onSubmit={scan}>
            <div>
              <ScanLine size={21} />
              <span>
                <b>扫码配货</b>
                <small>
                  {selected.lines.find((line) => line.id === scanLineId)
                    ?.source_reference ||
                    selected.lines.find((line) => line.id === scanLineId)?.sku}
                </small>
              </span>
            </div>
            <label>
              库位代码/条码
              <input
                value={scanBin}
                onChange={(e) => setScanBin(e.target.value)}
                placeholder="可选；用于校验库位"
              />
            </label>
            <label>
              商品条码
              <input
                autoFocus
                required
                value={scanToken}
                onChange={(e) => setScanToken(e.target.value)}
                placeholder="扫描 SKU、货号或 EAN"
              />
            </label>
            <label>
              数量
              <input
                type="number"
                min="0.001"
                step="0.001"
                required
                value={scanQuantity}
                onChange={(e) => setScanQuantity(e.target.value)}
              />
            </label>
            <button className="primary" disabled={Boolean(busy)}>
              确认扫描
            </button>
            <button type="button" onClick={() => setScanLineId(null)}>
              <X size={15} />
            </button>
          </form>
        )}
        <div
          key={`detail-${selected.id}`}
          className="picking-line-table table-wrap"
        >
          <table>
            <thead>
              <tr>
                <th>商品</th>
                <th>库位</th>
                <th>单位/整箱</th>
                <th>应配</th>
                <th>已扫</th>
                <th>实配</th>
                <th>差异</th>
                <th>批次</th>
                <th>有效期</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {selected.lines.map((line) => {
                const editable = selected.status === "in_progress" && !busy;
                const difference =
                  Number(line.requested_quantity) -
                  Number(line.picked_quantity);
                return (
                  <tr
                    key={line.id}
                    className={
                      difference > 0 && line.exception_code
                        ? "picking-row-warning"
                        : ""
                    }
                  >
                    <td>
                      <div className="picking-product">
                        <AuthenticatedProductImage
                          url={line.product_image}
                          token={token}
                          alt={line.product_name}
                        />
                        <span>
                          <strong>{line.source_reference || line.sku}</strong>
                          <b>{line.product_name}</b>
                          <small>
                            SKU {line.sku}
                            {line.ean ? ` · EAN ${line.ean}` : ""}
                          </small>
                        </span>
                      </div>
                    </td>
                    <td>
                      <b>
                        {line.zone_code && line.bin_code
                          ? `${line.zone_code} / ${line.bin_code}`
                          : line.bin_code || "未指定"}
                      </b>
                    </td>
                    <td>
                      {line.base_uom}
                      <small className="cell-note">
                        {line.units_per_case > 1
                          ? `${line.units_per_case}/箱`
                          : "单件"}
                      </small>
                    </td>
                    <td>
                      <strong>{qty(line.requested_quantity)}</strong>
                    </td>
                    <td>
                      {qty(line.scanned_quantity)}
                      <small className="cell-note">
                        {line.last_scanned_at
                          ? when(line.last_scanned_at)
                          : "尚未扫码"}
                      </small>
                    </td>
                    <td>
                      <strong>{qty(line.picked_quantity)}</strong>
                      {editable && (
                        <small className="cell-note">
                          请使用右侧扫码操作累计实配数量
                        </small>
                      )}
                    </td>
                    <td>
                      {editable ? (
                        <div className="picking-exception">
                          <select
                            aria-label={`${line.source_reference || line.sku} 差异原因`}
                            value={line.exception_code || ""}
                            onChange={(e) =>
                              updateLine(line.id, {
                                exception_code: e.target.value,
                              })
                            }
                          >
                            {exceptionOptions.map(([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            ))}
                          </select>
                          {line.exception_code && (
                            <input
                              aria-label={`${line.source_reference || line.sku} 差异说明`}
                              value={line.exception_note || ""}
                              onChange={(e) =>
                                updateLine(line.id, {
                                  exception_note: e.target.value,
                                })
                              }
                              placeholder={`差异 ${qty(difference)}`}
                            />
                          )}
                        </div>
                      ) : difference > 0 ? (
                        <span className="picking-exception-text">
                          <TriangleAlert size={14} />
                          {line.exception_label || "未登记"} · {qty(difference)}
                        </span>
                      ) : (
                        "无差异"
                      )}
                    </td>
                    <td>
                      {editable ? (
                        <input
                          required={line.requires_lot_tracking}
                          aria-label={`${line.source_reference || line.sku} 批次${line.requires_lot_tracking ? "（必填）" : ""}`}
                          value={line.lot_code || ""}
                          onChange={(e) =>
                            updateLine(line.id, { lot_code: e.target.value })
                          }
                          placeholder={
                            line.requires_lot_tracking
                              ? "必填批次/LOT"
                              : "批次/LOT"
                          }
                        />
                      ) : (
                        line.lot_code || "—"
                      )}
                    </td>
                    <td>
                      {editable ? (
                        <input
                          required={line.requires_expiry_date}
                          type="date"
                          aria-label={`${line.source_reference || line.sku} 有效期${line.requires_expiry_date ? "（必填）" : ""}`}
                          value={line.expiry_date || ""}
                          onChange={(e) =>
                            updateLine(line.id, {
                              expiry_date: e.target.value || null,
                            })
                          }
                        />
                      ) : (
                        line.expiry_date || "—"
                      )}
                    </td>
                    <td>
                      {selected.status === "in_progress" ? (
                        <button
                          onClick={() => {
                            setScanLineId(line.id);
                            setScanBin(line.bin_code || "");
                          }}
                        >
                          <ScanLine size={14} />
                          扫码此商品
                        </button>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {selected.status === "completed" && (
          <div className="picking-complete-strip">
            <CheckCircle2 />
            <div>
              <strong>本批配货已完成</strong>
              <span>
                DDT：{selected.delivery_note_number || "未关联"} · 完成人：
                {selected.completed_by_name || "—"} ·{" "}
                {when(selected.completed_at)}
              </span>
            </div>
          </div>
        )}
        {completeOpen && (
          <div className="modal-backdrop">
            <div className="modal picking-complete-modal">
              <header>
                <div>
                  <h3>完成本批配货并生成 DDT 草稿</h3>
                  <p>
                    系统将锁定本张配货单；少配商品必须登记差异原因，未配数量会回到订单待配余额。
                  </p>
                </div>
                <button
                  className="icon-btn"
                  onClick={() => setCompleteOpen(false)}
                >
                  <X />
                </button>
              </header>
              <div className="picking-review-grid">
                <span>
                  <small>应配合计</small>
                  <strong>{qty(selected.requested_total)}</strong>
                </span>
                <span>
                  <small>实配合计</small>
                  <strong>{qty(selected.picked_total)}</strong>
                </span>
                <span>
                  <small>差异</small>
                  <strong>
                    {qty(
                      Number(selected.requested_total) -
                        Number(selected.picked_total),
                    )}
                  </strong>
                </span>
              </div>
              <label>
                DDT 草稿编号
                <input
                  required
                  value={ddtNumber}
                  onChange={(e) => setDdtNumber(e.target.value)}
                />
              </label>
              <label>
                单据日期
                <input
                  type="date"
                  required
                  value={issueDate}
                  onChange={(e) => setIssueDate(e.target.value)}
                />
              </label>
              <div className="picking-shipping">
                <b>送货地址</b>
                <span>
                  {selected.shipping_address || "客户资料未填写送货地址"}
                </span>
              </div>
              <div className="form-actions">
                <button onClick={() => setCompleteOpen(false)}>返回检查</button>
                <button
                  className="primary"
                  disabled={!ddtNumber || Boolean(busy)}
                  onClick={() => void complete()}
                >
                  <CheckCircle2 size={16} />
                  确认完成并生成 DDT
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    );

  return (
    <section className="panel table-panel picking-workbench">
      <div className="panel-head">
        <div>
          <span className="eyebrow">仓库配货</span>
          <h2>仓库配货工作台</h2>
          <p>按订单执行拣货、扫码、差异登记和复核；完成后生成本批 DDT 草稿。</p>
        </div>
        <button onClick={() => void load()}>
          <RefreshCw size={15} />
          刷新任务
        </button>
      </div>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <div className="picking-metrics">
        <button
          className={filter === "draft" ? "active" : ""}
          onClick={() => setFilter("draft")}
        >
          <PackageCheck />
          <span>
            待配货<strong>{metrics.waiting}</strong>
            <small>等待仓库领取</small>
          </span>
        </button>
        <button
          className={filter === "in_progress" ? "active" : ""}
          onClick={() => setFilter("in_progress")}
        >
          <Clock3 />
          <span>
            配货中<strong>{metrics.working}</strong>
            <small>正在执行</small>
          </span>
        </button>
        <button
          className={`warning ${filter === "exception" ? "active" : ""}`}
          onClick={() => setFilter("exception")}
        >
          <TriangleAlert />
          <span>
            存在差异<strong>{metrics.exception}</strong>
            <small>需要复核</small>
          </span>
        </button>
        <button
          className={filter === "completed" ? "active" : ""}
          onClick={() => setFilter("completed")}
        >
          <CheckCircle2 />
          <span>
            已完成<strong>{metrics.completed}</strong>
            <small>只读归档</small>
          </span>
        </button>
      </div>
      <div className="picking-toolbar">
        <label>
          <Search size={16} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索配货单、订单、客户、货号、SKU 或 EAN"
          />
        </label>
        {(
          [
            ["all", "全部"],
            ["draft", "待配货"],
            ["in_progress", "配货中"],
            ["exception", "有差异"],
            ["completed", "已完成"],
          ] as [Filter, string][]
        ).map(([value, label]) => (
          <button
            key={value}
            className={filter === value ? "active" : ""}
            onClick={() => setFilter(value)}
          >
            {label}
          </button>
        ))}
        <span>共 {visible.length} 张</span>
      </div>
      <div key={`list-${filter}-${query}`} className="table-wrap">
        <table className="picking-task-table">
          <thead>
            <tr>
              <th>配货任务</th>
              <th>客户/订单</th>
              <th>仓库</th>
              <th>交期</th>
              <th>商品</th>
              <th>数量进度</th>
              <th>差异</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const exceptions = row.lines.filter((line) =>
                Boolean(line.exception_code),
              ).length;
              return (
                <tr key={row.id} onClick={() => setSelectedId(row.id)}>
                  <td>
                    <strong>{row.number}</strong>
                    <small>创建 {when(row.created_at)}</small>
                  </td>
                  <td>
                    <b>{row.customer_name}</b>
                    <small>
                      {row.order_number}
                      {row.customer_po ? ` · PO ${row.customer_po}` : ""}
                    </small>
                  </td>
                  <td>{row.location_code}</td>
                  <td>{row.requested_delivery_date || "—"}</td>
                  <td>{row.line_count}</td>
                  <td>
                    <div className="picking-mini-progress">
                      <span>
                        {qty(row.picked_total)} / {qty(row.requested_total)}
                      </span>
                      <i>
                        <b style={{ width: `${row.progress_percent}%` }} />
                      </i>
                    </div>
                  </td>
                  <td>
                    {exceptions ? (
                      <span className="picking-alert">
                        <TriangleAlert size={13} />
                        {exceptions} 项
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    <span className={`pill picking-${row.status}`}>
                      {row.status_label}
                    </span>
                  </td>
                  <td>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedId(row.id);
                      }}
                    >
                      {row.status === "completed" ? "查看记录" : "进入配货"}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {loading && (
          <div className="empty">
            <Boxes size={30} />
            <span>正在读取配货任务…</span>
          </div>
        )}
        {!loading && visible.length === 0 && (
          <div className="empty">
            <Boxes size={30} />
            <span>没有符合条件的配货任务</span>
          </div>
        )}
      </div>
    </section>
  );
}
