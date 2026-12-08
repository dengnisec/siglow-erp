import { useEffect, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { all, api } from "../api";
import Modal from "../components/Modal";
import Notice from "../components/Notice";
import ProductMasterPage from "./ProductMasterPage";

type Field = {
  key: string;
  label: string;
  type?: string;
  options?: [string, string][];
  required?: boolean;
};
type Config = {
  title: string;
  endpoint: string;
  fields: Field[];
  columns: [string, string][];
  defaults: Record<string, string | boolean>;
};
type CustomerCategory = { id: number; code: string; name: string; active: boolean };
const configs: Record<string, Config> = {
  products: {
    title: "商品资料",
    endpoint: "/products/",
    columns: [
      ["sku", "SKU"],
      ["name_zh", "中文名"],
      ["name_it", "意大利文名"],
      ["base_uom", "单位"],
      ["wholesale_price", "批发价"],
      ["active", "启用"],
    ],
    defaults: {
      sku: "",
      ean: "",
      name_zh: "",
      name_it: "",
      name_en: "",
      base_uom: "PCS",
      units_per_case: "1",
      purchase_price: "0",
      wholesale_price: "0",
      vat_rate: "22",
      active: true,
    },
    fields: [
      { key: "sku", label: "SKU", required: true },
      { key: "ean", label: "EAN" },
      { key: "name_zh", label: "中文名称", required: true },
      { key: "name_it", label: "意大利文名称" },
      { key: "name_en", label: "英文名称" },
      { key: "base_uom", label: "单位" },
      { key: "units_per_case", label: "每箱数量", type: "number" },
      { key: "purchase_price", label: "采购价", type: "number" },
      { key: "wholesale_price", label: "批发价", type: "number" },
      { key: "vat_rate", label: "VAT %", type: "number" },
    ],
  },
  customers: {
    title: "客户资料",
    endpoint: "/customers/",
    columns: [
      ["code", "编码"],
      ["name", "名称"],
      ["legal_representative", "法定代表人"],
      ["category_name", "客户分类"],
      ["market", "市场"],
      ["vat_number", "VAT"],
      ["recipient_code", "SDI代码"],
      ["email", "邮箱"],
    ],
    defaults: {
      code: "",
      name: "",
      legal_representative: "",
      market: "chinese",
      vat_number: "",
      fiscal_code: "",
      recipient_code: "",
      pec: "",
      email: "",
      phone: "",
      billing_address: "",
      shipping_address: "",
      payment_terms_days: "0",
      category: "",
      active: true,
    },
    fields: [
      { key: "code", label: "客户编码", required: true },
      { key: "name", label: "客户名称", required: true },
      { key: "legal_representative", label: "法定代表人" },
      {
        key: "market",
        label: "市场",
        type: "select",
        options: [
          ["chinese", "华人市场"],
          ["italian", "意大利市场"],
        ],
      },
      { key: "vat_number", label: "VAT 税号" },
      { key: "fiscal_code", label: "税务代码" },
      { key: "recipient_code", label: "SDI 接收代码" },
      { key: "pec", label: "PEC 邮箱" },
      { key: "email", label: "普通邮箱", type: "email" },
      { key: "phone", label: "电话" },
      { key: "billing_address", label: "账单地址" },
      { key: "shipping_address", label: "默认送货地址" },
      { key: "payment_terms_days", label: "账期天数", type: "number" },
    ],
  },
  suppliers: {
    title: "供应商资料",
    endpoint: "/suppliers/",
    columns: [
      ["code", "编码"],
      ["name", "名称"],
      ["country", "国家"],
      ["email", "邮箱"],
      ["lead_time_days", "交期天数"],
      ["payment_method", "付款方式"],
      ["payment_terms_days", "付款账期"],
      ["active", "启用"],
    ],
    defaults: {
      code: "",
      name: "",
      country: "CN",
      email: "",
      phone: "",
      lead_time_days: "30",
      payment_method: "",
      payment_terms_days: "0",
      bank_name: "",
      bank_account: "",
      active: true,
    },
    fields: [
      { key: "code", label: "供应商编码", required: true },
      { key: "name", label: "供应商名称", required: true },
      { key: "country", label: "国家代码" },
      { key: "email", label: "邮箱", type: "email" },
      { key: "phone", label: "电话" },
      { key: "lead_time_days", label: "交期天数", type: "number" },
      { key: "payment_method", label: "付款方式" },
      { key: "payment_terms_days", label: "付款账期（天）", type: "number" },
      { key: "bank_name", label: "开户行" },
      { key: "bank_account", label: "银行账户" },
    ],
  },
};

export default function CatalogPage({
  kind,
  token,
}: {
  kind: string;
  token: string;
}) {
  if (kind === "products") return <ProductMasterPage token={token} />;
  return <SimpleCatalogPage kind={kind} token={token} />;
}

const marketLabels: Record<string, string> = {
  unknown: "未分类",
  chinese: "华人市场",
  italian: "意大利市场",
};
const displayValue = (key: string, value: unknown) =>
  key === "market"
    ? marketLabels[String(value)] || String(value || "—")
    : key === "active"
      ? value
        ? "启用"
        : "停用"
      : String(value ?? "—");
function SimpleCatalogPage({ kind, token }: { kind: string; token: string }) {
  const cfg = configs[kind];
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [customerCategories, setCustomerCategories] = useState<CustomerCategory[]>([]);
  const [form, setForm] = useState<Record<string, unknown>>(cfg.defaults);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const load = () =>
    all<Record<string, unknown>>(cfg.endpoint, token)
      .then(setRows)
      .catch((e) => setError(e.message));
  useEffect(() => {
    void load();
    if (kind === "customers") {
      void all<CustomerCategory>("/customer-categories/", token).then((items) =>
        setCustomerCategories(items.filter((item) => item.active)),
      );
    }
  }, [kind, token]);
  const edit = (row: Record<string, unknown>) => {
    setForm({ ...cfg.defaults, ...row });
    setOpen(true);
  };
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const id = form.id;
      await api(cfg.endpoint + (id ? `${id}/` : ""), token, {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(form),
      });
      setOpen(false);
      setNotice(id ? "记录已更新" : "记录已创建");
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <section className="panel table-panel">
      <div className="panel-head">
        <div>
          <span className="eyebrow">基础资料</span>
          <h2>{cfg.title}</h2>
        </div>
        <button
          className="primary"
          onClick={() => {
            setForm(cfg.defaults);
            setOpen(true);
          }}
        >
          <Plus size={16} />
          新建
        </button>
      </div>
      <Notice text={notice} />
      <Notice text={error} kind="error" />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {cfg.columns.map((c) => (
                <th key={c[0]}>{c[1]}</th>
              ))}
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={String(row.id ?? i)}>
                {cfg.columns.map((c) => (
                  <td key={c[0]}>{displayValue(c[0], row[c[0]])}</td>
                ))}
                <td>
                  <button className="table-action" onClick={() => edit(row)}>
                    <Pencil size={14} />
                    编辑
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <div className="empty">暂无数据</div>}
      </div>
      {open && (
        <Modal
          title={form.id ? `编辑${cfg.title}` : `新建${cfg.title}`}
          onClose={() => setOpen(false)}
        >
          <form className="form-grid" onSubmit={save}>
            {kind === "customers" && (
              <label>
                客户分类
                <select
                  value={String(form.category ?? "")}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      category: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                >
                  <option value="">未分类</option>
                  {customerCategories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.code} · {category.name}
                    </option>
                  ))}
                </select>
                <small className="field-hint">
                  分类决定默认价目表；客户单独设置的价目表优先级更高。
                </small>
              </label>
            )}
            {cfg.fields.map((f) => (
              <label key={f.key}>
                {f.label}
                {f.type === "select" ? (
                  <select
                    value={String(form[f.key] ?? "")}
                    onChange={(e) =>
                      setForm({ ...form, [f.key]: e.target.value })
                    }
                  >
                    {f.options?.map((o) => (
                      <option key={o[0]} value={o[0]}>
                        {o[1]}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    required={f.required}
                    type={f.type || "text"}
                    step="any"
                    value={String(form[f.key] ?? "")}
                    onChange={(e) =>
                      setForm({ ...form, [f.key]: e.target.value })
                    }
                  />
                )}
              </label>
            ))}
            <div className="form-actions">
              <button type="button" onClick={() => setOpen(false)}>
                取消
              </button>
              <button className="primary">保存</button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
