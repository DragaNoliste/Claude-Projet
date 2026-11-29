-- Controle Production: migration 5, what the cloud storage needs from the database.
-- Run once, after migrations 1 to 4: SQL Editor > New query > paste > Run.
-- All or nothing. No row is deleted.
--
--  1. Content columns become "json" (kept exactly as written; "jsonb" would reorder the keys).
--  2. Every save gets a new version number, date and author (to detect two people saving the same item).
--  3. The previous parts lists and follow-up files are kept, and every change is written in the history.

begin;

-- ------------------------------------------------------------------ 1. keep the content as written
alter table public.reports          alter column data  type json using data::json;
alter table public.photo_projects   alter column data  type json using data::json;
alter table public.documents        alter column data  type json using data::json;
alter table public.cost_settings    alter column data  type json using data::json;
alter table public.document_history alter column data  type json using data::json;
alter table public.audit_log        alter column before type json using before::json;
alter table public.user_settings    alter column value type json using value::json;
alter table public.spaces           alter column data drop default;
alter table public.spaces           alter column data type json using data::json;
alter table public.spaces           alter column data set default '{}'::json;

-- ------------------------------------------------------------------ 2. version, date, author
create function app.stamp() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  now_ms bigint := floor(extract(epoch from clock_timestamp()) * 1000);
begin
  if tg_op = 'INSERT' then
    if new.version <= 1 then new.version := now_ms; end if;      -- the data import may give the original version
  else
    new.version := greatest(now_ms, old.version + 1);
  end if;
  new.updated_at := now();
  new.updated_by := coalesce((select auth.uid()), new.updated_by);
  return new;
end $$;
revoke all on function app.stamp() from public;

create trigger stamp before insert or update on public.reports        for each row execute function app.stamp();
create trigger stamp before insert or update on public.photo_projects for each row execute function app.stamp();
create trigger stamp before insert or update on public.documents      for each row execute function app.stamp();
create trigger stamp before insert or update on public.cost_settings  for each row execute function app.stamp();

-- ------------------------------------------------------------------ 3a. previous parts lists / follow-up files
create function app.keep_version() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (old.key like 'nomenclature:%' or old.key like 'progress:%')
     and (tg_op = 'DELETE' or old.data::text is distinct from new.data::text) then
    insert into public.document_history (workspace_id, key, data, replaced_by)
    values (old.workspace_id, old.key, old.data, (select auth.uid()));
  end if;
  return null;
end $$;
revoke all on function app.keep_version() from public;
create trigger keep_version after update or delete on public.documents for each row execute function app.keep_version();

-- ------------------------------------------------------------------ 3b. history of the changes
-- Saves of the same item by the same person within 10 minutes form one entry (first value kept).
-- Changes made without a signed-in person (data import with the secret key) are not recorded.
create function app.record_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me     uuid := (select auth.uid());
  o      json := case when tg_op <> 'INSERT' then row_to_json(old) end;
  n      json := case when tg_op <> 'DELETE' then row_to_json(new) end;
  r      json := coalesce(n, o);
  ws     uuid := (r ->> 'workspace_id')::uuid;
  v_kind text := case tg_table_name when 'photo_projects' then 'project' when 'tank_links' then 'link' else 'kv' end;
  v_key  text := case tg_table_name
                   when 'reports' then 'report:' || (r ->> 'id')
                   when 'photo_projects' then 'project:' || (r ->> 'id')
                   when 'cost_settings' then 'costSettings'
                   when 'tank_links' then 'link:' || (r ->> 'kind') || ':' || (r ->> 'key')
                   else r ->> 'key' end;
  column_name text := case when tg_table_name = 'tank_links' then 'tank_id' else 'data' end;
  v_before json := o -> column_name;
  v_after  json := n -> column_name;
  last     public.audit_log%rowtype;
begin
  if me is null then return null; end if;
  if tg_op = 'UPDATE' and v_before::text is not distinct from v_after::text then return null; end if;

  select * into last from public.audit_log a
   where a.workspace_id = ws and a.key = v_key order by a.id desc limit 1;
  if found and last.user_id = me and last.kind = v_kind and now() - last.last_at < interval '10 minutes' then
    update public.audit_log set
      last_at = now(), saves = saves + 1,
      action = case when tg_op = 'DELETE' then 'delete' when last.before is null then 'create' else 'update' end
    where id = last.id;
  else
    insert into public.audit_log (workspace_id, user_id, user_name, kind, key, action, before)
    values (ws, me, (select p.full_name from public.profiles p where p.id = me), v_kind, v_key,
            case tg_op when 'INSERT' then 'create' when 'DELETE' then 'delete' else 'update' end, v_before);
  end if;
  return null;
end $$;
revoke all on function app.record_change() from public;

create trigger record_change after insert or update or delete on public.reports        for each row execute function app.record_change();
create trigger record_change after insert or update or delete on public.photo_projects for each row execute function app.record_change();
create trigger record_change after insert or update or delete on public.documents      for each row execute function app.record_change();
create trigger record_change after insert or update or delete on public.cost_settings  for each row execute function app.record_change();
create trigger record_change after insert or update or delete on public.tank_links     for each row execute function app.record_change();

-- ------------------------------------------------------------------ self-test (undone before the end)
do $$
declare
  ws      uuid;
  admin   uuid;
  v1      bigint;
  v2      bigint;
  kept    int;
  logged  int;
  result  text := 'FAIL';
begin
  select m.workspace_id, m.user_id into ws, admin from public.memberships m where m.role = 'admin' and m.active limit 1;
  begin
    perform set_config('request.jwt.claims', json_build_object('sub', admin)::text, true);
    insert into public.documents (workspace_id, key, data) values (ws, 'nomenclature:self-test', '{"b":1,"a":2}') returning version into v1;
    update public.documents set data = '{"b":3,"a":2}' where workspace_id = ws and key = 'nomenclature:self-test' returning version into v2;
    select count(*) into kept from public.document_history where workspace_id = ws and key = 'nomenclature:self-test';
    select count(*) into logged from public.audit_log where workspace_id = ws and key = 'nomenclature:self-test' and saves = 2;
    if v2 > v1 and v1 > 1000000000000 and kept = 1 and logged = 1 then result := 'OK';
    else result := format('FAIL (versions %s %s, kept %s, logged %s)', v1, v2, kept, logged);
    end if;
    raise exception using errcode = 'ZZ001';
  exception when sqlstate 'ZZ001' then null;
  end;
  perform set_config('app_test.storage', result, false);
end $$;

commit;

-- Check: one row: triggers = 10, self_test = OK, left_behind = 0.
select (select count(*) from pg_trigger t join pg_proc p on p.oid = t.tgfoid join pg_namespace s on s.oid = p.pronamespace
         where s.nspname = 'app' and p.proname in ('stamp', 'keep_version', 'record_change') and not t.tgisinternal) as triggers,
       current_setting('app_test.storage') as self_test,
       (select count(*) from public.documents where key = 'nomenclature:self-test') as left_behind;
