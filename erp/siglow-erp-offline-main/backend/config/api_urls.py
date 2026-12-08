from django.urls import include, path
from rest_framework.routers import DefaultRouter
from rest_framework.authtoken.views import obtain_auth_token
from accounts.views import RoleAdminViewSet, UserAdminViewSet

from catalog.views import (
    BusinessContactViewSet, CustomerAddressViewSet, CustomerCategoryViewSet, CustomerMarketViewSet, CustomerViewSet, PriceListItemViewSet, PriceListViewSet,
    ExternalProductIdentifierViewSet, LabelTemplateViewSet, ProductAliasViewSet, ProductCategoryViewSet, ProductImageMatchBatchViewSet,
    ProductViewSet, SupplierViewSet, TaxRateViewSet, UnitOfMeasureViewSet,
)
from core.views import (
    AccountingPeriodViewSet, ActionPlanViewSet, ApprovalRequestViewSet, AuditEventViewSet,
    BusinessGoalViewSet, CurrentUserView, CustomReportViewSet, DocumentAttachmentViewSet, GoalStageViewSet,
    OperationalAlertViewSet, TeamMemberListView, health,
)
from core.dashboard import DashboardSummaryView
from core.analytics import ManagementAnalyticsView
from fulfillment.views import CarrierViewSet, DeliveryNoteViewSet, LogisticsChargeViewSet, PackingListViewSet
from integrations.views import (
    ConnectorConfigViewSet, EmailCampaignViewSet, EmailSuppressionViewSet, EmailTemplateViewSet, EmailThreadViewSet,
    FieldMappingProfileViewSet, ImportedTradeDocumentViewSet, ImportBatchViewSet,
    InboundEmailViewSet, IntegrationJobViewSet, IntegrationReceiptViewSet, MailboxAccountViewSet,
    OutboundEmailViewSet,
    ingest_wms_count_upload,
    ingest_pi_workbench_records,
)
from inventory.views import (
    InventoryCountViewSet, InventoryLocationViewSet, InventoryReportViewSet, InventoryReservationViewSet,
    InventoryTransferViewSet, InventoryHoldViewSet, PickingListViewSet, SalesReturnViewSet, StockMovementViewSet,
    WarehouseZoneViewSet, StorageBinViewSet, ScanEventViewSet, CycleCountScheduleViewSet,
    InventoryAutomationRuleViewSet, InventoryAgingRebuildBatchViewSet,
    WarehouseSuggestionViewSet, WarehouseExecutionTaskViewSet, PickingWaveViewSet, PickingBackorderViewSet,
)
from purchasing.views import (
    FactoryInventoryDocumentViewSet, FactoryInventorySnapshotViewSet, InboundImportBatchViewSet, InboundReceiptViewSet, InboundShipmentViewSet,
    PurchaseOrderViewSet, ReplenishmentRunViewSet, LandedCostViewSet,
    SupplierFactorySiteViewSet, FactoryProductionTaskViewSet, FactoryInventoryMovementViewSet,
    SupplierProformaInvoiceViewSet,
)
from finance.views import (
    AccountingExportViewSet, BankStatementViewSet, CashbookEntryViewSet, ChartOfAccountViewSet,
    CommissionRecalculationTaskViewSet, CommissionSettlementViewSet, CustomerStatementViewSet, GeneralLedgerReportViewSet, JournalEntryViewSet,
    ExchangeRateViewSet, ExpenseAllocationViewSet, FixedAssetCategoryViewSet, FixedAssetDepartmentViewSet,
    FixedAssetLocationViewSet, FixedAssetViewSet, PaymentRequestViewSet,
    ReconciliationMatchViewSet, SalesCostAllocationViewSet, SupplierInvoiceViewSet, SupplierPaymentViewSet,
)
from finance.fixed_asset_counts import FixedAssetCountViewSet
from sales.views import (
    CommercialInvoiceViewSet, CreditNoteViewSet, PaymentReceiptViewSet, PaymentRefundViewSet,
    ProformaInvoiceViewSet, QuotationViewSet, SalesContractViewSet,
    CommissionPolicyViewSet, PromotionItemViewSet, PromotionViewSet, SalesCommissionAssignmentViewSet,
    SalesInvoiceViewSet, SalesOrderViewSet,
)

