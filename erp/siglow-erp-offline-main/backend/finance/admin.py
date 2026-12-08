from django.contrib import admin
from .models import AccountingExport, BankStatement, BankStatementLine, ExchangeRate, ReconciliationMatch

@admin.register(ExchangeRate)
class ExchangeRateAdmin(admin.ModelAdmin):
    list_display = ("rate_date", "source_currency", "target_currency", "rate", "source", "status", "approved_at")
    list_filter = ("source", "status", "source_currency", "target_currency")
    search_fields = ("source_currency", "target_currency", "source", "notes")


admin.site.register([AccountingExport, BankStatement, BankStatementLine, ReconciliationMatch])
