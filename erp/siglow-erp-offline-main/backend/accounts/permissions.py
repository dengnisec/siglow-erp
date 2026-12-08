from rest_framework.permissions import BasePermission, SAFE_METHODS


ADMIN = "ERP Administrators"
SALES = "ERP Sales"
WAREHOUSE = "ERP Warehouse"
PURCHASING = "ERP Purchasing"
FINANCE = "ERP Finance"
FINANCE_SUPERVISOR = "ERP Finance Supervisor"
CASHIER = "ERP Cashier"
ADMIN_OFFICE = "ERP Administration"
READ_ONLY = "ERP Read Only"
ROLE_NAMES = {
    ADMIN, SALES, WAREHOUSE, PURCHASING, FINANCE, FINANCE_SUPERVISOR,
    CASHIER, ADMIN_OFFICE, READ_ONLY,
}

WRITE_ACCESS = {
    SALES: {"customer", "customer-address", "customer-category", "sales-order", "proforma", "quotation", "sales-contract", "import-batch", "sales-return", "price-list", "price-list-item", "promotion", "promotion-item", "approval-request", "document-attachment", "email-thread", "inbound-email", "outbound-email", "email-template"},
    WAREHOUSE: {
        "location", "stock-movement", "picking-list", "delivery-note", "inventory-report", "inventory-count",
        "inventory-transfer", "inventory-hold", "sales-return", "warehouse-zone", "storage-bin", "scan-event",
        "cycle-count-schedule", "warehouse-suggestion", "warehouse-execution-task", "carrier", "logistics-charge",
        "packing-list", "picking-wave", "picking-backorder",
    },
    PURCHASING: {"supplier", "purchase-order", "inbound-shipment", "inbound-import", "replenishment-run", "landed-cost", "factory-inventory", "factory-inventory-document", "factory-inventory-movement", "factory-production-task", "supplier-factory-site", "exchange-rate", "document-attachment"},
    FINANCE: {"customer", "customer-category", "tax-rate", "supplier", "proforma", "delivery-note", "carrier", "logistics-charge", "sales-invoice", "payment-receipt", "payment-refund", "credit-note", "customer-statement", "accounting-period", "approval-request", "bank-statement", "reconciliation-match", "accounting-export", "supplier-invoice", "payment-request", "supplier-payment", "cashbook-entry", "chart-of-account", "journal-entry", "expense-allocation", "sales-cost-allocation", "fixed-asset", "fixed-asset-category", "fixed-asset-department", "fixed-asset-location", "fixed-asset-count", "commission-settlement", "commission-policy", "exchange-rate", "integration-job", "integration-receipt", "connector-config"},
    ADMIN_OFFICE: {"fixed-asset", "fixed-asset-category", "fixed-asset-department", "fixed-asset-location", "fixed-asset-count", "approval-request", "document-attachment", "operational-alert", "email-thread", "inbound-email", "outbound-email", "email-template", "mailbox-account"},
}

