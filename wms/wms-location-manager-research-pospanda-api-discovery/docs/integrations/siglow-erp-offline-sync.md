# SIGLOW ERP cloud uplink

The WMS desktop remains the warehouse edge server. PDA uploads are committed to
its local SQLite database first. A durable outbox retries the cloud upload when
the network is available; local scan acceptance does not wait on the internet.

Set these variables for the WMS desktop process:

```text
SIGLOW_ERP_SYNC_URL=https://erp.example.com/api/v1/integrations/wms/count-uploads/
SIGLOW_ERP_SYNC_TOKEN=<ERP API token for a warehouse-role account>
```

The ERP user must belong to `ERP Warehouse` (or be an administrator). Use an
HTTPS URL and a dedicated account. The token is sent using Django Token auth.
When unset, WMS continues to operate locally and holds the outbox for later.

Each accepted PDA upload is sent with its WMS upload ID, warehouse code,
session, device, operator, timestamps, barcode rows, exact minor-unit counts,
and the WMS product match state. The cloud endpoint stores an immutable upload
receipt. It does not post inventory or bypass the ERP's count review and posting
workflow. Repeated delivery is safe: the ERP acknowledges byte-equivalent
retries and rejects a reused upload ID with changed content.

WMS retries queued records on startup, after each PDA upload, and every 30
seconds while its mobile server is running. Failed requests stay in the local
outbox with exponential backoff; the desktop database is the durable source
until the ERP acknowledges the receipt.
