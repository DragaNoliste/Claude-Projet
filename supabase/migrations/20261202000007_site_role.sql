-- Controle Production: migration 7, the "site" role (construction site staff).
-- NOT APPLIED YET. To be run on deployment day, after a backup and with the owner's explicit approval, together with
-- the matching client change (cloud store: receipts go to the "receipts" bucket, see the status file).
-- All or nothing. Nothing is dropped or deleted.
--
-- A site member (role 'site', no space, no cost access) can only work with the parts follow-up:
--   documents  partprogress:* partweights:*  → read
--              partsite:*     partreceipt:*  → read and write
--   bucket "receipts" (PDF / Excel bons de réception) → read and write, path <workspace id>/<file name>
-- It reads nothing else: reports, photos, costs, history, tanks links, other documents stay closed.
-- The existing helpers are tightened first, so that adding the role cannot open anything by accident.

begin;

do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'app') then
    raise exception 'Run migrations 1 to 6 first.';
  end if;
end $$;

-- ------------------------------------------------------------------ the role
alter table public.memberships drop constraint memberships_role_check;
alter table public.memberships add constraint memberships_role_check check (role in ('admin', 'editor', 'viewer', 'site'));
alter table public.memberships add constraint memberships_site_no_space check (role <> 'site' or (space_id is null and not sees_costs));

-- ------------------------------------------------------------------ helpers: a site member is NOT a general reader
create or replace function app.can_read(ws uuid, space text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
    where m.workspace_id = ws and m.user_id = (select auth.uid()) and m.active and m.role <> 'site'
      and (m.space_id is null or space is null or m.space_id = space))
$$;

create function app.is_site(ws uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
    where m.workspace_id = ws and m.user_id = (select auth.uid()) and m.active and m.role = 'site')
$$;
revoke all on function app.is_site(uuid) from public;
grant execute on function app.is_site(uuid) to authenticated, service_role;

-- can_write, can_write_all and sees_costs already exclude 'site' (they list admin / editor, or check sees_costs).

-- ------------------------------------------------------------------ documents: only the parts follow-up
-- (rules are cumulative: these add to the ones of migration 2, which no longer match a site member)
create policy site_read on public.documents for select to authenticated
  using (app.is_site(workspace_id) and key ~ '^(partprogress|partweights|partsite|partreceipt):');
create policy site_add on public.documents for insert to authenticated
  with check (app.is_site(workspace_id) and space_id is null and key ~ '^(partsite|partreceipt):');
create policy site_change on public.documents for update to authenticated
  using (app.is_site(workspace_id) and key ~ '^(partsite|partreceipt):')
  with check (app.is_site(workspace_id) and space_id is null and key ~ '^(partsite|partreceipt):');
-- no delete for site staff

-- ------------------------------------------------------------------ the receipts: PDF / Excel, private bucket
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 15728640, array[
  'application/pdf',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel.sheet.macroEnabled.12']);

-- path: <workspace id>/<file name>; readable by every member who can read the project data, writable by admin,
-- editors without a space, and site staff
create function app.receipt_allowed(path text, writing boolean) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  parts text[] := string_to_array(path, '/');
  ws    uuid;
begin
  if coalesce(array_length(parts, 1), 0) <> 2 or parts[2] = '' then return false; end if;
  if parts[1] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
  ws := parts[1]::uuid;
  if app.is_site(ws) then return true; end if;
  if writing then return app.can_write_all(ws); end if;
  return app.can_read(ws, null);
end $$;
revoke all on function app.receipt_allowed(text, boolean) from public;
grant execute on function app.receipt_allowed(text, boolean) to authenticated, service_role;

create policy "receipts read" on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and app.receipt_allowed(name, false));
create policy "receipts add" on storage.objects for insert to authenticated
  with check (bucket_id = 'receipts' and app.receipt_allowed(name, true));
-- no change / remove for anyone but the administrator
create policy "receipts remove" on storage.objects for delete to authenticated
  using (bucket_id = 'receipts' and app.is_admin((string_to_array(name, '/'))[1]::uuid));

-- the index row of a receipt (table files, key "receipt:…"): site staff may add it, nothing else of that table
create policy site_receipt_read on public.files for select to authenticated
  using (app.is_site(workspace_id) and key like 'receipt:%');
create policy site_receipt_add on public.files for insert to authenticated
  with check (app.is_site(workspace_id) and space_id is null and key like 'receipt:%');

commit;

-- Check: a few rows, "ok" everywhere.
select 'role check' as test, (select pg_get_constraintdef(oid) like '%site%' from pg_constraint where conname = 'memberships_role_check') as ok
union all select 'bucket receipts', exists (select 1 from storage.buckets where id = 'receipts' and not public)
union all select 'site policies on documents', (select count(*) = 3 from pg_policies where schemaname = 'public' and tablename = 'documents' and policyname like 'site_%');