READ_ACCESS = {
    SALES: {"product", "product-category", "tax-rate", "customer", "customer-address", "customer-category", "sales-order", "proforma", "quotation", "sales-contract", "commercial-invoice", "sales-return", "price-list", "price-list-item", "promotion", "promotion-item", "commission-policy", "approval-request", "document-attachment", "operational-alert", "email-thread", "inbound-email", "outbound-email", "email-template", "mailbox-account"},
    WAREHOUSE: {"product", "location", "stock-movement", "picking-list", "delivery-note", "packing-list", "carrier", "logistics-charge", "inventory-report", "inventory-count", "inventory-transfer", "inventory-hold", "sales-return", "warehouse-zone", "storage-bin", "scan-event", "cycle-count-schedule", "warehouse-suggestion", "warehouse-execution-task", "picking-wave", "picking-backorder", "operational-alert"},
    PURCHASING: {"product", "product-category", "tax-rate", "supplier", "purchase-order", "inbound-shipment", "inbound-import", "replenishment-run", "landed-cost", "factory-inventory", "factory-inventory-document", "factory-inventory-movement", "factory-production-task", "supplier-factory-site", "exchange-rate", "document-attachment", "operational-alert"},
    FINANCE: {"product", "tax-rate", "customer", "customer-category", "supplier", "sales-order", "proforma", "delivery-note", "carrier", "logistics-charge", "sales-invoice", "payment-receipt", "payment-refund", "credit-note", "customer-statement", "accounting-period", "approval-request", "bank-statement", "reconciliation-match", "accounting-export", "supplier-invoice", "payment-request", "supplier-payment", "cashbook-entry", "expense-allocation", "sales-cost-allocation", "fixed-asset", "fixed-asset-category", "fixed-asset-department", "fixed-asset-location", "fixed-asset-count", "commission-settlement", "commission-policy", "exchange-rate", "integration-job", "integration-receipt", "connector-config", "chart-of-account", "journal-entry", "general-ledger-report", "operational-alert", "audit-event"},
    ADMIN_OFFICE: {"product", "customer", "supplier", "fixed-asset", "fixed-asset-category", "fixed-asset-department", "fixed-asset-location", "fixed-asset-count", "approval-request", "document-attachment", "operational-alert", "email-thread", "inbound-email", "outbound-email", "email-template", "mailbox-account", "integration-job", "integration-receipt"},
}

WRITE_ACCESS[FINANCE_SUPERVISOR] = set(WRITE_ACCESS[FINANCE])
READ_ACCESS[FINANCE_SUPERVISOR] = set(READ_ACCESS[FINANCE])
WRITE_ACCESS[CASHIER] = {"payment-receipt", "bank-statement", "cashbook-entry", "document-attachment"}
READ_ACCESS[CASHIER] = {
    "customer", "sales-order", "sales-invoice", "payment-receipt", "payment-refund",
    "bank-statement", "cashbook-entry", "commission-settlement", "payment-request",
    "document-attachment", "operational-alert",
}

# Sensitive transitions use action-level segregation in addition to the broad
# module grants above. Superusers and ERP Administrators remain break-glass
# operators; normal business roles must match one of the listed roles.
ACTION_ROLE_ACCESS = {
    ("sales-invoice", "review"): {FINANCE_SUPERVISOR},
    ("sales-invoice", "issue"): {FINANCE},
    ("sales-invoice", "prepare_sdi"): {FINANCE_SUPERVISOR},
    ("credit-note", "issue"): {FINANCE},
    ("credit-note", "prepare_sdi"): {FINANCE},
    ("sales-return", "mark_in_transit"): {WAREHOUSE},
    ("sales-return", "receive"): {WAREHOUSE},
    ("sales-return", "inspect"): {WAREHOUSE},
    ("sales-return", "approve_disposition"): {FINANCE_SUPERVISOR},
    ("sales-return", "execute_disposition"): {WAREHOUSE},
    ("sales-return", "record_refund"): {FINANCE},
    ("sales-return", "complete"): {FINANCE_SUPERVISOR},
    ("sales-return", "cancel"): {SALES, FINANCE_SUPERVISOR},
    ("delivery-note", "ship"): {WAREHOUSE},
    ("delivery-note", "cancel"): {WAREHOUSE},
    ("packing-list", "finalize"): {WAREHOUSE},
    ("packing-list", "cancel"): {WAREHOUSE},
    ("picking-wave", "start"): {WAREHOUSE},
    ("picking-wave", "complete"): {WAREHOUSE},
    ("picking-wave", "cancel"): {WAREHOUSE},
    ("picking-wave", "pause"): {WAREHOUSE},
    ("picking-wave", "resume"): {WAREHOUSE},
    ("picking-wave", "reassign"): {WAREHOUSE},
    ("picking-backorder", "release"): {WAREHOUSE},
    ("picking-backorder", "close"): {WAREHOUSE},
    ("payment-receipt", "review"): {FINANCE},
    ("payment-receipt", "post"): {CASHIER},
    ("payment-receipt", "reverse"): {FINANCE_SUPERVISOR},
    ("payment-refund", "approve"): {FINANCE},
    ("payment-refund", "pay"): {FINANCE},
    ("payment-refund", "reverse"): {FINANCE},
    ("payment-request", "approve"): {FINANCE},
    ("payment-request", "reject"): {FINANCE},
    ("payment-request", "apply_dingtalk_receipt"): {FINANCE},
    ("commission-settlement", "approve"): {FINANCE_SUPERVISOR},
    ("commission-settlement", "pay"): {CASHIER},
    ("commission-settlement", "reverse"): {FINANCE_SUPERVISOR},
    ("fixed-asset", "post_acquisition"): {FINANCE},
    ("fixed-asset", "approve"): {FINANCE},
    ("fixed-asset", "reject"): {FINANCE},
    ("fixed-asset", "post_depreciation"): {FINANCE},
    ("fixed-asset", "reverse_depreciation"): {FINANCE},
    ("fixed-asset", "dispose"): {FINANCE},
    ("fixed-asset", "value_adjustment"): {FINANCE},
    ("fixed-asset", "partial_disposal"): {FINANCE},
    ("fixed-asset", "split"): {FINANCE},
    ("fixed-asset", "merge"): {FINANCE},
    ("fixed-asset-count", "approve"): {FINANCE},
    # A manually imported external receipt can close SDI/email/statement
    # workflows.  Keep this evidence-bearing transition separate from broad
    # finance CRUD access.
    ("integration-job", "record_receipt"): {FINANCE_SUPERVISOR},
}


