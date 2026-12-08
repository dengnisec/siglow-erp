from django.contrib import admin
from .models import (
    CommercialInvoice, CommercialInvoiceLine, CreditNote, CreditNoteAllocation, CreditNoteLine,
    PaymentAllocation, PaymentReceipt, PaymentRefund, ProformaInvoice,
    Quotation, QuotationFollowUp, QuotationLine,
    SalesContract, SalesContractOrder, SalesInvoice, SalesInvoiceLine, SalesOrder, SalesOrderLine,
)

admin.site.register([
    SalesOrder, SalesOrderLine, ProformaInvoice, Quotation, QuotationLine, SalesContract,
    SalesInvoice, SalesInvoiceLine, PaymentReceipt, PaymentAllocation, QuotationFollowUp,
    CommercialInvoice, CommercialInvoiceLine, SalesContractOrder,
    CreditNote, CreditNoteLine, CreditNoteAllocation, PaymentRefund,
])
