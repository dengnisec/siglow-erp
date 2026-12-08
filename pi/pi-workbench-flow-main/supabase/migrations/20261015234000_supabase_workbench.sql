-- PI流程工作台: Postgres schema, RLS, realtime, and admin RPCs.
-- Apply on project hdljiewktjtrcgvxalgv. The anon key never writes without a signed-in role.

-- workbench_role() (SQL) references public.profiles before it is created.
set check_function_bodies = off;

create extension if not exists pgcrypto with schema extensions;

create schema if not exists app_private;

revoke all on schema app_private from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Helpers (private). Only workbench_role() is executable by signed-in users,
-- and only so RLS policies can read the role without trusting user_metadata.
-- ---------------------------------------------------------------------------

create or replace function app_private.jtext(r jsonb, key text)
returns text
language sql
immutable
as $$
  select nullif(btrim(r->>key), '')
$$;

create or replace function app_private.jnum(r jsonb, key text)
returns numeric
language sql
immutable
as $$
  select case
    when nullif(btrim(r->>key), '') is null then null
    else (r->>key)::numeric
  end
$$;

create or replace function app_private.jint(r jsonb, key text)
returns integer
language sql
immutable
as $$
  select case
    when nullif(btrim(r->>key), '') is null then null
    else (r->>key)::integer
  end
$$;

create or replace function app_private.jts(r jsonb, key text)
returns timestamptz
language sql
immutable
as $$
  select case
    when nullif(btrim(r->>key), '') is null then null
    else (r->>key)::timestamptz
  end
$$;

create or replace function app_private.jtexts(r jsonb, key text)
returns text[]
language sql
immutable
as $$
  select case
    when r->key is null or jsonb_typeof(r->key) = 'null' then '{}'::text[]
    else coalesce(array(select jsonb_array_elements_text(r->key)), '{}'::text[])
  end
$$;

create or replace function app_private.workbench_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select p.role from public.profiles p where p.id = auth.uid()
$$;

