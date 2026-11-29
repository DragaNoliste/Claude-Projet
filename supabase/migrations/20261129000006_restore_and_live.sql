-- Controle Production: migration 6, restoring a previous version and live updates.
-- Run once, after migrations 1 to 5: SQL Editor > New query > paste > Run.
-- All or nothing. No row of your data is deleted.

begin;

-- ------------------------------------------------------------------ history: a restore is its own entry
-- Same function as migration 5, plus: while restoring, always write a NEW entry (kind "restore") that keeps the
-- value being replaced, so that a restore can itself be undone.
create or replace function app.record_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  me        uuid := (select auth.uid());
  restoring boolean := coalesce(current_setting('app.restoring', true), '') = '1';
  o         json := case when tg_op <> 'INSERT' then row_to_json(old) end;
  n         json := case when tg_op <> 'DELETE' then row_to_json(new) end;
  r         json := coalesce(n, o);
  ws        uuid := (r ->> 'workspace_id')::uuid;
  v_kind    text := case tg_table_name when 'photo_projects' then 'project' when 'tank_links' then 'link' else 'kv' end;
  v_key     text := case tg_table_name
                      when 'reports' then 'report:' || (r ->> 'id')
                      when 'photo_projects' then 'project:' || (r ->> 'id')
                      when 'cost_settings' then 'costSettings'
                      when 'tank_links' then 'link:' || (r ->> 'kind') || ':' || (r ->> 'key')
                      else r ->> 'key' end;
  column_name text := case when tg_table_name = 'tank_links' then 'tank_id' else 'data' end;
  v_before  json := o -> column_name;
  v_after   json := n -> column_name;
  last      public.audit_log%rowtype;
begin
  if me is null then return null; end if;
  if tg_op = 'UPDATE' and v_before::text is not distinct from v_after::text then return null; end if;

  select * into last from public.audit_log a
   where a.workspace_id = ws and a.key = v_key order by a.id desc limit 1;
  if not restoring and found and last.user_id = me and last.kind = v_kind and now() - last.last_at < interval '10 minutes' then
    update public.audit_log set
      last_at = now(), saves = saves + 1,
      action = case when tg_op = 'DELETE' then 'delete' when last.before is null then 'create' else 'update' end
    where id = last.id;
  else
    insert into public.audit_log (workspace_id, user_id, user_name, kind, key, action, before)
    values (ws, me, (select p.full_name from public.profiles p where p.id = me),
            case when restoring then 'restore' else v_kind end, v_key,
            case when restoring then 'restore' when tg_op = 'INSERT' then 'create' when tg_op = 'DELETE' then 'delete' else 'update' end,
            v_before);
  end if;
  return null;
end $$;

-- ------------------------------------------------------------------ put a previous version back (administrator)
create function public.restore_change(entry bigint) returns void
language plpgsql security definer set search_path = '' as $$
declare
  e       public.audit_log%rowtype;
  v_kind  text;
  v_rest  text;
