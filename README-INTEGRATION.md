# SIGLOW ERP integration workspace

This workspace keeps the three source projects as separate modules so each
project's existing features and database remain intact:

- `erp/siglow-erp-offline-main`: central business API and web ERP. The added
  cloud deployment targets PostgreSQL and HTTPS reverse-proxy hosting.
- `wms/wms-location-manager-research-pospanda-api-discovery`: warehouse edge
  desktop with its local SQLite database and PDA API. PDA uploads stay local
  during an internet outage and now have a durable retrying uplink to ERP.
- `pi/pi-workbench-flow-main`: existing Supabase PI cloud app. Its original
  five-step workflow and calculation code remain in place.

## First live data path

WMS count uploads sync to ERP at
`POST /api/v1/integrations/wms/count-uploads/`. The endpoint stores an immutable
receipt and is idempotent by the WMS upload ID. WMS sends exact
`quantityMinor`/`decimalScale` values. Uploads remain review evidence; ERP
inventory is not posted until its existing inventory-count review workflow is
completed.

Configure the WMS edge process with `SIGLOW_ERP_SYNC_URL` and
`SIGLOW_ERP_SYNC_TOKEN`. The WMS account must be in the ERP Warehouse role.
See the WMS sync guide and ERP cloud deployment guide in their respective
module directories.

## Current integration boundary

The ERP cloud deployment and WMS offline outbox are implemented here. PI is
already a separately hosted Supabase application; its data has not yet been
automatically mapped into ERP purchasing, proforma, inbound, or sea-shipment
records. No production cloud credentials or infrastructure are included. The
three original ZIP archives are retained under the parent workspace's
`work/source-backups` directory.
