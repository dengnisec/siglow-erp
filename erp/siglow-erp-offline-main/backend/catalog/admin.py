from django.contrib import admin
from .models import Customer, CustomerCategory, ExternalProductIdentifier, Product, Supplier, TaxRate

admin.site.register([Product, ExternalProductIdentifier, Customer, CustomerCategory, Supplier, TaxRate])
