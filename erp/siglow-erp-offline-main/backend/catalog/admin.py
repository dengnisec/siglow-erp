from django.contrib import admin
from .models import Customer, CustomerCategory, Product, Supplier, TaxRate

admin.site.register([Product, Customer, CustomerCategory, Supplier, TaxRate])
