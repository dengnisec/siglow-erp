from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from .models import Customer, CustomerAddress, CustomerMarket


class CustomerMasterApiTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser(
            username="customer-master-admin", password="test-password",
        )
        self.client.force_authenticate(self.user)
        self.market, _ = CustomerMarket.objects.get_or_create(
            code="test-market",
            defaults={"name_zh": "测试市场", "name_it": "Mercato test", "name_en": "Test market"},
        )
        self.customer = Customer.objects.create(
            code="C-MASTER-001", name="Customer master test", market=self.market,
        )

    def test_customer_market_endpoint_returns_customer_count(self):
        result = self.client.get("/api/v1/customer-markets/?ordering=sort_order,code")

        self.assertEqual(result.status_code, 200)
        rows = result.data["results"] if isinstance(result.data, dict) else result.data
        row = next(item for item in rows if item["code"] == self.market.code)
        self.assertEqual(row["customer_count"], 1)

    def test_save_complete_updates_customer_and_creates_address_atomically(self):
        result = self.client.post(
            "/api/v1/customers/save-complete/",
            {
                "customer": {
                    "id": self.customer.pk,
                    "code": self.customer.code,
                    "name": "Customer master updated",
                    "market": self.market.code,
                },
                "addresses": [{
                    "code": "ADDR-01",
                    "name": "Main address",
                    "purposes": ["billing", "shipping"],
                    "default_purposes": ["billing"],
                    "address_type": "billing",
                    "address_line": "Via Test 1",
                    "country": "IT",
                    "is_default": True,
                    "active": True,
                }],
                "deleted_address_ids": [],
            },
            format="json",
        )

        self.assertEqual(result.status_code, 200, result.data)
        self.customer.refresh_from_db()
        self.assertEqual(self.customer.name, "Customer master updated")
        address = CustomerAddress.objects.get(customer=self.customer, code="ADDR-01")
        self.assertEqual(address.purposes, ["billing", "shipping"])
        self.assertEqual(address.default_purposes, ["billing"])

    def test_default_address_cannot_be_deleted_directly(self):
        address = CustomerAddress.objects.create(
            customer=self.customer,
            code="ADDR-PROTECTED",
            name="Protected address",
            purposes=["billing"],
            default_purposes=["billing"],
            address_type="billing",
            address_line="Via Protected 1",
            is_default=True,
        )

        result = self.client.delete(f"/api/v1/customer-addresses/{address.pk}/")

        self.assertEqual(result.status_code, 400)
        self.assertTrue(CustomerAddress.objects.filter(pk=address.pk).exists())
