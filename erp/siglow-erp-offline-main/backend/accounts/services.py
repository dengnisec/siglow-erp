from django.contrib.auth.models import Group
from .permissions import (
    ADMIN, ADMIN_OFFICE, CASHIER, FINANCE, FINANCE_SUPERVISOR,
    PURCHASING, READ_ONLY, SALES, WAREHOUSE,
)


def ensure_erp_roles():
    return {
        name: Group.objects.get_or_create(name=name)[0]
        for name in [
            ADMIN, SALES, WAREHOUSE, PURCHASING, FINANCE, FINANCE_SUPERVISOR,
            CASHIER, ADMIN_OFFICE, READ_ONLY,
        ]
    }
