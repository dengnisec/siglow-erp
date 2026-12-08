from django.contrib.auth import get_user_model
from rest_framework.test import APITestCase

from catalog.models import BusinessContact, Customer, Supplier


class BusinessContactTests(APITestCase):
    def setUp(self):
        self.user = get_user_model().objects.create_superuser("contact-admin", "contact@example.com", "pass")
        self.client.force_authenticate(self.user)
        self.customer = Customer.objects.create(code="C-CONTACT", name="Contact customer")
        self.supplier = Supplier.objects.create(code="S-CONTACT", name="Contact supplier")

    def test_contact_can_be_created_for_exactly_one_owner(self):
        response = self.client.post("/api/v1/business-contacts/", {
            "customer": self.customer.id, "name": "Mario Rossi", "email": "MARIO@example.com",
            "language": "it", "tags": ["buyer", "vip"], "consent_status": "opted_in", "active": True,
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        contact = BusinessContact.objects.get()
        self.assertEqual(contact.email, "mario@example.com")
        self.assertEqual(response.data["owner_name"], self.customer.name)

    def test_contact_rejects_two_owners(self):
        response = self.client.post("/api/v1/business-contacts/", {
            "customer": self.customer.id, "supplier": self.supplier.id,
            "name": "Invalid", "email": "invalid@example.com",
        }, format="json")
        self.assertEqual(response.status_code, 400)