class ERPAccessPermission(BasePermission):
    message = "当前角色没有执行该操作的权限。"

    def has_permission(self, request, view):
        user = request.user
        if not user or not user.is_authenticated:
            return False
        if user.is_superuser:
            return True
        roles = set(user.groups.filter(name__in=ROLE_NAMES).values_list("name", flat=True))
        if ADMIN in roles:
            return True
        if request.method in SAFE_METHODS:
            basename = getattr(view, "basename", "")
            if not basename:
                return bool(roles)
            if basename in {"business-goal", "action-plan", "goal-stage"}:
                return bool(roles)
            if READ_ONLY in roles:
                return True
            return any(basename in READ_ACCESS.get(role, set()) for role in roles)
        if self._locked_date(request.data):
            self.message = "该业务日期所属会计期间已锁定。"
            return False
        basename = getattr(view, "basename", "")
        required_roles = ACTION_ROLE_ACCESS.get((basename, getattr(view, "action", "")))
        if required_roles is not None:
            return bool(roles.intersection(required_roles))
        return any(basename in WRITE_ACCESS.get(role, set()) for role in roles)

    def has_object_permission(self, request, view, obj):
        if request.method in SAFE_METHODS:
            return True
        for field in (
            "issue_date", "invoice_date", "acquisition_date", "disposal_date",
            "order_date", "payment_date", "receipt_date", "transaction_date",
        ):
            value = getattr(obj, field, None)
            if value and self._locked_date({field: value}):
                self.message = "该单据所属会计期间已锁定。"
                return False
        return True

    @staticmethod
    def _locked_date(data):
        from core.models import AccountingPeriod
        from django.utils.dateparse import parse_date
        for field in (
            "issue_date", "invoice_date", "acquisition_date", "disposal_date",
            "order_date", "payment_date", "receipt_date", "transaction_date",
        ):
            raw = data.get(field) if hasattr(data, "get") else None
            value = raw if hasattr(raw, "year") else parse_date(str(raw)) if raw else None
            if value and AccountingPeriod.objects.filter(start_date__lte=value, end_date__gte=value, is_locked=True).exists():
                return True
        return False
