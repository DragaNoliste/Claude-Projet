-- Controle Production: migration 2, who may read and write (Row Level Security).
-- Run once, after migration 1: SQL Editor > New query > paste > Run.
-- All or nothing. Nothing is dropped or deleted.
--
-- admin   : everything in the workspace, manages members and tank links.
-- editor  : reads and writes. With a space on the membership: only that space (plus shared documents).
-- viewer  : reads only. With a space: only that space (plus shared documents).
-- sees_costs (admin always): hourly rates and budgets, change history.
-- Visitors who are not signed in get nothing.

begin;

do $$
begin
  if (select count(*) from pg_tables where schemaname = 'public' and tablename in (
        'workspaces','profiles','spaces','memberships','reports','photo_projects','documents',
        'cost_settings','user_settings','files','tank_links','document_history','audit_log')) <> 13 then
    raise exception 'Run migration 1 first: the 13 tables are not all there.';
  end if;
end $$;

-- ------------------------------------------------------------------ helper functions
-- In a private schema (not reachable from the browser). "security definer" lets them read memberships
-- without the rules calling themselves in a loop; each one only answers about the signed-in user.
create schema app;

create function app.is_member(ws uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
    where m.workspace_id = ws and m.user_id = (select auth.uid()) and m.active)
$$;

create function app.is_admin(ws uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
    where m.workspace_id = ws and m.user_id = (select auth.uid()) and m.active and m.role = 'admin')
$$;

-- space = null: information shared by every space
create function app.can_read(ws uuid, space text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
    where m.workspace_id = ws and m.user_id = (select auth.uid()) and m.active
      and (m.space_id is null or space is null or m.space_id = space))
$$;

create function app.can_write(ws uuid, space text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
    where m.workspace_id = ws and m.user_id = (select auth.uid()) and m.active
      and m.role in ('admin', 'editor')
      and (m.space_id is null or space is null or m.space_id = space))
$$;

-- may write and is not limited to one space
create function app.can_write_all(ws uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
    where m.workspace_id = ws and m.user_id = (select auth.uid()) and m.active
      and m.role in ('admin', 'editor') and m.space_id is null)
$$;

create function app.sees_costs(ws uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
    where m.workspace_id = ws and m.user_id = (select auth.uid()) and m.active
      and (m.role = 'admin' or m.sees_costs))
$$;

create function app.shares_workspace(other uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships me
    join public.memberships them on them.workspace_id = me.workspace_id
    where me.user_id = (select auth.uid()) and me.active and them.user_id = other)
$$;

revoke all on schema app from public;
revoke all on all functions in schema app from public;
grant usage on schema app to authenticated, service_role;
grant execute on all functions in schema app to authenticated, service_role;

-- ------------------------------------------------------------------ safeguards
-- A profile for every new user (and for those who already exist).
create function app.new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do nothing;
  return new;
end $$;
revoke all on function app.new_user() from public;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function app.new_user();
insert into public.profiles (id) select id from auth.users on conflict (id) do nothing;

-- A workspace always keeps at least one active administrator.
create function app.keep_one_admin() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role = 'admin' and old.active
     and (tg_op = 'DELETE' or new.role <> 'admin' or not new.active or new.workspace_id <> old.workspace_id
          or new.user_id <> old.user_id)
     and not exists (select 1 from public.memberships m
        where m.workspace_id = old.workspace_id and m.user_id <> old.user_id and m.role = 'admin' and m.active)
  then
    raise exception 'The workspace must keep at least one active administrator.';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke all on function app.keep_one_admin() from public;
create trigger keep_one_admin before update or delete on public.memberships
  for each row execute function app.keep_one_admin();

-- Report settings belong to the space named in their key: nobody can file them as "shared".
alter table public.documents add constraint documents_space_matches_key
  check (key not like 'reportSettings:%' or (space_id is not null and space_id = split_part(key, ':', 2)));

-- ------------------------------------------------------------------ what signed-in users may attempt
grant usage on schema public to authenticated;
grant select, update (name) on public.workspaces to authenticated;
grant select, update (full_name) on public.profiles to authenticated;
grant select, insert, update, delete on
  public.spaces, public.memberships, public.reports, public.photo_projects, public.documents,
  public.cost_settings, public.user_settings, public.files, public.tank_links
to authenticated;
grant select on public.document_history, public.audit_log to authenticated;   -- written by the database later

-- ------------------------------------------------------------------ rules, row by row
create policy read   on public.workspaces for select to authenticated using (app.is_member(id));
create policy change on public.workspaces for update to authenticated using (app.is_admin(id)) with check (app.is_admin(id));

