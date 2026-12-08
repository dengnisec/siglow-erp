import {
  Calculator,
  CheckCircle2,
  CircleDollarSign,
  History,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { all, api } from "../api";
import CrudWorkspace from "../components/CrudWorkspace";
import { dialog } from '../dialog'

const status = [
  { value: "active", label: "使用中" },
  { value: "idle", label: "闲置" },
  { value: "disposed", label: "已处置" },
];

type AssetSummary = {
  asset_count: number;
  active_count: number;
  idle_count: number;
  disposed_count: number;
  original_value: string;
  accumulated_depreciation: string;
  accumulated_impairment: string;
  net_book_value: string;
};

function FixedAssetDashboard({ token }: { token: string }) {
  const [summary, setSummary] = useState<AssetSummary | null>(null);
  const [error, setError] = useState("");
  async function load() {
    try {
      setSummary(await api<AssetSummary>("/fixed-assets/summary/", token));
      setError("");
    } catch (reason) {
      setError((reason as Error).message);
    }
  }
  useEffect(() => {
    void load();
  }, [token]);
  return (
    <section className="workflow-page">
      <header className="workflow-hero">
        <div>
          <span>ASSET DASHBOARD</span>
          <h2>固定资产管理看板</h2>
          <p>统一展示资产数量、原值、折旧、减值与账面净值；金额口径为 EUR。</p>
        </div>
        <button onClick={() => void load()}>刷新看板</button>
      </header>
      {error && <div className="notice error">{error}</div>}
      {summary && (
        <div className="workflow-kpis">
          <article>
            <small>资产总数</small>
            <strong>{summary.asset_count}</strong>
            <span>
              使用 {summary.active_count} · 闲置 {summary.idle_count} · 处置{" "}
              {summary.disposed_count}
            </span>
          </article>
          <article>
            <small>资产原值</small>
            <strong>{summary.original_value} €</strong>
            <span>固定资产入账原值</span>
          </article>
          <article>
            <small>累计折旧 / 减值</small>
            <strong>{summary.accumulated_depreciation} €</strong>
            <span>减值 {summary.accumulated_impairment} €</span>
          </article>
          <article>
            <small>账面净值</small>
            <strong>{summary.net_book_value} €</strong>
            <span>原值减累计折旧及减值</span>
          </article>
        </div>
      )}
    </section>
  );
}

export default function FixedAssetPage({ token }: { token: string }) {
  async function countAction(
    row: Record<string, unknown>,
    action: "start" | "record" | "submit" | "approve",
    reload: () => void,
  ) {
    let body: Record<string, unknown> = {};
    if (action === "record") {
      const lines = (row.lines || []) as Array<Record<string, unknown>>;
      if (!lines.length) {
        await dialog.alert("请先开始盘点任务生成清单。");
        return;
      }
      const observations = [];
      for (const line of lines) {
        const code = String(line.asset_code || "");
        const observed = await dialog.confirm(
          `${code} · ${line.asset_name}\n是否已找到实物？`,
        );
        observations.push({
          id: line.id,
          observed,
          observed_department: observed
            ? await dialog.prompt(
                `${code} 实盘部门`,
                String(line.expected_department || ""),
              ) || ""
            : "",
          observed_location: observed
            ? await dialog.prompt(
                `${code} 实盘位置`,
                String(line.expected_location || ""),
              ) || ""
            : "",
          observed_custodian: observed
            ? await dialog.prompt(
                `${code} 实盘保管人`,
                String(line.expected_custodian || ""),
              ) || ""
            : "",
          observed_status: observed ? line.expected_status : "idle",
          condition: observed
            ? await dialog.prompt(`${code} 实物状况`, "正常") || ""
            : "未找到",
        });
      }
      body = { lines: observations };
    }
    if (action === "approve") {
      body = {
        apply_differences: await dialog.confirm(
          "是否将已复核的盘点差异同步更新到资产卡片？",
        ),
      };
    }
    await api(`/fixed-asset-counts/${row.id}/${action}/`, token, {
      method: "POST",
      body: JSON.stringify(body),
    });
    reload();
  }
  async function approveAsset(
    row: Record<string, unknown>,
    reload: () => void,
  ) {
    const note = await dialog.prompt("审核意见", "资料核对通过") || "";
    await api(`/fixed-assets/${row.id}/approve/`, token, {
      method: "POST",
      body: JSON.stringify({ note }),
    });
    reload();
  }
  async function rejectAsset(row: Record<string, unknown>, reload: () => void) {
    const note = await dialog.prompt("驳回原因");
    if (!note) return;
    await api(`/fixed-assets/${row.id}/reject/`, token, {
      method: "POST",
      body: JSON.stringify({ note }),
    });
    reload();
  }
  async function postAcquisition(
    row: Record<string, unknown>,
    reload: () => void,
  ) {
    if (!await dialog.confirm("确认将资产购置价值过账到总账？重复操作会被幂等保护。"))
      return;
    await api(`/fixed-assets/${row.id}/post-acquisition/`, token, {
      method: "POST",
      body: "{}",
    });
    reload();
  }
  async function generate(row: Record<string, unknown>, reload: () => void) {
    const through = await dialog.prompt(
      "生成折旧至（YYYY-MM-DD）",
      new Date().toISOString().slice(0, 10),
    );
    if (!through) return;
    await api(`/fixed-assets/${row.id}/generate-depreciation/`, token, {
      method: "POST",
      body: JSON.stringify({ through_date: through }),
    });
    reload();
  }
  async function postNext(row: Record<string, unknown>, reload: () => void) {
    const items =
      (row.depreciations as
        | Array<{ id: number; status: string; period_date: string }>
        | undefined) || [];
    const next = items.find((item) => item.status === "draft");
    if (!next) {
      await dialog.alert("没有待过账折旧，请先生成折旧计划。");
      return;
    }
    if (!await dialog.confirm(`确认过账 ${next.period_date} 折旧？`)) return;
    await api(`/fixed-assets/${row.id}/post-depreciation/`, token, {
      method: "POST",
      body: JSON.stringify({ depreciation_id: next.id }),
    });
    reload();
  }
  async function reverseLast(row: Record<string, unknown>, reload: () => void) {
    const items =
      (row.depreciations as
        | Array<{ id: number; status: string; period_date: string }>
        | undefined) || [];
    const last = [...items].reverse().find((item) => item.status === "posted");
    if (!last) {
      await dialog.alert("没有可冲销的已过账折旧。");
      return;
    }
    const reason = await dialog.prompt(`请输入冲销 ${last.period_date} 折旧的原因`);
    if (!reason) return;
    await api(`/fixed-assets/${row.id}/reverse-depreciation/`, token, {
      method: "POST",
      body: JSON.stringify({ depreciation_id: last.id, reason }),
    });
    reload();
  }
  async function impair(row: Record<string, unknown>, reload: () => void) {
    const amount = await dialog.prompt("减值金额（EUR）");
    if (!amount) return;
    const reason = await dialog.prompt("减值原因");
    if (!reason) return;
    await api(`/fixed-assets/${row.id}/event/`, token, {
      method: "POST",
      body: JSON.stringify({
        event_type: "impairment",
        event_date: new Date().toISOString().slice(0, 10),
        amount,
        reason,
      }),
    });
    reload();
  }
  async function assetMovement(
    row: Record<string, unknown>,
    eventType: "assignment" | "return" | "transfer",
    reload: () => void,
  ) {
    const [departments, locations, users] = await Promise.all([
      all<Record<string, unknown>>(
        "/fixed-asset-departments/?active=true",
        token,
      ),
      all<Record<string, unknown>>(
        "/fixed-asset-locations/?active=true",
        token,
      ),
      all<Record<string, unknown>>("/team-members/", token),
    ]);
    const choose = async (
      title: string,
      rows: Array<Record<string, unknown>>,
      label: (item: Record<string, unknown>) => string,
    ) => {
      const answer = await dialog.prompt(
        `${title}\n${rows.map((item) => `${item.id}: ${label(item)}`).join("\n")}`,
      );
      return answer ? Number(answer) : null;
    };
    const payload: Record<string, unknown> = {
      event_type: eventType,
      event_date: new Date().toISOString().slice(0, 10),
      reason: await dialog.prompt("业务原因") || "",
    };
    if (!payload.reason) return;
    if (eventType !== "return") {
      const custodian = await choose("请选择保管人 ID", users, (item) =>
        String(item.display_name || item.username || ""),
      );
      if (!custodian) return;
      payload.to_custodian_user = custodian;
    }
    if (eventType === "transfer") {
      const department = await choose(
        "请选择目标部门 ID",
        departments,
        (item) => `${item.code} · ${item.name}`,
      );
      const location = await choose(
        "请选择目标位置 ID",
        locations,
        (item) => `${item.code} · ${item.name}`,
      );
      if (!department || !location) return;
      payload.to_department_master = department;
      payload.to_location_master = location;
    }
    await api(`/fixed-assets/${row.id}/event/`, token, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    reload();
  }
  async function dispose(row: Record<string, unknown>, reload: () => void) {
    const disposal_date = await dialog.prompt(
      "处置日期（YYYY-MM-DD）",
      new Date().toISOString().slice(0, 10),
    );
    if (!disposal_date) return;
    const reason = await dialog.prompt("处置原因");
    if (!reason) return;
    const proceeds = await dialog.prompt("处置收入", "0") || "0";
    const cost = await dialog.prompt("处置费用", "0") || "0";
    if (!await dialog.confirm("处置后资产核算基础将锁定，确认继续？")) return;
    await api(`/fixed-assets/${row.id}/dispose/`, token, {
      method: "POST",
      body: JSON.stringify({ disposal_date, reason, proceeds, cost }),
    });
    reload();
  }
  async function valueAdjustment(
    row: Record<string, unknown>,
    reload: () => void,
  ) {
    const amount = await dialog.prompt("价值调整金额（增加填正数，调减填负数）");
    if (!amount) return;
    const reason = await dialog.prompt("价值调整原因");
    if (!reason) return;
    await api(`/fixed-assets/${row.id}/value-adjustment/`, token, {
      method: "POST",
      body: JSON.stringify({
        event_date: new Date().toISOString().slice(0, 10),
        amount,
        reason,
      }),
    });
    reload();
  }
  async function partialDisposal(
    row: Record<string, unknown>,
    reload: () => void,
  ) {
    const original_value_portion = await dialog.prompt("本次部分报废对应的资产原值");
    if (!original_value_portion) return;
    const reason = await dialog.prompt("部分报废原因");
    if (!reason) return;
    const proceeds = await dialog.prompt("处置收入", "0") || "0";
    const cost = await dialog.prompt("处置费用", "0") || "0";
    await api(`/fixed-assets/${row.id}/partial-disposal/`, token, {
      method: "POST",
      body: JSON.stringify({
        event_date: new Date().toISOString().slice(0, 10),
        original_value_portion,
        proceeds,
        cost,
        reason,
      }),
    });
    reload();
  }
  async function splitAsset(row: Record<string, unknown>, reload: () => void) {
    const child_code = await dialog.prompt("拆分后的子资产编码");
    if (!child_code) return;
    const child_name =
      await dialog.prompt("子资产名称", String(row.name || "")) ||
      String(row.name || "");
    const original_value_portion = await dialog.prompt("转入子资产的原值");
    if (!original_value_portion) return;
    const reason = await dialog.prompt("拆分原因");
    if (!reason) return;
    await api(`/fixed-assets/${row.id}/split/`, token, {
      method: "POST",
      body: JSON.stringify({
        event_date: new Date().toISOString().slice(0, 10),
        child_code,
        child_name,
        original_value_portion,
        reason,
      }),
    });
    reload();
  }
  async function mergeAsset(row: Record<string, unknown>, reload: () => void) {
    const target_asset = await dialog.prompt("请输入目标资产的系统 ID");
    if (!target_asset) return;
    const reason = await dialog.prompt("合并原因");
    if (!reason) return;
    await api(`/fixed-assets/${row.id}/merge/`, token, {
      method: "POST",
      body: JSON.stringify({
        target_asset,
        event_date: new Date().toISOString().slice(0, 10),
        reason,
      }),
    });
    reload();
  }
  async function showLedger(row: Record<string, unknown>) {
    const events = (row.events || []) as Array<Record<string, unknown>>;
    const depreciations = (row.depreciations || []) as Array<
      Record<string, unknown>
    >;
    const lines = [
      "【资产事件】",
      ...events.map(
        (item) =>
          `${item.event_date} · ${item.event_type} · ${item.amount || 0} · ${item.reason || "—"}`,
      ),
      "",
      "【折旧计划】",
      ...depreciations.map(
        (item) => `${item.period_date} · ${item.amount} · ${item.status}`,
      ),
    ];
    await dialog.alert(lines.join("\n") || "暂无资产明细账记录");
  }
  return (
    <div className="fixed-asset-workspace">
      <FixedAssetDashboard token={token} />
      <CrudWorkspace
        token={token}
        endpoint="/fixed-asset-departments/"
        eyebrow="ASSET MASTER DATA"
        title="资产部门"
        description="统一维护固定资产归属部门；已被资产引用的部门不能删除。"
        createLabel="新增资产部门"
        fields={[
          { key: "code", label: "部门代码", required: true },
          { key: "name", label: "部门名称", required: true },
          {
            key: "active",
            label: "启用",
            type: "checkbox",
            defaultValue: true,
          },
        ]}
        columns={[
          { key: "code", label: "部门代码" },
          { key: "name", label: "部门名称" },
          { key: "active", label: "状态" },
        ]}
      />
      <CrudWorkspace
        token={token}
        endpoint="/fixed-asset-locations/"
        eyebrow="ASSET MASTER DATA"
        title="资产位置"
        description="统一维护固定资产所在地点及地址；已被资产引用的位置不能删除。"
        createLabel="新增资产位置"
        fields={[
          { key: "code", label: "位置代码", required: true },
          { key: "name", label: "位置名称", required: true },
          { key: "address", label: "详细地址", type: "textarea" },
          {
            key: "active",
            label: "启用",
            type: "checkbox",
            defaultValue: true,
          },
        ]}
        columns={[
          { key: "code", label: "位置代码" },
          { key: "name", label: "位置名称" },
          { key: "address", label: "详细地址" },
          { key: "active", label: "状态" },
        ]}
      />
      <CrudWorkspace
        token={token}
        endpoint="/fixed-assets/"
        eyebrow="FIXED ASSETS"
        title="固定资产"
        description="资产卡片、采购来源、折旧计划、领用调拨和处置损益统一留痕；正式资产禁止直接删除。"
        createLabel="新增资产"
        fields={[
          { key: "code", label: "资产编码", required: true },
          { key: "name", label: "资产名称", required: true },
          {
            key: "asset_category",
            label: "资产分类",
            type: "select",
            optionsEndpoint: "/fixed-asset-categories/",
            optionLabels: ["code", "name"],
          },
          {
            key: "acquisition_date",
            label: "购置日期",
            type: "date",
            required: true,
          },
          {
            key: "depreciation_start_date",
            label: "开始折旧日期",
            type: "date",
          },
          {
            key: "currency",
            label: "采购币种",
            type: "select",
            options: [
              { value: "EUR", label: "EUR" },
              { value: "USD", label: "USD" },
              { value: "CNY", label: "CNY" },
            ],
            defaultValue: "EUR",
          },
          { key: "original_currency_value", label: "原币金额", type: "number" },
          {
            key: "exchange_rate_to_eur",
            label: "兑EUR汇率",
            type: "number",
            defaultValue: 1,
          },
          {
            key: "original_value",
            label: "入账原值（EUR）",
            type: "number",
            required: true,
          },
          {
            key: "residual_value",
            label: "残值",
            type: "number",
            defaultValue: 0,
          },
          {
            key: "useful_life_months",
            label: "使用月数",
            type: "number",
            defaultValue: 60,
          },
          {
            key: "department_master",
            label: "归属部门",
            type: "select",
            optionsEndpoint: "/fixed-asset-departments/?active=true",
            optionLabels: ["code", "name"],
          },
          {
            key: "custodian_user",
            label: "保管人",
            type: "select",
            optionsEndpoint: "/team-members/",
            optionLabels: ["display_name", "username"],
          },
          {
            key: "location_master",
            label: "资产位置",
            type: "select",
            optionsEndpoint: "/fixed-asset-locations/?active=true",
            optionLabels: ["code", "name"],
          },
          { key: "department", label: "历史部门文本", advanced: true },
          { key: "custodian", label: "历史保管人文本", advanced: true },
          { key: "location", label: "历史位置文本", advanced: true },
          {
            key: "supplier",
            label: "供应商",
            type: "select",
            optionsEndpoint: "/suppliers/",
            optionLabels: ["code", "name"],
            advanced: true,
          },
          {
            key: "supplier_invoice",
            label: "供应商发票",
            type: "select",
            optionsEndpoint: "/supplier-invoices/",
            optionLabels: ["number", "supplier_name"],
            advanced: true,
          },
          { key: "serial_number", label: "序列号", advanced: true },
          { key: "barcode", label: "资产条码", advanced: true },
          { key: "image", label: "资产图片", type: "file", advanced: true },
          { key: "brand", label: "品牌", advanced: true },
          { key: "model_number", label: "型号", advanced: true },
          { key: "invoice_number", label: "外部发票号", advanced: true },
          {
            key: "warranty_until",
            label: "质保到期",
            type: "date",
            advanced: true,
          },
          {
            key: "status",
            label: "状态",
            type: "select",
            options: status,
            defaultValue: "active",
          },
          { key: "notes", label: "备注", type: "textarea" },
        ]}
        columns={[
          {
            key: "image",
            label: "图片",
            render: (row) =>
              row.image ? (
                <img
                  src={String(row.image)}
                  alt={String(row.name || "固定资产")}
                  style={{ width: 48, height: 48, objectFit: "contain" }}
                />
              ) : (
                "—"
              ),
          },
          { key: "code", label: "编码" },
          { key: "name", label: "名称" },
          { key: "category_name", label: "分类" },
          { key: "acquisition_date", label: "购置日期" },
          { key: "original_value", label: "原值EUR" },
          { key: "accumulated_depreciation", label: "累计折旧" },
          { key: "accumulated_impairment", label: "累计减值" },
          { key: "net_book_value", label: "账面净值" },
          { key: "monthly_depreciation", label: "月折旧" },
          { key: "department_name", label: "归属部门" },
          { key: "custodian_username", label: "保管人" },
          { key: "location_name", label: "资产位置" },
          { key: "status", label: "状态" },
          { key: "approval_status", label: "审核状态" },
        ]}
        extraActions={(row, reload) => (
          <>
            {row.approval_status === "draft" && (
              <button onClick={() => void approveAsset(row, reload)}>
                <CheckCircle2 size={14} />
                审核通过
              </button>
            )}
            {row.approval_status === "draft" && (
              <button onClick={() => void rejectAsset(row, reload)}>
                <XCircle size={14} />
                驳回
              </button>
            )}
            {row.status !== "disposed" && (
              <button onClick={() => void postAcquisition(row, reload)}>
                <CircleDollarSign size={14} />
                购置过账
              </button>
            )}
            {row.status !== "disposed" && (
              <button onClick={() => void generate(row, reload)}>
                <Calculator size={14} />
                生成折旧
              </button>
            )}
            {row.status !== "disposed" && (
              <button onClick={() => void postNext(row, reload)}>
                <History size={14} />
                过账折旧
              </button>
            )}
            {row.status !== "disposed" && (
              <button onClick={() => void reverseLast(row, reload)}>
                <History size={14} />
                冲销折旧
              </button>
            )}
            {row.status !== "disposed" && (
              <button onClick={() => void impair(row, reload)}>
                <CircleDollarSign size={14} />
                资产减值
              </button>
            )}
            {row.status !== "disposed" &&
              row.approval_status === "approved" && (
                <button
                  onClick={() => void assetMovement(row, "assignment", reload)}
                >
                  领用
                </button>
              )}
            {row.status !== "disposed" &&
              row.approval_status === "approved" && (
                <button
                  onClick={() => void assetMovement(row, "return", reload)}
                >
                  归还
                </button>
              )}
            {row.status !== "disposed" &&
              row.approval_status === "approved" && (
                <button
                  onClick={() => void assetMovement(row, "transfer", reload)}
                >
                  调拨
                </button>
              )}
            {row.status !== "disposed" &&
              row.approval_status === "approved" && (
                <button onClick={() => void valueAdjustment(row, reload)}>
                  价值调整
                </button>
              )}
            {row.status !== "disposed" &&
              row.approval_status === "approved" && (
                <button onClick={() => void partialDisposal(row, reload)}>
                  部分报废
                </button>
              )}
            {row.status !== "disposed" &&
              row.approval_status === "approved" && (
                <button onClick={() => void splitAsset(row, reload)}>
                  拆分资产
                </button>
              )}
            {row.status !== "disposed" &&
              row.approval_status === "approved" && (
                <button onClick={() => void mergeAsset(row, reload)}>
                  合并资产
                </button>
              )}
            <button onClick={() => showLedger(row)}>
              <History size={14} />
              明细账 / 时间线
            </button>
            {row.status !== "disposed" && (
              <button onClick={() => void dispose(row, reload)}>
                <CircleDollarSign size={14} />
                资产处置
              </button>
            )}
          </>
        )}
      />
      <CrudWorkspace
        token={token}
        endpoint="/fixed-asset-counts/"
        eyebrow="ASSET COUNT"
        title="固定资产盘点任务"
        description="先按部门或位置生成不可变盘点清单，逐项录入实盘后提交复核；差异只有在财务批准后才更新资产卡片。"
        createLabel="新建盘点任务"
        fields={[
          { key: "number", label: "任务编号", required: true },
          {
            key: "count_date",
            label: "盘点日期",
            type: "date",
            required: true,
          },
          { key: "department", label: "盘点部门（留空为全部）" },
          { key: "location", label: "盘点位置（留空为全部）" },
          { key: "notes", label: "说明", type: "textarea" },
        ]}
        columns={[
          { key: "number", label: "任务编号" },
          { key: "count_date", label: "盘点日期" },
          { key: "department", label: "部门范围" },
          { key: "location", label: "位置范围" },
          { key: "line_count", label: "清单项" },
          { key: "difference_count", label: "差异项" },
          { key: "status", label: "状态" },
        ]}
        extraActions={(row, reload) => (
          <>
            {row.status === "draft" && (
              <button onClick={() => void countAction(row, "start", reload)}>
                开始并生成清单
              </button>
            )}
            {row.status === "in_progress" && (
              <button onClick={() => void countAction(row, "record", reload)}>
                逐项录入实盘
              </button>
            )}
            {row.status === "in_progress" && (
              <button onClick={() => void countAction(row, "submit", reload)}>
                提交复核
              </button>
            )}
            {row.status === "submitted" && (
              <button onClick={() => void countAction(row, "approve", reload)}>
                复核差异并完成
              </button>
            )}
          </>
        )}
      />
    </div>
  );
}