create or replace function app_private.assert_role(p_roles text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_role_name text;
begin
  if auth.role() = 'service_role' then
    return;
  end if;
  current_role_name := app_private.workbench_role();
  if current_role_name is null or not (current_role_name = any (p_roles)) then
    raise exception 'permission denied' using errcode = '42501';
  end if;
end;
$$;

create or replace function app_private.touch_row()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Imports may supply updated_at on insert. Later updates always stamp now().
  if tg_op = 'UPDATE' or new.updated_at is null then
    new.updated_at := now();
  end if;
  new.updated_by := auth.uid();
  return new;
end;
$$;

create or replace function app_private.sync_profile_role()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update auth.users
  set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', new.role)
  where id = new.id;
  return new;
end;
$$;

-- Insert only columns that exist, skipping generated columns. Auth's column
-- set has changed across GoTrue versions; this keeps user creation applicable.
create or replace function app_private.insert_auth_row(p_table text, p_values jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  col text;
  col_list text := '';
  val_list text := '';
  first boolean := true;
begin
  if p_table not in ('users', 'identities') then
    raise exception 'unsupported auth table';
  end if;

  for col in
    select c.column_name
    from information_schema.columns c
    where c.table_schema = 'auth'
      and c.table_name = p_table
      and c.is_generated = 'NEVER'
      and p_values ? c.column_name
      and jsonb_typeof(p_values->c.column_name) is distinct from 'null'
    order by c.ordinal_position
  loop
    if not first then
      col_list := col_list || ', ';
      val_list := val_list || ', ';
    end if;
    first := false;
    col_list := col_list || format('%I', col);
    val_list := val_list || format('%L', p_values->>col);
  end loop;

  if col_list = '' then
    raise exception 'auth.% has no insertable columns', p_table;
  end if;

  execute format('insert into auth.%I (%s) values (%s)', p_table, col_list, val_list);
end;
$$;

revoke all on function app_private.jtext(jsonb, text) from public, anon, authenticated;
revoke all on function app_private.jnum(jsonb, text) from public, anon, authenticated;
revoke all on function app_private.jint(jsonb, text) from public, anon, authenticated;
revoke all on function app_private.jts(jsonb, text) from public, anon, authenticated;
revoke all on function app_private.jtexts(jsonb, text) from public, anon, authenticated;
revoke all on function app_private.assert_role(text[]) from public, anon, authenticated;
revoke all on function app_private.touch_row() from public, anon, authenticated;
revoke all on function app_private.sync_profile_role() from public, anon, authenticated;
revoke all on function app_private.insert_auth_row(text, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Profiles. Role lives here, never in user-editable user_metadata.
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique,
  display_name text not null,
  role text not null check (role in ('admin', 'domestic', 'overseas')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create index profiles_role_idx on public.profiles (role);

create trigger profiles_touch
  before update on public.profiles
  for each row execute function app_private.touch_row();

create trigger profiles_sync_role
  after insert or update of role on public.profiles
  for each row execute function app_private.sync_profile_role();

-- ---------------------------------------------------------------------------
-- Business tables. Text ids match the existing client ids so a JSON backup
-- imports without rewriting foreign keys. Hard deletes are authoritative;
-- realtime broadcasts them (replica identity full).
-- ---------------------------------------------------------------------------

create table public.products (
  id text primary key,
  sku text not null default '',
  product_code text not null default '',
  supplier_product_no text not null default '',
  product_name text not null default '',
  product_image text,
  unit_price numeric(20, 4),
  currency text not null default '',
  category text,
  unit text,
  remark text,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create index products_sku_idx on public.products (sku);
create index products_product_code_idx on public.products (product_code);

create table public.inventory (
  id text primary key,
  sku text not null default '',
  product_code text not null default '',
  product_name text not null default '',
  current_stock numeric not null default 0,
  available_stock numeric not null default 0,
  inbound_stock numeric not null default 0,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create index inventory_sku_idx on public.inventory (sku);

create table public.demands (
  id text primary key,
  demand_no text not null default '',
  sku text not null default '',
  product_code text not null default '',
  supplier_product_no text not null default '',
  product_name text not null default '',
  required_qty numeric not null default 0,
  target_price numeric(20, 4),
  currency text not null default '',
  required_delivery_date text,
  price_tolerance_percent numeric not null default 0,
  status text not null default '',
  remark text,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create index demands_sku_idx on public.demands (sku);
create index demands_demand_no_idx on public.demands (demand_no);

create table public.pi_headers (
  id text primary key,
  pi_no text not null default '',
  supplier_name text not null default '',
  pi_date text not null default '',
  currency text not null default '',
  source_type text not null default 'excel',
  file_name text not null default '',
  imported_at timestamptz not null default now(),
  remark text,
  in_transit_status text,
  warehouse_arrival_status text,
  expected_arrival_date text,
  warehouse_arrival_date text,
  shipment_date text,
  container_no text,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create index pi_headers_pi_no_idx on public.pi_headers (pi_no);

create table public.pi_lines (
  id text primary key,
  pi_id text not null references public.pi_headers (id) on delete cascade,
  row_no integer not null default 0,
  product_image text,
  sku text not null default '',
  product_code text not null default '',
  supplier_product_no text not null default '',
  product_name text not null default '',
  quantity numeric not null default 0,
  unit_price numeric(20, 4) not null default 0,
  total_amount numeric(20, 2) not null default 0,
  currency text not null default '',
  delivery_date text,
  packing_info text,
  remark text,
  process_meta jsonb,
  raw_data jsonb,
  recognition_status text not null default 'ok',
  user_confirmed boolean not null default false,
  source_file_ref text,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create index pi_lines_pi_id_idx on public.pi_lines (pi_id);

create table public.sea_shipments (
  id text primary key,
  invoice_no text not null default '',
  container_no text not null default '',
  shipment_date text not null default '',
  file_name text not null default '',
  imported_at timestamptz not null default now(),
  in_transit_status text,
  warehouse_arrival_status text,
  expected_arrival_date text,
  warehouse_arrival_date text,
  remark text,
  goods_total_amount numeric(20, 2),
  currency text,
  freight_cost numeric(20, 2),
  freight_currency text,
  line_count integer,
  demand_settled_by_sku jsonb,
  demand_settled_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create index sea_shipments_container_idx on public.sea_shipments (container_no);

create table public.sea_shipment_lines (
  id text primary key,
  shipment_id text not null references public.sea_shipments (id) on delete cascade,
  row_no integer not null default 0,
  barcode text not null default '',
  art_no text not null default '',
  product_name text not null default '',
  quantity numeric not null default 0,
  unit_price numeric(20, 4),
  amount numeric(20, 2),
  cartons numeric,
  gross_weight numeric,
  net_weight numeric,
  cbm numeric,
  matched_pi_line_ids text[] not null default '{}',
  matched_pi_ids text[] not null default '{}',
  match_confidence text,
  candidate_pi_line_ids text[] not null default '{}',
  match_warnings text[] not null default '{}',
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create index sea_shipment_lines_shipment_idx on public.sea_shipment_lines (shipment_id);

create table public.mappings (
  id text primary key,
  supplier_name text not null default '',
  supplier_product_no text not null default '',
  pi_product_name text not null default '',
  mapped_sku text not null default '',
  mapped_product_code text not null default '',
  confirmed_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.sku_aliases (
  id text primary key,
  old_sku text not null default '',
  old_product_code text not null default '',
  new_sku text not null default '',
  new_product_code text not null default '',
  remark text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.templates (
  id text primary key,
  supplier_name text not null default '',
  source_type text not null default '',
  column_mapping_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.exchange_settings (
  id text primary key,
  base_currency text not null default 'CNY',
  rates jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.currency_settings (
  id text primary key,
  preset_currencies text[] not null default '{}',
  default_product_currency text not null default 'CNY',
  default_pi_currency text not null default 'CNY',
  default_demand_currency text not null default 'EUR',
  product_price_tolerance_percent numeric not null default 5,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

do $$
declare
  t text;
begin
  foreach t in array array[
    'products', 'inventory', 'demands', 'pi_headers', 'pi_lines',
    'sea_shipments', 'sea_shipment_lines', 'mappings', 'sku_aliases',
    'templates', 'exchange_settings', 'currency_settings'
  ]
  loop
    execute format(
      'create trigger %I before insert or update on public.%I for each row execute function app_private.touch_row()',
      t || '_touch',
      t
    );
    execute format('alter table public.%I replica identity full', t);
  end loop;
end;
$$;

alter table public.profiles replica identity full;

-- ---------------------------------------------------------------------------
-- Loaders used by atomic RPCs. CamelCase keys match the JSON backup.
-- ---------------------------------------------------------------------------

create or replace function app_private.write_products(p_rows jsonb, p_replace boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_replace then
    delete from public.products;
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;
  insert into public.products (
    id, sku, product_code, supplier_product_no, product_name, product_image,
    unit_price, currency, category, unit, remark, updated_at
  )
  select
    app_private.jtext(r, 'id'),
    coalesce(app_private.jtext(r, 'sku'), ''),
    coalesce(app_private.jtext(r, 'productCode'), ''),
    coalesce(app_private.jtext(r, 'supplierProductNo'), ''),
    coalesce(app_private.jtext(r, 'productName'), ''),
    app_private.jtext(r, 'productImage'),
    app_private.jnum(r, 'unitPrice'),
    coalesce(app_private.jtext(r, 'currency'), ''),
    app_private.jtext(r, 'category'),
    app_private.jtext(r, 'unit'),
    app_private.jtext(r, 'remark'),
    coalesce(app_private.jts(r, 'updatedAt'), now())
  from jsonb_array_elements(p_rows) r
  where app_private.jtext(r, 'id') is not null
  on conflict (id) do update set
    sku = excluded.sku,
    product_code = excluded.product_code,
    supplier_product_no = excluded.supplier_product_no,
    product_name = excluded.product_name,
    product_image = excluded.product_image,
    unit_price = excluded.unit_price,
    currency = excluded.currency,
    category = excluded.category,
    unit = excluded.unit,
    remark = excluded.remark;
end;
$$;

create or replace function app_private.write_inventory(p_rows jsonb, p_replace boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_replace then
    delete from public.inventory;
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;
  insert into public.inventory (
    id, sku, product_code, product_name, current_stock, available_stock, inbound_stock, updated_at
  )
  select
    app_private.jtext(r, 'id'),
    coalesce(app_private.jtext(r, 'sku'), ''),
    coalesce(app_private.jtext(r, 'productCode'), ''),
    coalesce(app_private.jtext(r, 'productName'), ''),
    coalesce(app_private.jnum(r, 'currentStock'), 0),
    coalesce(app_private.jnum(r, 'availableStock'), 0),
    coalesce(app_private.jnum(r, 'inboundStock'), 0),
    coalesce(app_private.jts(r, 'updatedAt'), now())
  from jsonb_array_elements(p_rows) r
  where app_private.jtext(r, 'id') is not null
  on conflict (id) do update set
    sku = excluded.sku,
    product_code = excluded.product_code,
    product_name = excluded.product_name,
    current_stock = excluded.current_stock,
    available_stock = excluded.available_stock,
    inbound_stock = excluded.inbound_stock;
end;
$$;

create or replace function app_private.write_demands(p_rows jsonb, p_replace boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_replace then
    delete from public.demands;
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;
  insert into public.demands (
    id, demand_no, sku, product_code, supplier_product_no, product_name, required_qty,
    target_price, currency, required_delivery_date, price_tolerance_percent, status, remark, updated_at
  )
  select
    app_private.jtext(r, 'id'),
    coalesce(app_private.jtext(r, 'demandNo'), ''),
    coalesce(app_private.jtext(r, 'sku'), ''),
    coalesce(app_private.jtext(r, 'productCode'), ''),
    coalesce(app_private.jtext(r, 'supplierProductNo'), ''),
    coalesce(app_private.jtext(r, 'productName'), ''),
    coalesce(app_private.jnum(r, 'requiredQty'), 0),
    app_private.jnum(r, 'targetPrice'),
    coalesce(app_private.jtext(r, 'currency'), ''),
    app_private.jtext(r, 'requiredDeliveryDate'),
    coalesce(app_private.jnum(r, 'priceTolerancePercent'), 0),
    coalesce(app_private.jtext(r, 'status'), ''),
    app_private.jtext(r, 'remark'),
    coalesce(app_private.jts(r, 'updatedAt'), now())
  from jsonb_array_elements(p_rows) r
  where app_private.jtext(r, 'id') is not null
  on conflict (id) do update set
    demand_no = excluded.demand_no,
    sku = excluded.sku,
    product_code = excluded.product_code,
    supplier_product_no = excluded.supplier_product_no,
    product_name = excluded.product_name,
    required_qty = excluded.required_qty,
    target_price = excluded.target_price,
    currency = excluded.currency,
    required_delivery_date = excluded.required_delivery_date,
    price_tolerance_percent = excluded.price_tolerance_percent,
    status = excluded.status,
    remark = excluded.remark;
end;
$$;

create or replace function app_private.write_pi_headers(p_rows jsonb, p_replace boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_replace then
    delete from public.pi_lines;
    delete from public.pi_headers;
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;
  insert into public.pi_headers (
    id, pi_no, supplier_name, pi_date, currency, source_type, file_name, imported_at, remark,
    in_transit_status, warehouse_arrival_status, expected_arrival_date, warehouse_arrival_date,
    shipment_date, container_no, updated_at
  )
  select
    app_private.jtext(r, 'id'),
    coalesce(app_private.jtext(r, 'piNo'), ''),
    coalesce(app_private.jtext(r, 'supplierName'), ''),
    coalesce(app_private.jtext(r, 'piDate'), ''),
    coalesce(app_private.jtext(r, 'currency'), ''),
    coalesce(app_private.jtext(r, 'sourceType'), 'excel'),
    coalesce(app_private.jtext(r, 'fileName'), ''),
    coalesce(app_private.jts(r, 'importedAt'), now()),
    app_private.jtext(r, 'remark'),
    app_private.jtext(r, 'inTransitStatus'),
    app_private.jtext(r, 'warehouseArrivalStatus'),
    app_private.jtext(r, 'expectedArrivalDate'),
    app_private.jtext(r, 'warehouseArrivalDate'),
    app_private.jtext(r, 'shipmentDate'),
    app_private.jtext(r, 'containerNo'),
    coalesce(app_private.jts(r, 'updatedAt'), now())
  from jsonb_array_elements(p_rows) r
  where app_private.jtext(r, 'id') is not null
  on conflict (id) do update set
    pi_no = excluded.pi_no,
    supplier_name = excluded.supplier_name,
    pi_date = excluded.pi_date,
    currency = excluded.currency,
    source_type = excluded.source_type,
    file_name = excluded.file_name,
    imported_at = excluded.imported_at,
    remark = excluded.remark,
    in_transit_status = excluded.in_transit_status,
    warehouse_arrival_status = excluded.warehouse_arrival_status,
    expected_arrival_date = excluded.expected_arrival_date,
    warehouse_arrival_date = excluded.warehouse_arrival_date,
    shipment_date = excluded.shipment_date,
    container_no = excluded.container_no;
end;
$$;

create or replace function app_private.write_pi_lines(p_rows jsonb, p_replace boolean, p_pi_id text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_replace and p_pi_id is null then
    delete from public.pi_lines;
  elsif p_pi_id is not null then
    delete from public.pi_lines where pi_id = p_pi_id;
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;
  insert into public.pi_lines (
    id, pi_id, row_no, product_image, sku, product_code, supplier_product_no, product_name,
    quantity, unit_price, total_amount, currency, delivery_date, packing_info, remark,
    process_meta, raw_data, recognition_status, user_confirmed, source_file_ref, updated_at
  )
  select
    app_private.jtext(r, 'id'),
    coalesce(p_pi_id, app_private.jtext(r, 'piId')),
    coalesce(app_private.jint(r, 'rowNo'), 0),
    app_private.jtext(r, 'productImage'),
    coalesce(app_private.jtext(r, 'sku'), ''),
    coalesce(app_private.jtext(r, 'productCode'), ''),
    coalesce(app_private.jtext(r, 'supplierProductNo'), ''),
    coalesce(app_private.jtext(r, 'productName'), ''),
    coalesce(app_private.jnum(r, 'quantity'), 0),
    coalesce(app_private.jnum(r, 'unitPrice'), 0),
    coalesce(app_private.jnum(r, 'totalAmount'), 0),
    coalesce(app_private.jtext(r, 'currency'), ''),
    app_private.jtext(r, 'deliveryDate'),
    app_private.jtext(r, 'packingInfo'),
    app_private.jtext(r, 'remark'),
    r->'processMeta',
    r->'rawData',
    coalesce(app_private.jtext(r, 'recognitionStatus'), 'ok'),
    coalesce((r->>'userConfirmed')::boolean, false),
    app_private.jtext(r, 'sourceFileRef'),
    coalesce(app_private.jts(r, 'updatedAt'), now())
  from jsonb_array_elements(p_rows) r
  where app_private.jtext(r, 'id') is not null
  on conflict (id) do update set
    pi_id = excluded.pi_id,
    row_no = excluded.row_no,
    product_image = excluded.product_image,
    sku = excluded.sku,
    product_code = excluded.product_code,
    supplier_product_no = excluded.supplier_product_no,
    product_name = excluded.product_name,
    quantity = excluded.quantity,
    unit_price = excluded.unit_price,
    total_amount = excluded.total_amount,
    currency = excluded.currency,
    delivery_date = excluded.delivery_date,
    packing_info = excluded.packing_info,
    remark = excluded.remark,
    process_meta = excluded.process_meta,
    raw_data = excluded.raw_data,
    recognition_status = excluded.recognition_status,
    user_confirmed = excluded.user_confirmed,
    source_file_ref = excluded.source_file_ref;
end;
$$;

create or replace function app_private.write_sea_shipments(p_rows jsonb, p_replace boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_replace then
    delete from public.sea_shipment_lines;
    delete from public.sea_shipments;
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;
  insert into public.sea_shipments (
    id, invoice_no, container_no, shipment_date, file_name, imported_at,
    in_transit_status, warehouse_arrival_status, expected_arrival_date, warehouse_arrival_date,
    remark, goods_total_amount, currency, freight_cost, freight_currency, line_count,
    demand_settled_by_sku, demand_settled_at, updated_at
  )
  select
    app_private.jtext(r, 'id'),
    coalesce(app_private.jtext(r, 'invoiceNo'), ''),
    coalesce(app_private.jtext(r, 'containerNo'), ''),
    coalesce(app_private.jtext(r, 'shipmentDate'), ''),
    coalesce(app_private.jtext(r, 'fileName'), ''),
    coalesce(app_private.jts(r, 'importedAt'), now()),
    app_private.jtext(r, 'inTransitStatus'),
    app_private.jtext(r, 'warehouseArrivalStatus'),
    app_private.jtext(r, 'expectedArrivalDate'),
    app_private.jtext(r, 'warehouseArrivalDate'),
    app_private.jtext(r, 'remark'),
    app_private.jnum(r, 'goodsTotalAmount'),
    app_private.jtext(r, 'currency'),
    app_private.jnum(r, 'freightCost'),
    app_private.jtext(r, 'freightCurrency'),
    app_private.jint(r, 'lineCount'),
    r->'demandSettledBySku',
    app_private.jts(r, 'demandSettledAt'),
    coalesce(app_private.jts(r, 'updatedAt'), now())
  from jsonb_array_elements(p_rows) r
  where app_private.jtext(r, 'id') is not null
  on conflict (id) do update set
    invoice_no = excluded.invoice_no,
    container_no = excluded.container_no,
    shipment_date = excluded.shipment_date,
    file_name = excluded.file_name,
    imported_at = excluded.imported_at,
    in_transit_status = excluded.in_transit_status,
    warehouse_arrival_status = excluded.warehouse_arrival_status,
    expected_arrival_date = excluded.expected_arrival_date,
    warehouse_arrival_date = excluded.warehouse_arrival_date,
    remark = excluded.remark,
    goods_total_amount = excluded.goods_total_amount,
    currency = excluded.currency,
    freight_cost = excluded.freight_cost,
    freight_currency = excluded.freight_currency,
    line_count = excluded.line_count,
    demand_settled_by_sku = excluded.demand_settled_by_sku,
    demand_settled_at = excluded.demand_settled_at;
end;
$$;

create or replace function app_private.write_sea_lines(p_rows jsonb, p_replace boolean, p_shipment_id text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_replace and p_shipment_id is null then
    delete from public.sea_shipment_lines;
  elsif p_shipment_id is not null then
    delete from public.sea_shipment_lines where shipment_id = p_shipment_id;
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;
  insert into public.sea_shipment_lines (
    id, shipment_id, row_no, barcode, art_no, product_name, quantity, unit_price, amount,
    cartons, gross_weight, net_weight, cbm, matched_pi_line_ids, matched_pi_ids,
    match_confidence, candidate_pi_line_ids, match_warnings, updated_at
  )
  select
    app_private.jtext(r, 'id'),
    coalesce(p_shipment_id, app_private.jtext(r, 'shipmentId')),
    coalesce(app_private.jint(r, 'rowNo'), 0),
    coalesce(app_private.jtext(r, 'barcode'), ''),
    coalesce(app_private.jtext(r, 'artNo'), ''),
    coalesce(app_private.jtext(r, 'productName'), ''),
    coalesce(app_private.jnum(r, 'quantity'), 0),
    app_private.jnum(r, 'unitPrice'),
    app_private.jnum(r, 'amount'),
    app_private.jnum(r, 'cartons'),
    app_private.jnum(r, 'grossWeight'),
    app_private.jnum(r, 'netWeight'),
    app_private.jnum(r, 'cbm'),
    app_private.jtexts(r, 'matchedPiLineIds'),
    app_private.jtexts(r, 'matchedPiIds'),
    app_private.jtext(r, 'matchConfidence'),
    app_private.jtexts(r, 'candidatePiLineIds'),
    app_private.jtexts(r, 'matchWarnings'),
    coalesce(app_private.jts(r, 'updatedAt'), now())
  from jsonb_array_elements(p_rows) r
  where app_private.jtext(r, 'id') is not null
  on conflict (id) do update set
    shipment_id = excluded.shipment_id,
    row_no = excluded.row_no,
    barcode = excluded.barcode,
    art_no = excluded.art_no,
    product_name = excluded.product_name,
    quantity = excluded.quantity,
    unit_price = excluded.unit_price,
    amount = excluded.amount,
    cartons = excluded.cartons,
    gross_weight = excluded.gross_weight,
    net_weight = excluded.net_weight,
    cbm = excluded.cbm,
    matched_pi_line_ids = excluded.matched_pi_line_ids,
    matched_pi_ids = excluded.matched_pi_ids,
    match_confidence = excluded.match_confidence,
    candidate_pi_line_ids = excluded.candidate_pi_line_ids,
    match_warnings = excluded.match_warnings;
end;
$$;

create or replace function app_private.write_mappings(p_rows jsonb, p_replace boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_replace then
    delete from public.mappings;
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;
  insert into public.mappings (
    id, supplier_name, supplier_product_no, pi_product_name, mapped_sku, mapped_product_code, confirmed_at, updated_at
  )
  select
    app_private.jtext(r, 'id'),
    coalesce(app_private.jtext(r, 'supplierName'), ''),
    coalesce(app_private.jtext(r, 'supplierProductNo'), ''),
    coalesce(app_private.jtext(r, 'piProductName'), ''),
    coalesce(app_private.jtext(r, 'mappedSku'), ''),
    coalesce(app_private.jtext(r, 'mappedProductCode'), ''),
    coalesce(app_private.jts(r, 'confirmedAt'), now()),
    coalesce(app_private.jts(r, 'updatedAt'), now())
  from jsonb_array_elements(p_rows) r
  where app_private.jtext(r, 'id') is not null
  on conflict (id) do update set
    supplier_name = excluded.supplier_name,
    supplier_product_no = excluded.supplier_product_no,
    pi_product_name = excluded.pi_product_name,
    mapped_sku = excluded.mapped_sku,
    mapped_product_code = excluded.mapped_product_code,
    confirmed_at = excluded.confirmed_at;
end;
$$;

create or replace function app_private.write_sku_aliases(p_rows jsonb, p_replace boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_replace then
    delete from public.sku_aliases;
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;
  insert into public.sku_aliases (
    id, old_sku, old_product_code, new_sku, new_product_code, remark, created_at, updated_at
  )
  select
    app_private.jtext(r, 'id'),
    coalesce(app_private.jtext(r, 'oldSku'), ''),
    coalesce(app_private.jtext(r, 'oldProductCode'), ''),
    coalesce(app_private.jtext(r, 'newSku'), ''),
    coalesce(app_private.jtext(r, 'newProductCode'), ''),
    app_private.jtext(r, 'remark'),
    coalesce(app_private.jts(r, 'createdAt'), now()),
    coalesce(app_private.jts(r, 'updatedAt'), now())
  from jsonb_array_elements(p_rows) r
  where app_private.jtext(r, 'id') is not null
  on conflict (id) do update set
    old_sku = excluded.old_sku,
    old_product_code = excluded.old_product_code,
    new_sku = excluded.new_sku,
    new_product_code = excluded.new_product_code,
    remark = excluded.remark,
    created_at = excluded.created_at;
end;
$$;

create or replace function app_private.write_templates(p_rows jsonb, p_replace boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_replace then
    delete from public.templates;
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    return;
  end if;
  insert into public.templates (
    id, supplier_name, source_type, column_mapping_json, created_at, updated_at
  )
  select
    app_private.jtext(r, 'id'),
    coalesce(app_private.jtext(r, 'supplierName'), ''),
    coalesce(app_private.jtext(r, 'sourceType'), ''),
    coalesce(r->'columnMappingJson', '{}'::jsonb),
    coalesce(app_private.jts(r, 'createdAt'), now()),
    coalesce(app_private.jts(r, 'updatedAt'), now())
  from jsonb_array_elements(p_rows) r
  where app_private.jtext(r, 'id') is not null
  on conflict (id) do update set
    supplier_name = excluded.supplier_name,
    source_type = excluded.source_type,
    column_mapping_json = excluded.column_mapping_json,
    created_at = excluded.created_at;
end;
$$;

create or replace function app_private.write_exchange(p_row jsonb, p_replace boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_row is null or jsonb_typeof(p_row) <> 'object' then
    if p_replace then
      delete from public.exchange_settings;
    end if;
    return;
  end if;
  insert into public.exchange_settings (id, base_currency, rates, updated_at)
  values (
    coalesce(app_private.jtext(p_row, 'id'), 'default'),
    coalesce(app_private.jtext(p_row, 'baseCurrency'), 'CNY'),
    coalesce(p_row->'rates', '{}'::jsonb),
    coalesce(app_private.jts(p_row, 'updatedAt'), now())
  )
  on conflict (id) do update set
    base_currency = excluded.base_currency,
    rates = excluded.rates;
end;
$$;

create or replace function app_private.write_currency(p_row jsonb, p_replace boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_row is null or jsonb_typeof(p_row) <> 'object' then
    if p_replace then
      delete from public.currency_settings;
    end if;
    return;
  end if;
  insert into public.currency_settings (
    id, preset_currencies, default_product_currency, default_pi_currency,
    default_demand_currency, product_price_tolerance_percent, updated_at
  )
  values (
    coalesce(app_private.jtext(p_row, 'id'), 'default'),
    app_private.jtexts(p_row, 'presetCurrencies'),
    coalesce(app_private.jtext(p_row, 'defaultProductCurrency'), 'CNY'),
    coalesce(app_private.jtext(p_row, 'defaultPICurrency'), 'CNY'),
    coalesce(app_private.jtext(p_row, 'defaultDemandCurrency'), 'EUR'),
    coalesce(app_private.jnum(p_row, 'productPriceTolerancePercent'), 5),
    coalesce(app_private.jts(p_row, 'updatedAt'), now())
  )
  on conflict (id) do update set
    preset_currencies = excluded.preset_currencies,
    default_product_currency = excluded.default_product_currency,
    default_pi_currency = excluded.default_pi_currency,
    default_demand_currency = excluded.default_demand_currency,
    product_price_tolerance_percent = excluded.product_price_tolerance_percent;
end;
$$;

create or replace function app_private.apply_backup(p_data jsonb, p_replace boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    raise exception 'backup data is missing';
  end if;
  perform app_private.write_products(p_data->'products', p_replace);
  perform app_private.write_inventory(p_data->'inventory', p_replace);
  perform app_private.write_demands(p_data->'demands', p_replace);
  perform app_private.write_pi_headers(p_data->'piHeaders', p_replace);
  perform app_private.write_pi_lines(p_data->'piLines', p_replace, null);
  perform app_private.write_sea_shipments(p_data->'seaShipments', p_replace);
  perform app_private.write_sea_lines(p_data->'seaShipmentLines', p_replace, null);
  perform app_private.write_mappings(p_data->'mappings', p_replace);
  perform app_private.write_sku_aliases(coalesce(p_data->'skuAliases', '[]'::jsonb), p_replace);
  perform app_private.write_templates(p_data->'templates', p_replace);
  perform app_private.write_exchange(p_data->'exchangeSettings', p_replace);
  perform app_private.write_currency(p_data->'currencySettings', p_replace);
end;
$$;

revoke all on function app_private.write_products(jsonb, boolean) from public, anon, authenticated;
revoke all on function app_private.write_inventory(jsonb, boolean) from public, anon, authenticated;
revoke all on function app_private.write_demands(jsonb, boolean) from public, anon, authenticated;
revoke all on function app_private.write_pi_headers(jsonb, boolean) from public, anon, authenticated;
revoke all on function app_private.write_pi_lines(jsonb, boolean, text) from public, anon, authenticated;
revoke all on function app_private.write_sea_shipments(jsonb, boolean) from public, anon, authenticated;
revoke all on function app_private.write_sea_lines(jsonb, boolean, text) from public, anon, authenticated;
revoke all on function app_private.write_mappings(jsonb, boolean) from public, anon, authenticated;
revoke all on function app_private.write_sku_aliases(jsonb, boolean) from public, anon, authenticated;
revoke all on function app_private.write_templates(jsonb, boolean) from public, anon, authenticated;
revoke all on function app_private.write_exchange(jsonb, boolean) from public, anon, authenticated;
revoke all on function app_private.write_currency(jsonb, boolean) from public, anon, authenticated;
revoke all on function app_private.apply_backup(jsonb, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Public RPCs
-- ---------------------------------------------------------------------------

create or replace function public.has_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.profiles where role = 'admin')
$$;

create or replace function public.claim_first_admin()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_username text;
  v_id uuid;
begin
  v_id := auth.uid();
  if v_id is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  -- Serialize concurrent claims so only one caller can become the first admin.
  perform pg_advisory_xact_lock(hashtext('pi_workbench_claim_first_admin'));
  if exists (select 1 from public.profiles where role = 'admin') then
    raise exception '管理员已存在';
  end if;
  select email into v_email from auth.users where id = v_id;
  v_username := coalesce(nullif(split_part(coalesce(v_email, ''), '@', 1), ''), 'admin');
  insert into public.profiles (id, username, display_name, role)
  values (v_id, v_username, coalesce(v_email, v_username), 'admin')
  on conflict (id) do update set role = 'admin', updated_at = now();
end;
$$;

create or replace function public.list_accounts()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app_private.assert_role(array['admin']);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id,
      'email', u.email,
      'username', p.username,
      'displayName', p.display_name,
      'role', p.role
    ) order by p.created_at)
    from public.profiles p
    join auth.users u on u.id = p.id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.admin_create_user(
  p_email text,
  p_password text,
  p_username text,
  p_display_name text,
  p_role text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := extensions.gen_random_uuid();
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_username text := lower(btrim(coalesce(p_username, '')));
  v_name text := btrim(coalesce(p_display_name, ''));
  v_role text := btrim(coalesce(p_role, ''));
begin
  perform app_private.assert_role(array['admin']);
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception '请填写有效邮箱';
  end if;
  if v_username !~ '^[a-z0-9_.-]{2,32}$' then
    raise exception '用户名须为 2–32 位字母、数字、下划线、点或连字符';
  end if;
  if v_role not in ('admin', 'domestic', 'overseas') then
    raise exception '无效的角色';
  end if;
  if length(coalesce(p_password, '')) < 6 then
    raise exception '密码至少 6 位';
  end if;
  if v_name = '' then
    v_name := v_username;
  end if;

  perform app_private.insert_auth_row('users', jsonb_build_object(
    'instance_id', '00000000-0000-0000-0000-000000000000',
    'id', v_id,
    'aud', 'authenticated',
    'role', 'authenticated',
    'email', v_email,
    'encrypted_password', extensions.crypt(p_password, extensions.gen_salt('bf')),
    'email_confirmed_at', now(),
    'raw_app_meta_data', jsonb_build_object(
      'provider', 'email',
      'providers', jsonb_build_array('email'),
      'role', v_role
    ),
    'raw_user_meta_data', jsonb_build_object('username', v_username, 'display_name', v_name),
    'created_at', now(),
    'updated_at', now(),
    'confirmation_token', '',
    'email_change', '',
    'email_change_token_new', '',
    'recovery_token', '',
    'email_change_token_current', '',
    'phone_change', '',
    'phone_change_token', '',
    'reauthentication_token', '',
    'is_sso_user', false,
    'is_anonymous', false
  ));

  perform app_private.insert_auth_row('identities', jsonb_build_object(
    'id', extensions.gen_random_uuid(),
    'user_id', v_id,
    'identity_data', jsonb_build_object('sub', v_id::text, 'email', v_email, 'email_verified', true),
    'provider', 'email',
    'provider_id', v_id::text,
    'last_sign_in_at', now(),
    'created_at', now(),
    'updated_at', now(),
    'email', v_email
  ));

  insert into public.profiles (id, username, display_name, role)
  values (v_id, v_username, v_name, v_role);

  return v_id;
exception
  when unique_violation then
    raise exception '邮箱或用户名已存在';
end;
$$;

create or replace function public.admin_update_user(
  p_id uuid,
  p_display_name text,
  p_role text,
  p_password text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := btrim(coalesce(p_role, ''));
  v_name text := btrim(coalesce(p_display_name, ''));
  v_current text;
begin
  perform app_private.assert_role(array['admin']);
  if v_role not in ('admin', 'domestic', 'overseas') then
    raise exception '无效的角色';
  end if;
  select role into v_current from public.profiles where id = p_id;
  if v_current is null then
    raise exception '账号不存在';
  end if;
  if v_current = 'admin' and v_role <> 'admin' and (
    select count(*) from public.profiles where role = 'admin'
  ) <= 1 then
    raise exception '必须保留至少一名管理员';
  end if;
  if v_name = '' then
    raise exception '请填写显示名称';
  end if;

  update public.profiles
  set display_name = v_name, role = v_role, updated_at = now()
  where id = p_id;

  if p_password is not null and length(btrim(p_password)) > 0 then
    if length(p_password) < 6 then
      raise exception '密码至少 6 位';
    end if;
    update auth.users
    set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')),
        updated_at = now()
    where id = p_id;
  end if;
end;
$$;

create or replace function public.admin_delete_user(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text;
begin
  perform app_private.assert_role(array['admin']);
  if p_id = auth.uid() then
    raise exception '不能删除当前登录账号';
  end if;
  select role into v_role from public.profiles where id = p_id;
  if v_role = 'admin' and (select count(*) from public.profiles where role = 'admin') <= 1 then
    raise exception '必须保留至少一名管理员';
  end if;
  delete from auth.users where id = p_id;
end;
$$;

create or replace function public.replace_products(p_rows jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app_private.assert_role(array['admin']);
  perform app_private.write_products(coalesce(p_rows, '[]'::jsonb), true);
end;
$$;

create or replace function public.save_pi(p_header jsonb, p_lines jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id text;
begin
  perform app_private.assert_role(array['admin', 'domestic']);
  if p_header is null or jsonb_typeof(p_header) <> 'object' then
    raise exception '缺少 PI 头';
  end if;
  v_id := app_private.jtext(p_header, 'id');
  if v_id is null then
    raise exception '缺少 PI id';
  end if;
  perform app_private.write_pi_headers(jsonb_build_array(p_header), false);
  perform app_private.write_pi_lines(coalesce(p_lines, '[]'::jsonb), false, v_id);
end;
$$;

create or replace function public.save_shipment(p_header jsonb, p_lines jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id text;
begin
  perform app_private.assert_role(array['admin', 'domestic']);
  if p_header is null or jsonb_typeof(p_header) <> 'object' then
    raise exception '缺少海运记录';
  end if;
  v_id := app_private.jtext(p_header, 'id');
  if v_id is null then
    raise exception '缺少海运 id';
  end if;
  perform app_private.write_sea_shipments(jsonb_build_array(p_header), false);
  perform app_private.write_sea_lines(coalesce(p_lines, '[]'::jsonb), false, v_id);
end;
$$;

create or replace function public.admin_clear(p_scope text, p_pi_id text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app_private.assert_role(array['admin']);
  case p_scope
    when 'all' then
      delete from public.sea_shipment_lines;
      delete from public.sea_shipments;
      delete from public.pi_lines;
      delete from public.pi_headers;
      delete from public.demands;
      delete from public.inventory;
      delete from public.products;
      delete from public.mappings;
      delete from public.sku_aliases;
      delete from public.templates;
      delete from public.exchange_settings;
      delete from public.currency_settings;
    when 'products' then
      delete from public.products;
    when 'inventory' then
      delete from public.inventory;
    when 'demands' then
      delete from public.demands;
    when 'pi' then
      delete from public.pi_lines;
      delete from public.pi_headers;
    when 'pi_lines' then
      if p_pi_id is null or btrim(p_pi_id) = '' then
        raise exception '缺少 PI id';
      end if;
      delete from public.pi_lines where pi_id = p_pi_id;
    when 'one_pi' then
      if p_pi_id is null or btrim(p_pi_id) = '' then
        raise exception '缺少 PI id';
      end if;
      delete from public.pi_headers where id = p_pi_id;
    when 'sea' then
      delete from public.sea_shipment_lines;
      delete from public.sea_shipments;
    else
      raise exception '未知的清空范围';
  end case;
end;
$$;

create or replace function public.import_backup(p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app_private.assert_role(array['admin']);
  perform app_private.apply_backup(p_data, true);
end;
$$;

create or replace function public.merge_backup(p_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app_private.assert_role(array['admin']);
  perform app_private.apply_backup(p_data, false);
end;
$$;

revoke all on function public.has_admin() from public, anon;
revoke all on function public.claim_first_admin() from public, anon;
revoke all on function public.list_accounts() from public, anon;
revoke all on function public.admin_create_user(text, text, text, text, text) from public, anon;
revoke all on function public.admin_update_user(uuid, text, text, text) from public, anon;
revoke all on function public.admin_delete_user(uuid) from public, anon;
revoke all on function public.replace_products(jsonb) from public, anon;
revoke all on function public.save_pi(jsonb, jsonb) from public, anon;
revoke all on function public.save_shipment(jsonb, jsonb) from public, anon;
revoke all on function public.admin_clear(text, text) from public, anon;
revoke all on function public.import_backup(jsonb) from public, anon;
revoke all on function public.merge_backup(jsonb) from public, anon;

grant execute on function public.has_admin() to authenticated;
grant execute on function public.claim_first_admin() to authenticated;
grant execute on function public.list_accounts() to authenticated;
grant execute on function public.admin_create_user(text, text, text, text, text) to authenticated;
grant execute on function public.admin_update_user(uuid, text, text, text) to authenticated;
grant execute on function public.admin_delete_user(uuid) to authenticated;
grant execute on function public.replace_products(jsonb) to authenticated;
grant execute on function public.save_pi(jsonb, jsonb) to authenticated;
grant execute on function public.save_shipment(jsonb, jsonb) to authenticated;
grant execute on function public.admin_clear(text, text) to authenticated;
grant execute on function public.import_backup(jsonb) to authenticated, service_role;
grant execute on function public.merge_backup(jsonb) to authenticated, service_role;

grant usage on schema app_private to authenticated;
grant execute on function app_private.workbench_role() to authenticated;
revoke all on function app_private.workbench_role() from public, anon;

-- ---------------------------------------------------------------------------
-- RLS. domestic may update products (PI 图片回写) and demands (到仓扣减).
-- Mass clear and full-table replace stay on admin RPCs.
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table public.inventory enable row level security;
alter table public.demands enable row level security;
alter table public.pi_headers enable row level security;
alter table public.pi_lines enable row level security;
alter table public.sea_shipments enable row level security;
alter table public.sea_shipment_lines enable row level security;
alter table public.mappings enable row level security;
alter table public.sku_aliases enable row level security;
alter table public.templates enable row level security;
alter table public.exchange_settings enable row level security;
alter table public.currency_settings enable row level security;

alter table public.profiles force row level security;
alter table public.products force row level security;
alter table public.inventory force row level security;
alter table public.demands force row level security;
alter table public.pi_headers force row level security;
alter table public.pi_lines force row level security;
alter table public.sea_shipments force row level security;
alter table public.sea_shipment_lines force row level security;
alter table public.mappings force row level security;
alter table public.sku_aliases force row level security;
alter table public.templates force row level security;
alter table public.exchange_settings force row level security;
alter table public.currency_settings force row level security;

create policy profiles_select on public.profiles
  for select to authenticated
  using (
    id = (select auth.uid())
    or (select app_private.workbench_role()) = 'admin'
  );

create policy products_select on public.products
  for select to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'));

create policy products_admin_write on public.products
  for all to authenticated
  using ((select app_private.workbench_role()) = 'admin')
  with check ((select app_private.workbench_role()) = 'admin');

create policy products_domestic_update on public.products
  for update to authenticated
  using ((select app_private.workbench_role()) = 'domestic')
  with check ((select app_private.workbench_role()) = 'domestic');

create policy inventory_select on public.inventory
  for select to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'));

create policy inventory_admin_write on public.inventory
  for all to authenticated
  using ((select app_private.workbench_role()) = 'admin')
  with check ((select app_private.workbench_role()) = 'admin');

create policy demands_all on public.demands
  for all to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'))
  with check ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'));

create policy pi_headers_select on public.pi_headers
  for select to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'));

create policy pi_headers_write on public.pi_headers
  for all to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic'))
  with check ((select app_private.workbench_role()) in ('admin', 'domestic'));

create policy pi_lines_select on public.pi_lines
  for select to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'));

create policy pi_lines_write on public.pi_lines
  for all to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic'))
  with check ((select app_private.workbench_role()) in ('admin', 'domestic'));

create policy sea_shipments_select on public.sea_shipments
  for select to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'));

create policy sea_shipments_write on public.sea_shipments
  for all to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic'))
  with check ((select app_private.workbench_role()) in ('admin', 'domestic'));

create policy sea_lines_select on public.sea_shipment_lines
  for select to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'));

create policy sea_lines_write on public.sea_shipment_lines
  for all to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic'))
  with check ((select app_private.workbench_role()) in ('admin', 'domestic'));

create policy mappings_select on public.mappings
  for select to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'));

create policy mappings_write on public.mappings
  for all to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic'))
  with check ((select app_private.workbench_role()) in ('admin', 'domestic'));

create policy sku_aliases_select on public.sku_aliases
  for select to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'));

create policy sku_aliases_write on public.sku_aliases
  for all to authenticated
  using ((select app_private.workbench_role()) = 'admin')
  with check ((select app_private.workbench_role()) = 'admin');

create policy templates_all on public.templates
  for all to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'))
  with check ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'));

create policy exchange_select on public.exchange_settings
  for select to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'));

create policy exchange_write on public.exchange_settings
  for all to authenticated
  using ((select app_private.workbench_role()) = 'admin')
  with check ((select app_private.workbench_role()) = 'admin');

create policy currency_select on public.currency_settings
  for select to authenticated
  using ((select app_private.workbench_role()) in ('admin', 'domestic', 'overseas'));

create policy currency_write on public.currency_settings
  for all to authenticated
  using ((select app_private.workbench_role()) = 'admin')
  with check ((select app_private.workbench_role()) = 'admin');

grant select, insert, update, delete on public.products to authenticated;
grant select, insert, update, delete on public.inventory to authenticated;
grant select, insert, update, delete on public.demands to authenticated;
grant select, insert, update, delete on public.pi_headers to authenticated;
grant select, insert, update, delete on public.pi_lines to authenticated;
grant select, insert, update, delete on public.sea_shipments to authenticated;
grant select, insert, update, delete on public.sea_shipment_lines to authenticated;
grant select, insert, update, delete on public.mappings to authenticated;
grant select, insert, update, delete on public.sku_aliases to authenticated;
grant select, insert, update, delete on public.templates to authenticated;
grant select, insert, update, delete on public.exchange_settings to authenticated;
grant select, insert, update, delete on public.currency_settings to authenticated;
grant select on public.profiles to authenticated;

revoke all on public.profiles from anon;
revoke all on public.products from anon;
revoke all on public.inventory from anon;
revoke all on public.demands from anon;
revoke all on public.pi_headers from anon;
revoke all on public.pi_lines from anon;
revoke all on public.sea_shipments from anon;
revoke all on public.sea_shipment_lines from anon;
revoke all on public.mappings from anon;
revoke all on public.sku_aliases from anon;
revoke all on public.templates from anon;
revoke all on public.exchange_settings from anon;
revoke all on public.currency_settings from anon;

alter publication supabase_realtime add table
  public.profiles,
  public.products,
  public.inventory,
  public.demands,
  public.pi_headers,
  public.pi_lines,
  public.sea_shipments,
  public.sea_shipment_lines,
  public.mappings,
  public.sku_aliases,
  public.templates,
  public.exchange_settings,
  public.currency_settings;
