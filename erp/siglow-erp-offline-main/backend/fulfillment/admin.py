from django.contrib import admin
from .models import Carrier, DeliveryNote, DeliveryNoteLine, DeliveryProof, DeliveryTrackingEvent, LogisticsCharge

admin.site.register([Carrier, DeliveryNote, DeliveryNoteLine, DeliveryTrackingEvent, DeliveryProof, LogisticsCharge])
