-- Controle Production: migration 3, private storage for the photos.
-- Run once, after migrations 1 and 2: SQL Editor > New query > paste > Run.
-- All or nothing. Nothing is dropped or deleted.
--
-- Path of a file: <workspace id>/<space id or "shared">/<file name>
-- The rights are the same as for the rest: see migration 2.

begin;

-- "shared" is the folder of the images that belong to no space.
alter table public.spaces add constraint spaces_id_not_reserved check (lower(id) <> 'shared');

-- Private bucket: no public address, every download needs a signed-in user (or a short-lived signed link).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 52428800, array['image/*']);

create function app.photo_allowed(path text, writing boolean) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  parts text[] := string_to_array(path, '/');
  ws    uuid;
  space text;
begin
  if coalesce(array_length(parts, 1), 0) <> 3 then return false; end if;
  if parts[1] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
  if parts[2] = '' or parts[3] = '' then return false; end if;
  ws := parts[1]::uuid;
  space := nullif(parts[2], 'shared');
  if not writing then return app.can_read(ws, space); end if;
  return app.can_write(ws, space) and (space is not null or app.can_write_all(ws));
end $$;

revoke all on function app.photo_allowed(text, boolean) from public;
grant execute on function app.photo_allowed(text, boolean) to authenticated, service_role;

create policy "photos read" on storage.objects for select to authenticated
  using (bucket_id = 'photos' and app.photo_allowed(name, false));
create policy "photos add" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and app.photo_allowed(name, true));
create policy "photos change" on storage.objects for update to authenticated
  using (bucket_id = 'photos' and app.photo_allowed(name, true))
  with check (bucket_id = 'photos' and app.photo_allowed(name, true));
create policy "photos remove" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and app.photo_allowed(name, true));

commit;

-- Check: one row: public = false, rules = 4.
select b.public,
       (select count(*) from pg_policies p
         where p.schemaname = 'storage' and p.tablename = 'objects' and p.policyname like 'photos %') as rules
from storage.buckets b where b.id = 'photos';
