import { useState } from "react";
import { CheckCircle2, Send, XCircle } from "lucide-react";
import CrudWorkspace from "../components/CrudWorkspace";
import { api } from "../api";
import { dialog } from '../dialog'

const invoiceStatus = [
  { value: "draft", label: "草稿" },
  { value: "approved", label: "已审核" },
  { value: "partially_paid", label: "部分付款" },
  { value: "paid", label: "已付清" },
  { value: "cancelled", label: "已取消" },
];
export default function PayablesPage({ token }: { token: string }) {
  const [tab, setTab] = useState<"invoice" | "request" | "payment">("invoice");
  return (
    <div>
      <div className="subtabs">
        <button
          className={tab === "invoice" ? "active" : ""}
          onClick={() => setTab("invoice")}
        >
          供应商发票
        </button>
        <button
          className={tab === "request" ? "active" : ""}
          onClick={() => setTab("request")}
        >
          付款申请
        </button>
        <button
          className={tab === "payment" ? "active" : ""}
          onClick={() => setTab("payment")}
        >
          付款记录
        </button>
      </div>
      {tab === "invoice" && (
        <CrudWorkspace
          token={token}
          endpoint="/supplier-invoices/"
          eyebrow="ACCOUNTS PAYABLE"
          title="应付账款"
          description="登记供应商发票、采购关联、到期日和付款余额，形成采购到付款闭环。"
          createLabel="登记供应商发票"
          fields={[
            { key: "number", label: "发票号", required: true },
            {
              key: "supplier",
              label: "供应商",
              type: "select",
              required: true,
              optionsEndpoint: "/suppliers/",
              optionLabels: ["code", "name"],
            },
            {
              key: "purchase_orders",
              label: "采购单（可多选）",
              type: "multiselect",
              optionsEndpoint: "/purchase-orders/",
              optionLabels: ["number", "supplier_name"],
            },
            {
              key: "inbound_receipts",
              label: "到货/收货单（可多选）",
              type: "multiselect",
              optionsEndpoint: "/inbound-receipts/",
              optionLabels: ["number"],
            },
            {
              key: "logistics_charges",
              label: "物流费用（可多选）",
              type: "multiselect",
              optionsEndpoint: "/logistics-charges/",
              optionLabels: ["document_number", "carrier_name"],
            },
            {
              key: "invoice_date",
              label: "发票日期",
              type: "date",
              required: true,
            },
            { key: "due_date", label: "到期日", type: "date" },
            { key: "currency", label: "币种", defaultValue: "EUR" },
            {
              key: "net_amount",
              label: "未税金额",
              type: "number",
              defaultValue: 0,
            },
            {
              key: "vat_amount",
              label: "VAT",
              type: "number",
              defaultValue: 0,
            },
            {
              key: "total_amount",
              label: "总额",
              type: "number",
              required: true,
            },
            {
              key: "exchange_rate_to_eur",
              label: "兑EUR汇率",
              type: "number",
              defaultValue: 1,
            },
            {
              key: "status",
              label: "状态",
              type: "select",
              options: invoiceStatus,
              defaultValue: "draft",
            },
            { key: "notes", label: "备注", type: "textarea" },
          ]}
          columns={[
            { key: "number", label: "发票号" },
            { key: "supplier_name", label: "供应商" },
            { key: "invoice_date", label: "日期" },
            { key: "due_date", label: "到期日" },
            { key: "total_amount", label: "总额" },
            { key: "paid_amount", label: "已付" },
            { key: "outstanding_amount", label: "待付" },
            { key: "status", label: "状态" },
          ]}
        />
      )}
      {tab === "request" && (
        <CrudWorkspace
          token={token}
          endpoint="/payment-requests/"
          eyebrow="PAYMENT APPROVAL"
          title="付款申请"
          description="付款必须先提交、审批，再由财务登记实际付款；驳回和审批意见全程留痕。"
          createLabel="新建付款申请"
          fields={[
            { key: "number", label: "申请号", required: true },
            {
              key: "supplier_invoice",
              label: "供应商发票",
              type: "select",
              required: true,
              optionsEndpoint: "/supplier-invoices/",
              optionLabels: ["number", "supplier_name"],
            },
            {
              key: "requested_amount",
              label: "申请金额",
              type: "number",
              required: true,
            },
            {
              key: "requested_date",
              label: "申请日期",
              type: "date",
              required: true,
            },
            { key: "planned_payment_date", label: "计划付款日", type: "date" },
            { key: "reason", label: "付款原因", type: "textarea" },
          ]}
          columns={[
            { key: "number", label: "申请号" },
            { key: "supplier_name", label: "供应商" },
            { key: "supplier_invoice_number", label: "发票" },
            { key: "requested_amount", label: "申请金额" },
            { key: "paid_amount", label: "已付" },
            { key: "outstanding_amount", label: "剩余可付" },
            { key: "planned_payment_date", label: "计划付款" },
            { key: "approval_count", label: "已批级数" },
            { key: "required_approvals", label: "所需级数" },
            { key: "status", label: "状态" },
          ]}
          extraActions={(row, reload) => (
            <>
              {row.status === "draft" && (
                <button
                  onClick={async () => {
                    await api(`/payment-requests/${row.id}/submit/`, token, {
                      method: "POST",
                    });
                    reload();
                  }}
                >
                  <Send size={14} />
                  提交
                </button>
              )}
              {row.status === "pending" && (
                <button
                  onClick={async () => {
                    const note = await dialog.prompt("审批意见", "同意") || "";
                    await api(`/payment-requests/${row.id}/approve/`, token, {
                      method: "POST",
                      body: JSON.stringify({ review_note: note }),
                    });
                    reload();
                  }}
                >
                  <CheckCircle2 size={14} />
                  批准一级
                </button>
              )}
              {row.status === "pending" && (
                <button
                  onClick={async () => {
                    const reason = await dialog.prompt("驳回原因");
                    if (!reason) return;
                    await api(`/payment-requests/${row.id}/reject/`, token, {
                      method: "POST",
                      body: JSON.stringify({ review_note: reason }),
                    });
                    reload();
                  }}
                >
                  <XCircle size={14} />
                  驳回
                </button>
              )}
              {row.status === "pending" && (
                <button
                  onClick={async () => {
                    await api(
                      `/payment-requests/${row.id}/prepare-dingtalk/`,
                      token,
                      { method: "POST", body: JSON.stringify({}) },
                    );
                    await dialog.alert(
                      "仅已创建钉钉审批任务；必须在接口中心录入真实审批回执后才计入审批级数。",
                    );
                    reload();
                  }}
                >
                  <Send size={14} />
                  准备钉钉审批
                </button>
              )}
            </>
          )}
        />
      )}
      {tab === "payment" && (
        <CrudWorkspace
          token={token}
          endpoint="/supplier-payments/"
          eyebrow="PAYMENT EXECUTION"
          title="供应商付款"
          description="登记实际付款并核销供应商发票；保存后同步现金银行账。"
          createLabel="登记付款"
          fields={[
            { key: "number", label: "付款号", required: true },
            {
              key: "supplier",
              label: "供应商",
              type: "select",
              required: true,
              optionsEndpoint: "/suppliers/",
              optionLabels: ["code", "name"],
            },
            {
              key: "payment_request",
              label: "付款申请",
              type: "select",
              optionsEndpoint: "/payment-requests/?status=approved",
              optionLabels: ["number", "supplier_name"],
            },
            {
              key: "payment_date",
              label: "付款日期",
              type: "date",
              required: true,
            },
            { key: "amount", label: "金额", type: "number", required: true },
            { key: "currency", label: "币种", defaultValue: "EUR" },
            { key: "method", label: "方式", defaultValue: "bank" },
            { key: "reference", label: "银行参考号" },
            { key: "notes", label: "备注", type: "textarea" },
          ]}
          columns={[
            { key: "number", label: "付款号" },
            { key: "supplier_name", label: "供应商" },
            { key: "payment_date", label: "日期" },
            { key: "amount", label: "金额" },
            { key: "currency", label: "币种" },
            { key: "method", label: "方式" },
            { key: "reference", label: "参考号" },
          ]}
        />
      )}{" "}
    </div>
  );
}
