import { useEffect, useMemo, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Edit3, Plus, RefreshCcw, Search, X } from "lucide-react";
import { all, api, Page } from "../api";

type Row = Record<string, unknown>;
export type Option = { value: string | number; label: string };
export type Field = {
  key: string;
  label: string;
  type?:
    | "text"
    | "password"
    | "hidden"
    | "number"
    | "date"
    | "textarea"
    | "select"
    | "multiselect"
    | "checkbox"
    | "file";
  required?: boolean;
  options?: Option[];
  optionsEndpoint?: string;
  optionValue?: string;
  optionLabels?: string[];
  defaultValue?: unknown;
  placeholder?: string;
  advanced?: boolean;
  autoComplete?: string;
};
export type Column = {
  key: string;
  label: string;
  render?: (row: Row) => ReactNode;
};

function text(value: unknown) {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}
function optionLabel(row: Row, keys: string[]) {
  return keys
    .map((key) => text(row[key]))
    .filter((value) => value !== "—")
    .join(" · ");
}

export default function CrudWorkspace({
  token,
  title,
  eyebrow,
  description,
  endpoint,
  fields,
  columns,
  createLabel = "新建",
  submitLabel = "保存",
  readOnly = false,
  serverPagination = false,
  extraActions,
  afterSave,
}: {
  token: string;
  title: string;
  eyebrow: string;
  description: string;
  endpoint: string;
  fields: Field[];
  columns: Column[];
  createLabel?: string;
  submitLabel?: string;
  readOnly?: boolean;
  serverPagination?: boolean;
  extraActions?: (row: Row, reload: () => void) => ReactNode;
  afterSave?: (row: Row) => Promise<void>;
}) {
  const [rows, setRows] = useState<Row[]>([]),
    [query, setQuery] = useState(""),
    [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1),
    [total, setTotal] = useState(0);
  const [editing, setEditing] = useState<Row | null>(null),
    [form, setForm] = useState<Record<string, unknown>>({}),
    [error, setError] = useState("");
  const [options, setOptions] = useState<Record<string, Option[]>>({});
  async function load() {
    setLoading(true);
    setError("");
    try {
      if (serverPagination) {
        const separator = endpoint.includes("?") ? "&" : "?";
        const params = new URLSearchParams({ page: String(page), page_size: "50" });
        if (query.trim()) params.set("search", query.trim());
        const result = await api<Page<Row>>(`${endpoint}${separator}${params.toString()}`, token);
        setRows(result.results);
        setTotal(result.count);
      } else {
        const result = await all<Row>(endpoint, token);
        setRows(result);
        setTotal(result.length);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    if (!serverPagination) {
      void load();
      return;
    }
    const timer = window.setTimeout(() => void load(), 220);
    return () => window.clearTimeout(timer);
  }, [endpoint, token, serverPagination, page, query]);
  useEffect(() => { setPage(1); }, [query, endpoint]);
  useEffect(() => {
    fields
      .filter((field) => field.optionsEndpoint)
      .forEach(async (field) => {
        try {
          const result = await all<Row>(field.optionsEndpoint!, token);
          setOptions((previous) => ({
            ...previous,
            [field.key]: result.map((row) => ({
              value: String(row[field.optionValue || "id"]),
              label: optionLabel(row, field.optionLabels || ["name", "code"]),
            })),
          }));
        } catch {
          setOptions((previous) => ({ ...previous, [field.key]: [] }));
        }
      });
  }, [endpoint, token]);
  const visible = useMemo(() => {
    if (serverPagination) return rows;
    const needle = query.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter((row) =>
      JSON.stringify(row).toLowerCase().includes(needle),
    );
  }, [rows, query, serverPagination]);
  const pageCount = Math.max(1, Math.ceil(total / 50));
  function open(row?: Row) {
    const initial: Record<string, unknown> = {};
    fields.forEach((field) => {
      initial[field.key] =
        field.type === "file"
          ? ""
          : (row?.[field.key] ??
            field.defaultValue ??
            (field.type === "checkbox" ? false : field.type === "multiselect" ? [] : ""));
    });
    setForm(initial);
    setEditing(row || {});
    setError("");
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    const id = editing?.id;
    const payload = Object.fromEntries(
      Object.entries(form).filter(
        ([, value]) => value !== "" && value !== undefined && (!Array.isArray(value) || value.length > 0),
      ),
    );
    try {
      const hasFile = fields.some(
        (field) => field.type === "file" && payload[field.key] instanceof File,
      );
      let body: BodyInit;
      if (hasFile) {
        const data = new FormData();
        Object.entries(payload).forEach(([key, value]) =>
          data.append(key, value instanceof File ? value : String(value)),
        );
        body = data;
      } else body = JSON.stringify(payload);
      const saved = await api<Row>(`${endpoint}${id ? `${id}/` : ""}`, token, {
        method: id ? "PATCH" : "POST",
        body,
      });
      if (afterSave) await afterSave(saved);
      setEditing(null);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  function renderField(field: Field) {
    if (field.type === "hidden") return null;
    return (
      <label
        key={field.key}
        className={field.type === "textarea" ? "wide" : ""}
      >
        <span>
          {field.label}
          {field.required ? " *" : ""}
        </span>
        {field.type === "textarea" ? (
          <textarea
            required={field.required}
            value={String(form[field.key] ?? "")}
            onChange={(e) => setForm({ ...form, [field.key]: e.target.value })}
          />
        ) : field.type === "select" ? (
          <select
            required={field.required}
            value={String(form[field.key] ?? "")}
            onChange={(e) => setForm({ ...form, [field.key]: e.target.value })}
          >
            <option value="">请选择</option>
            {(field.options || options[field.key] || []).map((option) => (
              <option key={String(option.value)} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : field.type === "multiselect" ? (
          <select
            multiple
            required={field.required}
            value={((Array.isArray(form[field.key]) ? form[field.key] : []) as unknown[]).map(String)}
            onChange={(e) =>
              setForm({
                ...form,
                [field.key]: Array.from(e.target.selectedOptions, (option) => option.value),
              })
            }
          >
            {(field.options || options[field.key] || []).map((option) => (
              <option key={String(option.value)} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : field.type === "checkbox" ? (
          <input
            type="checkbox"
            checked={Boolean(form[field.key])}
            onChange={(e) =>
              setForm({ ...form, [field.key]: e.target.checked })
            }
          />
        ) : field.type === "file" ? (
          <input
            type="file"
            accept="image/*"
            required={field.required && !editing?.id}
            onChange={(e) =>
              setForm({ ...form, [field.key]: e.target.files?.[0] || "" })
            }
          />
        ) : (
          <input
            type={field.type || "text"}
            required={field.required}
            autoComplete={field.autoComplete}
            placeholder={field.placeholder}
            value={String(form[field.key] ?? "")}
            onChange={(e) => setForm({ ...form, [field.key]: e.target.value })}
          />
        )}
      </label>
    );
  }
  return (
    <section className="workflow-page">
      <header className="workflow-hero">
        <div>
          <span>{eyebrow}</span>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
        {!readOnly && (
          <button className="primary" onClick={() => open()}>
            <Plus size={16} />
            {createLabel}
          </button>
        )}
      </header>
      <div className="workflow-kpis">
        <article>
          <small>全部记录</small>
          <strong>{serverPagination ? total : rows.length}</strong>
          <span>当前模块</span>
        </article>
        <article>
          <small>筛选结果</small>
          <strong>{visible.length}</strong>
          <span>随搜索更新</span>
        </article>
        <article>
          <small>数据状态</small>
          <strong>{loading ? "读取中" : "已同步"}</strong>
          <span>来自系统数据库</span>
        </article>
      </div>
      <div className="workflow-toolbar">
        <label>
          <Search size={17} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`搜索${title}`}
          />
        </label>
        <button onClick={load}>
          <RefreshCcw size={16} />
          刷新
        </button>
      </div>
      {error && <div className="notice error">{error}</div>}
      <div className="workflow-table">
        <table>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column.key}>{column.label}</th>
              ))}
              {(!readOnly || extraActions) && <th>操作</th>}
            </tr>
          </thead>
          <tbody>
            {visible.map((row, index) => (
              <tr key={String(row.id ?? index)}>
                {columns.map((column) => (
                  <td key={column.key}>
                    {column.render ? column.render(row) : text(row[column.key])}
                  </td>
                ))}
                {(!readOnly || extraActions) && (
                  <td>
                    <div className="row-actions">
                      {!readOnly && (
                        <button onClick={() => open(row)}>
                          <Edit3 size={14} />
                          编辑
                        </button>
                      )}
                      {extraActions?.(row, load)}
                    </div>
                  </td>
                )}
              </tr>
            ))}
            {!loading && !visible.length && (
              <tr>
                <td colSpan={columns.length + 1} className="empty-cell">
                  暂无记录，可按业务需要新建。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {serverPagination && total > 0 && (
        <div className="product-pagination" aria-label="分页">
          <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((value) => Math.max(1, value - 1))}>上一页</button>
          <span>第 {page} / {pageCount} 页 · 共 {total.toLocaleString("zh-CN")} 条</span>
          <button type="button" disabled={page >= pageCount || loading} onClick={() => setPage((value) => Math.min(pageCount, value + 1))}>下一页</button>
        </div>
      )}
      {editing && (
        <div
          className="modal-layer"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setEditing(null);
          }}
        >
          <form className="modal-card workflow-form" onSubmit={save}>
            <header>
              <div>
                <small>{editing.id ? "编辑记录" : "新建记录"}</small>
                <h3>{title}</h3>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => setEditing(null)}
              >
                <X size={18} />
              </button>
            </header>
            <div className="form-grid">
              {fields.filter((field) => !field.advanced).map(renderField)}
            </div>
            {fields.some((field) => field.advanced) && (
              <details className="advanced-fields">
                <summary>高级设置</summary>
                <div className="form-grid">
                  {fields.filter((field) => field.advanced).map(renderField)}
                </div>
              </details>
            )}
            {error && <div className="notice error">{error}</div>}
            <footer>
              <button type="button" onClick={() => setEditing(null)}>
                取消
              </button>
              <button className="primary">{submitLabel}</button>
            </footer>
          </form>
        </div>
      )}
    </section>
  );
}