router = DefaultRouter()
router.register("admin-users", UserAdminViewSet, basename="user-admin")
router.register("admin-roles", RoleAdminViewSet, basename="role-admin")
router.register("products", ProductViewSet, basename="product")
router.register("product-aliases", ProductAliasViewSet, basename="product-alias")
router.register("product-identifiers", ExternalProductIdentifierViewSet, basename="product-identifier")
router.register("label-templates", LabelTemplateViewSet, basename="label-template")
router.register("product-image-match-batches", ProductImageMatchBatchViewSet, basename="product-image-match-batch")
router.register("product-categories", ProductCategoryViewSet, basename="product-category")
router.register("tax-rates", TaxRateViewSet, basename="tax-rate")
router.register("units-of-measure", UnitOfMeasureViewSet, basename="unit-of-measure")
router.register("customers", CustomerViewSet, basename="customer")
router.register("customer-markets", CustomerMarketViewSet, basename="customer-market")
router.register("customer-categories", CustomerCategoryViewSet, basename="customer-category")
router.register("customer-addresses", CustomerAddressViewSet, basename="customer-address")
router.register("suppliers", SupplierViewSet, basename="supplier")
router.register("business-contacts", BusinessContactViewSet, basename="business-contact")
router.register("price-lists", PriceListViewSet, basename="price-list")
router.register("price-list-items", PriceListItemViewSet, basename="price-list-item")
router.register("promotions", PromotionViewSet, basename="promotion")
router.register("promotion-items", PromotionItemViewSet, basename="promotion-item")
router.register("sales-orders", SalesOrderViewSet, basename="sales-order")
router.register("sales-commission-assignments", SalesCommissionAssignmentViewSet, basename="sales-commission-assignment")
router.register("proformas", ProformaInvoiceViewSet, basename="proforma")
router.register("quotations", QuotationViewSet, basename="quotation")
router.register("sales-contracts", SalesContractViewSet, basename="sales-contract")
router.register("commercial-invoices", CommercialInvoiceViewSet, basename="commercial-invoice")
router.register("sales-invoices", SalesInvoiceViewSet, basename="sales-invoice")
router.register("payment-receipts", PaymentReceiptViewSet, basename="payment-receipt")
router.register("payment-refunds", PaymentRefundViewSet, basename="payment-refund")
router.register("credit-notes", CreditNoteViewSet, basename="credit-note")
router.register("locations", InventoryLocationViewSet, basename="location")
router.register("stock-movements", StockMovementViewSet, basename="stock-movement")
router.register("inventory-counts", InventoryCountViewSet, basename="inventory-count")
router.register("inventory-transfers", InventoryTransferViewSet, basename="inventory-transfer")
router.register("inventory-holds", InventoryHoldViewSet, basename="inventory-hold")
router.register("sales-returns", SalesReturnViewSet, basename="sales-return")
router.register("reservations", InventoryReservationViewSet, basename="reservation")
router.register("picking-lists", PickingListViewSet, basename="picking-list")
router.register("picking-waves", PickingWaveViewSet, basename="picking-wave")
router.register("picking-backorders", PickingBackorderViewSet, basename="picking-backorder")
router.register("delivery-notes", DeliveryNoteViewSet, basename="delivery-note")
router.register("packing-lists", PackingListViewSet, basename="packing-list")
router.register("carriers", CarrierViewSet, basename="carrier")
router.register("logistics-charges", LogisticsChargeViewSet, basename="logistics-charge")
router.register("purchase-orders", PurchaseOrderViewSet, basename="purchase-order")
router.register("supplier-proformas", SupplierProformaInvoiceViewSet, basename="supplier-proforma")
router.register("inbound-shipments", InboundShipmentViewSet, basename="inbound-shipment")
router.register("inbound-receipts", InboundReceiptViewSet, basename="inbound-receipt")
router.register("inbound-imports", InboundImportBatchViewSet, basename="inbound-import")
router.register("replenishment-runs", ReplenishmentRunViewSet, basename="replenishment-run")
router.register("inventory-reports", InventoryReportViewSet, basename="inventory-report")
router.register("imports", ImportBatchViewSet, basename="import-batch")
router.register("field-mapping-profiles", FieldMappingProfileViewSet, basename="field-mapping-profile")
router.register("imported-trade-documents", ImportedTradeDocumentViewSet, basename="imported-trade-document")
router.register("connector-configs", ConnectorConfigViewSet, basename="connector-config")
router.register("integration-jobs", IntegrationJobViewSet, basename="integration-job")
router.register("integration-receipts", IntegrationReceiptViewSet, basename="integration-receipt")
router.register("email-templates", EmailTemplateViewSet, basename="email-template")
router.register("email-campaigns", EmailCampaignViewSet, basename="email-campaign")
router.register("email-suppressions", EmailSuppressionViewSet, basename="email-suppression")
router.register("mailbox-accounts", MailboxAccountViewSet, basename="mailbox-account")
router.register("email-threads", EmailThreadViewSet, basename="email-thread")
router.register("inbound-emails", InboundEmailViewSet, basename="inbound-email")
router.register("outbound-emails", OutboundEmailViewSet, basename="outbound-email")
router.register("business-goals", BusinessGoalViewSet, basename="business-goal")
router.register("action-plans", ActionPlanViewSet, basename="action-plan")
router.register("goal-stages", GoalStageViewSet, basename="goal-stage")
router.register("accounting-periods", AccountingPeriodViewSet, basename="accounting-period")
router.register("approval-requests", ApprovalRequestViewSet, basename="approval-request")
router.register("document-attachments", DocumentAttachmentViewSet, basename="document-attachment")
router.register("operational-alerts", OperationalAlertViewSet, basename="operational-alert")
router.register("audit-events", AuditEventViewSet, basename="audit-event")
router.register("custom-reports", CustomReportViewSet, basename="custom-report")
router.register("warehouse-zones", WarehouseZoneViewSet, basename="warehouse-zone")
router.register("storage-bins", StorageBinViewSet, basename="storage-bin")
router.register("scan-events", ScanEventViewSet, basename="scan-event")
router.register("cycle-count-schedules", CycleCountScheduleViewSet, basename="cycle-count-schedule")
router.register("inventory-automation-rules", InventoryAutomationRuleViewSet, basename="inventory-automation-rule")
router.register("inventory-aging-rebuilds", InventoryAgingRebuildBatchViewSet, basename="inventory-aging-rebuild")
router.register("warehouse-suggestions", WarehouseSuggestionViewSet, basename="warehouse-suggestion")
router.register("warehouse-execution-tasks", WarehouseExecutionTaskViewSet, basename="warehouse-execution-task")
router.register("landed-costs", LandedCostViewSet, basename="landed-cost")
router.register("supplier-factory-sites", SupplierFactorySiteViewSet, basename="supplier-factory-site")
router.register("factory-production-tasks", FactoryProductionTaskViewSet, basename="factory-production-task")
router.register("factory-inventory-movements", FactoryInventoryMovementViewSet, basename="factory-inventory-movement")
router.register("factory-inventory", FactoryInventorySnapshotViewSet, basename="factory-inventory")
router.register("factory-inventory-documents", FactoryInventoryDocumentViewSet, basename="factory-inventory-document")
router.register("exchange-rates", ExchangeRateViewSet, basename="exchange-rate")
router.register("bank-statements", BankStatementViewSet, basename="bank-statement")
router.register("reconciliation-matches", ReconciliationMatchViewSet, basename="reconciliation-match")
router.register("accounting-exports", AccountingExportViewSet, basename="accounting-export")
router.register("supplier-invoices", SupplierInvoiceViewSet, basename="supplier-invoice")
router.register("payment-requests", PaymentRequestViewSet, basename="payment-request")
router.register("supplier-payments", SupplierPaymentViewSet, basename="supplier-payment")
router.register("cashbook-entries", CashbookEntryViewSet, basename="cashbook-entry")
router.register("chart-of-accounts", ChartOfAccountViewSet, basename="chart-of-account")
router.register("journal-entries", JournalEntryViewSet, basename="journal-entry")
router.register("general-ledger-reports", GeneralLedgerReportViewSet, basename="general-ledger-report")
router.register("expense-allocations", ExpenseAllocationViewSet, basename="expense-allocation")
router.register("sales-cost-allocations", SalesCostAllocationViewSet, basename="sales-cost-allocation")
router.register("fixed-assets", FixedAssetViewSet, basename="fixed-asset")
router.register("fixed-asset-categories", FixedAssetCategoryViewSet, basename="fixed-asset-category")
router.register("fixed-asset-departments", FixedAssetDepartmentViewSet, basename="fixed-asset-department")
router.register("fixed-asset-locations", FixedAssetLocationViewSet, basename="fixed-asset-location")
router.register("fixed-asset-counts", FixedAssetCountViewSet, basename="fixed-asset-count")
router.register("commission-settlements", CommissionSettlementViewSet, basename="commission-settlement")
router.register("commission-recalculation-tasks", CommissionRecalculationTaskViewSet, basename="commission-recalculation-task")
router.register("commission-policies", CommissionPolicyViewSet, basename="commission-policy")
router.register("customer-statements", CustomerStatementViewSet, basename="customer-statement")

urlpatterns = [
    path("integrations/wms/count-uploads/", ingest_wms_count_upload, name="wms-count-upload-ingest"),
    path("integrations/pi/workbench-sync/", ingest_pi_workbench_records, name="pi-workbench-sync"),
    path("health/", health),
    path("auth/token/", obtain_auth_token),
    path("auth/me/", CurrentUserView.as_view(), name="current-user"),
    path("dashboard-summary/", DashboardSummaryView.as_view(), name="dashboard-summary"),
    path("management-analytics/", ManagementAnalyticsView.as_view(), name="management-analytics"),
    path("team-members/", TeamMemberListView.as_view(), name="team-members"),
    path("", include(router.urls)),
]
