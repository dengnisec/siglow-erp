# Cloud ERP deployment

This deployment runs the existing Django ERP on PostgreSQL and serves the
existing React frontend. It is intended to sit behind a TLS reverse proxy.

1. Copy `.env.cloud.example` to `.env` and set unique `POSTGRES_PASSWORD`,
   `DJANGO_SECRET_KEY`, the public host name, and its HTTPS origin.
2. Keep `ERP_HTTP_BIND=127.0.0.1` and place a TLS reverse proxy on the same
   host, forwarding to `127.0.0.1:8080` while preserving
   `X-Forwarded-Proto: https`.
3. Run `docker compose up --build -d` from this directory. The API container
   applies Django migrations and collects static files before starting.
4. Create the initial ERP administrator in the container with
   `docker compose exec erp-api python manage.py createsuperuser`.
5. Back up the `erp_postgres` and `erp_media` volumes as part of the production
   backup policy. Do not expose port 8080 directly to the public internet.

The WMS edge app can reach the cloud endpoint when internet connectivity returns
while PDAs continue to use the local warehouse network. Configure its
`SIGLOW_ERP_SYNC_URL` and `SIGLOW_ERP_SYNC_TOKEN` process environment variables
as described in `../../../wms/wms-location-manager-research-pospanda-api-discovery/docs/integrations/siglow-erp-offline-sync.md`.

PI remains hosted on its existing Supabase project. Automatic PI-to-ERP record
mapping is not part of this deployment stage.