create policy read   on public.profiles for select to authenticated using (id = (select auth.uid()) or app.shares_workspace(id));
create policy change on public.profiles for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy read   on public.spaces for select to authenticated using (app.can_read(workspace_id, id));
create policy add    on public.spaces for insert to authenticated with check (app.can_write_all(workspace_id));
create policy change on public.spaces for update to authenticated using (app.can_write_all(workspace_id)) with check (app.can_write_all(workspace_id));
create policy remove on public.spaces for delete to authenticated using (app.is_admin(workspace_id));

create policy read   on public.memberships for select to authenticated using (user_id = (select auth.uid()) or app.is_admin(workspace_id));
create policy add    on public.memberships for insert to authenticated with check (app.is_admin(workspace_id));
create policy change on public.memberships for update to authenticated using (app.is_admin(workspace_id)) with check (app.is_admin(workspace_id));
create policy remove on public.memberships for delete to authenticated using (app.is_admin(workspace_id));

create policy read   on public.reports for select to authenticated using (app.can_read(workspace_id, space_id));
create policy add    on public.reports for insert to authenticated with check (app.can_write(workspace_id, space_id));
create policy change on public.reports for update to authenticated using (app.can_write(workspace_id, space_id)) with check (app.can_write(workspace_id, space_id));
create policy remove on public.reports for delete to authenticated using (app.can_write(workspace_id, space_id));

create policy read   on public.photo_projects for select to authenticated using (app.can_read(workspace_id, space_id));
create policy add    on public.photo_projects for insert to authenticated with check (app.can_write(workspace_id, space_id));
create policy change on public.photo_projects for update to authenticated using (app.can_write(workspace_id, space_id)) with check (app.can_write(workspace_id, space_id));
create policy remove on public.photo_projects for delete to authenticated using (app.can_write(workspace_id, space_id));

create policy read   on public.documents for select to authenticated using (app.can_read(workspace_id, space_id));
create policy add    on public.documents for insert to authenticated with check (app.can_write(workspace_id, space_id));
create policy change on public.documents for update to authenticated using (app.can_write(workspace_id, space_id)) with check (app.can_write(workspace_id, space_id));
create policy remove on public.documents for delete to authenticated using (app.can_write(workspace_id, space_id));

create policy read   on public.cost_settings for select to authenticated using (app.sees_costs(workspace_id));
create policy add    on public.cost_settings for insert to authenticated with check (app.sees_costs(workspace_id) and app.can_write(workspace_id, null));
create policy change on public.cost_settings for update to authenticated
  using (app.sees_costs(workspace_id) and app.can_write(workspace_id, null))
  with check (app.sees_costs(workspace_id) and app.can_write(workspace_id, null));
create policy remove on public.cost_settings for delete to authenticated using (app.sees_costs(workspace_id) and app.can_write(workspace_id, null));

create policy own on public.user_settings for all to authenticated
  using (user_id = (select auth.uid()) and app.is_member(workspace_id))
  with check (user_id = (select auth.uid()) and app.is_member(workspace_id));

-- an image without a space is shared: only someone not limited to a space may create or change it
create policy read   on public.files for select to authenticated using (app.can_read(workspace_id, space_id));
create policy add    on public.files for insert to authenticated
  with check (app.can_write(workspace_id, space_id) and (space_id is not null or app.can_write_all(workspace_id)));
create policy change on public.files for update to authenticated
  using (app.can_write(workspace_id, space_id) and (space_id is not null or app.can_write_all(workspace_id)))
  with check (app.can_write(workspace_id, space_id) and (space_id is not null or app.can_write_all(workspace_id)));
create policy remove on public.files for delete to authenticated
  using (app.can_write(workspace_id, space_id) and (space_id is not null or app.can_write_all(workspace_id)));

create policy read   on public.tank_links for select to authenticated using (app.is_member(workspace_id));
create policy add    on public.tank_links for insert to authenticated with check (app.is_admin(workspace_id));
create policy change on public.tank_links for update to authenticated using (app.is_admin(workspace_id)) with check (app.is_admin(workspace_id));
create policy remove on public.tank_links for delete to authenticated using (app.is_admin(workspace_id));

create policy read on public.document_history for select to authenticated using (app.sees_costs(workspace_id));
create policy read on public.audit_log        for select to authenticated using (app.sees_costs(workspace_id));

commit;

-- Check: one row, "policies" = 39.
select count(*) as policies from pg_policies where schemaname = 'public';
