-- Super admin is the single account that won claim_first_admin.
-- Administrative RPCs stay granted to authenticated so that account can call
-- them through the Data API, and each function rejects everyone else.
-- service_role still passes the check so the offline import script can run.
-- The flag is not client-writable: profiles has no update policy, and a
-- trigger rejects any change that did not come from claim_first_admin.

alter table public.profiles
  add column if not exists is_super_admin boolean not null default false;

comment on column public.profiles.is_super_admin is
  'True only for the account that claimed first admin. Clients cannot set this.';

create or replace function app_private.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select p.is_super_admin from public.profiles p where p.id = auth.uid()),
    false
  )
$$;

create or replace function app_private.assert_super_admin()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.role() = 'service_role' then
    return;
  end if;
  if not app_private.is_super_admin() then
    raise exception 'permission denied' using errcode = '42501';
  end if;
end;
$$;

create or replace function app_private.protect_super_admin_flag()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  allowed boolean := current_setting('app.allow_super_admin_write', true) = '1'
    or auth.role() = 'service_role';
begin
  if tg_op = 'INSERT' then
    if new.is_super_admin and not allowed then
      raise exception 'cannot grant super admin' using errcode = '42501';
    end if;
    if new.is_super_admin and exists (select 1 from public.profiles where is_super_admin) then
      raise exception '终极管理员已存在' using errcode = '42501';
    end if;
    return new;
  end if;

  if old.is_super_admin and new.role is distinct from 'admin' and not allowed then
    raise exception '不能取消终极管理员的管理员身份' using errcode = '42501';
  end if;

  if new.is_super_admin is distinct from old.is_super_admin and not allowed then
    raise exception 'cannot change super admin flag' using errcode = '42501';
  end if;

  if new.is_super_admin and not old.is_super_admin and exists (
    select 1 from public.profiles where is_super_admin and id is distinct from new.id
  ) then
    raise exception '终极管理员已存在' using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger if exists profiles_protect_super_admin on public.profiles;
create trigger profiles_protect_super_admin
  before insert or update on public.profiles
  for each row execute function app_private.protect_super_admin_flag();

revoke all on function app_private.is_super_admin() from public, anon;
grant execute on function app_private.is_super_admin() to authenticated;
revoke all on function app_private.assert_super_admin() from public, anon, authenticated;
revoke all on function app_private.protect_super_admin_flag() from public, anon, authenticated;

create or replace function public.has_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.profiles where is_super_admin)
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
  perform pg_advisory_xact_lock(hashtext('pi_workbench_claim_first_admin'));
  if exists (select 1 from public.profiles where is_super_admin) then
    raise exception '终极管理员已存在';
  end if;
  perform set_config('app.allow_super_admin_write', '1', true);
  select email into v_email from auth.users where id = v_id;
  v_username := coalesce(nullif(split_part(coalesce(v_email, ''), '@', 1), ''), 'admin');
  insert into public.profiles (id, username, display_name, role, is_super_admin)
  values (v_id, v_username, coalesce(v_email, v_username), 'admin', true)
  on conflict (id) do update
    set role = 'admin',
        is_super_admin = true,
        updated_at = now();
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
  perform app_private.assert_super_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id,
      'email', u.email,
      'username', p.username,
      'displayName', p.display_name,
      'role', p.role,
      'isSuperAdmin', p.is_super_admin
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
  perform app_private.assert_super_admin();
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

  insert into public.profiles (id, username, display_name, role, is_super_admin)
  values (v_id, v_username, v_name, v_role, false);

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
  v_super boolean;
begin
  perform app_private.assert_super_admin();
  if v_role not in ('admin', 'domestic', 'overseas') then
    raise exception '无效的角色';
  end if;
  select role, is_super_admin into v_current, v_super
  from public.profiles where id = p_id;
  if v_current is null then
    raise exception '账号不存在';
  end if;
  if v_super and v_role <> 'admin' then
    raise exception '不能取消终极管理员的管理员身份';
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
  v_super boolean;
begin
  perform app_private.assert_super_admin();
  if p_id = auth.uid() then
    raise exception '不能删除当前登录账号';
  end if;
  select role, is_super_admin into v_role, v_super
  from public.profiles where id = p_id;
  if v_super then
    raise exception '不能删除终极管理员';
  end if;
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
  perform app_private.assert_super_admin();
  perform app_private.write_products(coalesce(p_rows, '[]'::jsonb), true);
end;
$$;

create or replace function public.admin_clear(p_scope text, p_pi_id text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app_private.assert_super_admin();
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
  perform app_private.assert_super_admin();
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
  perform app_private.assert_super_admin();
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
grant execute on function public.admin_clear(text, text) to authenticated;
grant execute on function public.import_backup(jsonb) to authenticated, service_role;
grant execute on function public.merge_backup(jsonb) to authenticated, service_role;

-- Settings writes are table API calls, not RPCs. Ordinary admins must not reset them.
drop policy if exists sku_aliases_write on public.sku_aliases;
create policy sku_aliases_write on public.sku_aliases
  for all to authenticated
  using ((select app_private.is_super_admin()))
  with check ((select app_private.is_super_admin()));

drop policy if exists exchange_write on public.exchange_settings;
create policy exchange_write on public.exchange_settings
  for all to authenticated
  using ((select app_private.is_super_admin()))
  with check ((select app_private.is_super_admin()));

drop policy if exists currency_write on public.currency_settings;
create policy currency_write on public.currency_settings
  for all to authenticated
  using ((select app_private.is_super_admin()))
  with check ((select app_private.is_super_admin()));
