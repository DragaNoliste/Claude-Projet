-- Controle Production: migration 4, the company workspace, its two spaces and the first administrator.
-- Run once, after creating YOUR user in Authentication > Users (it must be the only user at this moment).
-- All or nothing. Nothing is dropped or deleted. No e-mail address or password is written here.
-- The equipment lists of the spaces are filled later by the data import.

begin;

do $$
declare
  admin_id uuid;
  ws       uuid;
begin
  if exists (select 1 from public.workspaces) then
    raise exception 'A workspace already exists: this script has already been run.';
  end if;
  if (select count(*) from auth.users) <> 1 then
    raise exception 'Expected exactly one user in Authentication, found %.', (select count(*) from auth.users);
  end if;
  select id into admin_id from auth.users;

  insert into public.profiles (id) values (admin_id) on conflict (id) do nothing;
  insert into public.workspaces (name) values ('Controle Production') returning id into ws;
  insert into public.spaces (workspace_id, id, name) values (ws, 'khalid', 'KHALID'), (ws, 'najib', 'NAJIB');
  insert into public.memberships (workspace_id, user_id, role, sees_costs) values (ws, admin_id, 'admin', true);
end $$;

commit;

-- Check: one row: role = admin, spaces = 2.
select w.name as workspace, m.role, m.active,
       (select count(*) from public.spaces s where s.workspace_id = w.id) as spaces
from public.workspaces w
join public.memberships m on m.workspace_id = w.id;
