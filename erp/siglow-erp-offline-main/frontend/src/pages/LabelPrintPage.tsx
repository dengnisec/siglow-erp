import { FormEvent, useEffect, useRef, useState } from "react";
import { FileText, Plus, Printer, Search } from "lucide-react";
import { api, Page } from "../api";
import type { Product } from "../types";
import Notice from "../components/Notice";

type Template = {
  id: number;
  name: string;
  columns: number;
  rows: number;
  copies: number;
  show_qr: boolean;
  show_barcode: boolean;
  show_ean: boolean;
  show_uom: boolean;
  show_price: boolean;
  price_field: string;
  active: boolean;
};
export default function LabelPrintPage({ token }: { token: string }) {
  const [products, setProducts] = useState<Product[]>([]),
    [selected, setSelected] = useState<number[]>([]),
    [query, setQuery] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1),
    [total, setTotal] = useState(0),
    [loading, setLoading] = useState(true);
  const [templates, setTemplates] = useState<Template[]>([]),
    [templateId, setTemplateId] = useState(""),
    [showCreate, setShowCreate] = useState(false);
  const [layout, setLayout] = useState({
    name: "标准商品标签",
    columns: "2",
    rows: "5",
    copies: "1",
    show_qr: true,
    show_barcode: true,
    show_ean: true,
    show_uom: true,
    show_price: false,
    price_field: "retail_price",
  });
  const requestSequence = useRef(0);
  const loadTemplates = () =>
    api<Page<Template>>("/label-templates/?page_size=100", token)
      .then((result) => setTemplates(result.results))
      .catch((e) => setError(e.message));
  useEffect(() => {
    void loadTemplates();
  }, [token]);
  useEffect(() => setPage(1), [query]);
  useEffect(() => {
    const sequence = ++requestSequence.current;
    const timer = window.setTimeout(
      async () => {
        setLoading(true);
        try {
          const params = new URLSearchParams({
            page: String(page),
            page_size: "50",
            ordering: "sku",
          });
          if (query.trim()) params.set("search", query.trim());
          const result = await api<Page<Product>>(
            `/products/?${params.toString()}`,
            token,
          );
          if (sequence !== requestSequence.current) return;
          setProducts(result.results);
          setTotal(result.count);
          setError("");
        } catch (e) {
          if (sequence === requestSequence.current)
            setError((e as Error).message);
        } finally {
          if (sequence === requestSequence.current) setLoading(false);
        }
      },
      query.trim() ? 220 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [token, page, query]);
  const pageCount = Math.max(1, Math.ceil(total / 50));
  function toggle(id: number) {
    setSelected((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }
  async function print() {
    if (!selected.length) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/v1/products/print-labels/", {
        method: "POST",
        headers: {
          Authorization: `Token ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ids: selected,
          template_id: templateId || null,
          columns: Number(layout.columns),
          rows: Number(layout.rows),
          copies: Number(layout.copies),
        }),
      });
      if (!response.ok) {
        const body = await response
          .json()
          .catch(() => ({ detail: "标签生成失败" }));
        throw new Error(body.detail || "标签生成失败");
      }
      const url = URL.createObjectURL(await response.blob());
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function saveTemplate(e: FormEvent) {
    e.preventDefault();
    try {
      const item = await api<Template>("/label-templates/", token, {
        method: "POST",
        body: JSON.stringify({
          ...layout,
          columns: Number(layout.columns),
          rows: Number(layout.rows),
          copies: Number(layout.copies),
          active: true,
        }),
      });
      setTemplateId(String(item.id));
      setShowCreate(false);
      await loadTemplates();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <section className="panel table-panel label-print-page">
      <div className="panel-head">
        <div>
          <span className="eyebrow">仓储标签</span>
          <h2>商品标签模板与批量打印</h2>
          <p>保存可复用版式，自由选择二维码、条码、价格、EAN和装箱信息。</p>
        </div>
        <div className="actions">
          <button onClick={() => setShowCreate(true)}>
            <Plus size={16} />
            新建模板
          </button>
          <button
            className="primary"
            disabled={!selected.length || busy}
            onClick={() => void print()}
          >
            <Printer size={16} />
            生成 PDF（{selected.length}）
          </button>
        </div>
      </div>
      <Notice text={error} kind="error" />
      <div className="commercial-toolbar">
        <label className="search-box">
          <Search size={15} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索 SKU、EAN 或商品名称"
          />
        </label>
        <label>
          打印模板
          <select
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
          >
            <option value="">临时版式</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} · {t.columns}×{t.rows}
              </option>
            ))}
          </select>
        </label>
        {!templateId && (
          <>
            <label>
              每页列数
              <select
                value={layout.columns}
                onChange={(e) =>
                  setLayout({ ...layout, columns: e.target.value })
                }
              >
                <option>2</option>
                <option>3</option>
                <option>4</option>
              </select>
            </label>
            <label>
              每页行数
              <select
                value={layout.rows}
                onChange={(e) => setLayout({ ...layout, rows: e.target.value })}
              >
                <option>4</option>
                <option>5</option>
                <option>6</option>
                <option>8</option>
              </select>
            </label>
            <label>
              每款份数
              <input
                type="number"
                min="1"
                max="20"
                value={layout.copies}
                onChange={(e) =>
                  setLayout({ ...layout, copies: e.target.value })
                }
              />
            </label>
          </>
        )}
        <button
          disabled={!products.length}
          onClick={() =>
            setSelected((current) => [
              ...new Set([
                ...current,
                ...products.map((product) => product.id),
              ]),
            ])
          }
        >
          选择本页
        </button>
        <button onClick={() => setSelected([])}>清空</button>
        <span>
          共 {total} 款 · 已选 {selected.length}
        </span>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>选择</th>
              <th>SKU</th>
              <th>EAN</th>
              <th>商品</th>
              <th>单位 / 装箱</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            {products.map((product) => (
              <tr
                key={product.id}
                className={selected.includes(product.id) ? "selected" : ""}
              >
                <td>
                  <input
                    type="checkbox"
                    checked={selected.includes(product.id)}
                    onChange={() => toggle(product.id)}
                  />
                </td>
                <td>
                  <b>{product.sku}</b>
                </td>
                <td>{product.ean || "—"}</td>
                <td>{product.name_zh || product.name_it || product.name_en}</td>
                <td>
                  {product.base_uom} · 每箱 {product.units_per_case}
                </td>
                <td>{product.active ? "启用" : "停用"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {loading && (
          <div className="empty">
            <FileText />
            正在读取商品…
          </div>
        )}
        {!loading && !products.length && (
          <div className="empty">
            <FileText />
            没有符合条件的商品
          </div>
        )}
      </div>
      <div className="pagination">
        <button
          disabled={page <= 1 || loading}
          onClick={() => setPage((value) => Math.max(1, value - 1))}
        >
          上一页
        </button>
        <span>
          第 {page} / {pageCount} 页 · {total} 款
        </span>
        <button
          disabled={page >= pageCount || loading}
          onClick={() => setPage((value) => Math.min(pageCount, value + 1))}
        >
          下一页
        </button>
      </div>
      {showCreate && (
        <div className="modal-layer">
          <form className="modal-card workflow-form" onSubmit={saveTemplate}>
            <header>
              <h3>保存标签模板</h3>
              <button type="button" onClick={() => setShowCreate(false)}>
                关闭
              </button>
            </header>
            <div className="form-grid">
              <label>
                模板名称
                <input
                  required
                  value={layout.name}
                  onChange={(e) =>
                    setLayout({ ...layout, name: e.target.value })
                  }
                />
              </label>
              <label>
                列数
                <input
                  type="number"
                  min="1"
                  max="4"
                  value={layout.columns}
                  onChange={(e) =>
                    setLayout({ ...layout, columns: e.target.value })
                  }
                />
              </label>
              <label>
                行数
                <input
                  type="number"
                  min="1"
                  max="10"
                  value={layout.rows}
                  onChange={(e) =>
                    setLayout({ ...layout, rows: e.target.value })
                  }
                />
              </label>
              <label>
                默认份数
                <input
                  type="number"
                  min="1"
                  max="20"
                  value={layout.copies}
                  onChange={(e) =>
                    setLayout({ ...layout, copies: e.target.value })
                  }
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={layout.show_qr}
                  onChange={(e) =>
                    setLayout({ ...layout, show_qr: e.target.checked })
                  }
                />
                二维码
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={layout.show_barcode}
                  onChange={(e) =>
                    setLayout({ ...layout, show_barcode: e.target.checked })
                  }
                />
                条码
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={layout.show_ean}
                  onChange={(e) =>
                    setLayout({ ...layout, show_ean: e.target.checked })
                  }
                />
                EAN
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={layout.show_uom}
                  onChange={(e) =>
                    setLayout({ ...layout, show_uom: e.target.checked })
                  }
                />
                单位/装箱
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={layout.show_price}
                  onChange={(e) =>
                    setLayout({ ...layout, show_price: e.target.checked })
                  }
                />
                显示价格
              </label>
              <label>
                价格类型
                <select
                  value={layout.price_field}
                  onChange={(e) =>
                    setLayout({ ...layout, price_field: e.target.value })
                  }
                >
                  <option value="retail_price">零售价</option>
                  <option value="wholesale_price">批发价</option>
                  <option value="purchase_price">采购价</option>
                </select>
              </label>
            </div>
            <footer>
              <button className="primary">保存并选用</button>
            </footer>
          </form>
        </div>
      )}
    </section>
  );
}