begin
  select * into e from public.audit_log a where a.id = entry;
  -- same answer for "unknown" and "not yours": nothing is revealed
  if not found or not app.is_admin(e.workspace_id) then
    raise exception 'Réservé à l’administrateur.' using errcode = '42501';
  end if;
  perform set_config('app.restoring', '1', true);

  if e.key like 'report:%' then
    v_rest := substr(e.key, 8);
    if e.before is null then
      delete from public.reports where workspace_id = e.workspace_id and id = v_rest;
    else
      insert into public.reports (workspace_id, id, space_id, report_date, data)
      values (e.workspace_id, v_rest, split_part(v_rest, ':', 1), split_part(v_rest, ':', 2)::date, e.before)
      on conflict (workspace_id, id) do update set data = excluded.data;
    end if;
  elsif e.key like 'project:%' then
    v_rest := substr(e.key, 9);
    if e.before is null then
      delete from public.photo_projects where workspace_id = e.workspace_id and id = v_rest;
    else
      insert into public.photo_projects (workspace_id, id, space_id, data)
      values (e.workspace_id, v_rest, coalesce(nullif(e.before ->> 'ownerId', ''), 'khalid'), e.before)
      on conflict (workspace_id, id) do update set data = excluded.data, space_id = excluded.space_id;
    end if;
  elsif e.key like 'link:%' then
    v_kind := split_part(e.key, ':', 2);
    v_rest := substr(e.key, length('link:' || v_kind || ':') + 1);
    if e.before is null then
      delete from public.tank_links where workspace_id = e.workspace_id and kind = v_kind and key = v_rest;
    else
      insert into public.tank_links (workspace_id, kind, key, tank_id)
      values (e.workspace_id, v_kind, v_rest, e.before #>> '{}')
      on conflict (workspace_id, kind, key) do update set tank_id = excluded.tank_id;
    end if;
  elsif e.key = 'costSettings' then
    if e.before is null then
      delete from public.cost_settings where workspace_id = e.workspace_id;
    else
      insert into public.cost_settings (workspace_id, data) values (e.workspace_id, e.before)
      on conflict (workspace_id) do update set data = excluded.data;
    end if;
  else
    if e.before is null then
      delete from public.documents where workspace_id = e.workspace_id and key = e.key;
    else
      insert into public.documents (workspace_id, key, space_id, data)
      values (e.workspace_id, e.key, case when e.key like 'reportSettings:%' then split_part(e.key, ':', 2) end, e.before)
      on conflict (workspace_id, key) do update set data = excluded.data;
    end if;
  end if;

  perform set_config('app.restoring', '', true);
end $$;
revoke all on function public.restore_change(bigint) from public, anon;
grant execute on function public.restore_change(bigint) to authenticated;

-- ------------------------------------------------------------------ live updates
-- Changes of these tables are sent to the open pages (each person only receives what the rules let them read;
-- for a deletion, only the identifiers).
alter publication supabase_realtime add table
  public.reports, public.photo_projects, public.documents, public.cost_settings, public.tank_links, public.spaces;

-- ------------------------------------------------------------------ self-test (undone before the end)
do $$
declare
  ws      uuid;
  admin   uuid;
  first   bigint;
  now_is  text;
  kept    text;
  refused boolean := false;
  result  text := 'FAIL';
begin
  select m.workspace_id, m.user_id into ws, admin from public.memberships m where m.role = 'admin' and m.active limit 1;
  begin
    insert into public.documents (workspace_id, key, data) values (ws, 'restore-self-test', '{"v":"A"}');
    perform set_config('request.jwt.claims', json_build_object('sub', admin)::text, true);
    update public.documents set data = '{"v":"B"}' where workspace_id = ws and key = 'restore-self-test';
    select id into first from public.audit_log where workspace_id = ws and key = 'restore-self-test';
    -- somebody who is not the administrator
    perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid())::text, true);
    begin
      perform public.restore_change(first);
    exception when insufficient_privilege then refused := true;
    end;
    perform set_config('request.jwt.claims', json_build_object('sub', admin)::text, true);
    perform public.restore_change(first);
    select data ->> 'v' into now_is from public.documents where workspace_id = ws and key = 'restore-self-test';
    select before ->> 'v' into kept from public.audit_log
     where workspace_id = ws and key = 'restore-self-test' and kind = 'restore';
    if refused and now_is = 'A' and kept = 'B' then result := 'OK';
    else result := format('FAIL (refused %s, restored %s, kept %s)', refused, now_is, kept);
    end if;
    raise exception using errcode = 'ZZ001';
  exception when sqlstate 'ZZ001' then null;
  end;
  perform set_config('app_test.restore', result, false);
end $$;

commit;

-- Check: one row: restore_test = OK, live_tables = 6, left_behind = 0.
select current_setting('app_test.restore') as restore_test,
       (select count(*) from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
          and tablename in ('reports', 'photo_projects', 'documents', 'cost_settings', 'tank_links', 'spaces')) as live_tables,
       (select count(*) from public.documents where key = 'restore-self-test') as left_behind;
