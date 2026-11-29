-- Controle Production: test of the access rules (admin, editor, viewer, outsider, visitor).
-- SQL Editor > New query > paste > Run. It can be run again at any time.
--
-- NOTHING IS KEPT: test users, a test workspace and test data are created inside a block that is always
-- undone before the results are shown. Each test is also undone on its own. Your real data is not touched.
-- Expected: every line "OK", failed = 0, left_behind = 0.
--
-- got: a number = rows read or changed; "refused" = the database rejected the request.

do $do$
declare
  ws      uuid := gen_random_uuid();
  ids     jsonb := '{}';
  actor   text;
  results jsonb := '[]';
  t       record;
  stmt    text;
  n       bigint;
  got     text;
  num     int := 0;
begin
  begin  -- everything below is undone at the end
    foreach actor in array array['admin', 'editor_khalid', 'viewer_costs', 'viewer_najib', 'inactive', 'outsider'] loop
      ids := ids || jsonb_build_object(actor, gen_random_uuid());
      insert into auth.users (id, email) values ((ids ->> actor)::uuid, actor || '-' || ws || '@role-test.invalid');
    end loop;

    insert into public.workspaces (id, name) values (ws, 'ROLE TEST');
    insert into public.spaces (workspace_id, id, name) values (ws, 'khalid', 'KHALID'), (ws, 'najib', 'NAJIB');
    insert into public.memberships (workspace_id, user_id, role, space_id, sees_costs, active) values
      (ws, (ids ->> 'admin')::uuid,         'admin',  null,     true,  true),
      (ws, (ids ->> 'editor_khalid')::uuid, 'editor', 'khalid', false, true),
      (ws, (ids ->> 'viewer_costs')::uuid,  'viewer', null,     true,  true),
      (ws, (ids ->> 'viewer_najib')::uuid,  'viewer', 'najib',  false, true),
      (ws, (ids ->> 'inactive')::uuid,      'editor', null,     true,  false);
    insert into public.reports (workspace_id, id, space_id, report_date, data) values
      (ws, 'khalid:2000-01-01', 'khalid', '2000-01-01', '{}'), (ws, 'najib:2000-01-01', 'najib', '2000-01-01', '{}');
    insert into public.documents (workspace_id, key, space_id, data) values
      (ws, 'planning', null, '{}'), (ws, 'reportSettings:najib', 'najib', '{}');
    insert into public.cost_settings (workspace_id, data) values (ws, '{}');
    insert into public.user_settings (workspace_id, user_id, key, value) values (ws, (ids ->> 'admin')::uuid, 'private', '1');
    insert into public.files (workspace_id, key, space_id, storage_path, sha256, size, mime) values
      (ws, 'k', 'khalid', 'k', repeat('a', 64), 1, 'image/jpeg'),
      (ws, 'n', 'najib',  'n', repeat('b', 64), 1, 'image/jpeg'),
      (ws, 's', null,     's', repeat('c', 64), 1, 'image/jpeg');
    insert into public.audit_log (workspace_id, kind, key, action) values (ws, 'kv', 'costSettings', 'update');
    insert into storage.objects (bucket_id, name) values
      ('photos', ws || '/khalid/a.jpg'), ('photos', ws || '/najib/b.jpg'), ('photos', ws || '/shared/c.jpg');

    for t in select * from (values
      -- visitor (not signed in)
      ('visitor', 'read reports',                 $q$select count(*) from public.reports$q$, 'refused'),
      ('visitor', 'add a report',                 $q$insert into public.reports (workspace_id,id,space_id,report_date,data) values ('{ws}','khalid:2000-01-02','khalid','2000-01-02','{}')$q$, 'refused'),
      ('visitor', 'see photos',                   $q$select count(*) from storage.objects where bucket_id='photos'$q$, '0'),
      -- administrator
      ('admin', 'reads both spaces',              $q$select count(*) from public.reports$q$, '2'),
      ('admin', 'reads costs',                    $q$select count(*) from public.cost_settings$q$, '1'),
      ('admin', 'sees all members',               $q$select count(*) from public.memberships$q$, '5'),
      ('admin', 'changes a member',               $q$update public.memberships set sees_costs=true where user_id='{editor_khalid}'$q$, '1'),
      ('admin', 'adds a tank link',               $q$insert into public.tank_links (workspace_id,kind,key) values ('{ws}','line','x')$q$, '1'),
      ('admin', 'cannot remove the last admin',   $q$update public.memberships set role='viewer' where user_id='{admin}'$q$, 'refused'),
      ('admin', 'cannot file costs as document',  $q$insert into public.documents (workspace_id,key,data) values ('{ws}','costSettings','{}')$q$, 'refused'),
      -- editor limited to KHALID
      ('editor_khalid', 'sees only its workspace',        $q$select count(*) from public.workspaces$q$, '1'),
      ('editor_khalid', 'sees only its space',            $q$select count(*) from public.spaces$q$, '1'),
      ('editor_khalid', 'reads only its reports',         $q$select count(*) from public.reports$q$, '1'),
      ('editor_khalid', 'adds a report in its space',     $q$insert into public.reports (workspace_id,id,space_id,report_date,data) values ('{ws}','khalid:2000-01-02','khalid','2000-01-02','{}')$q$, '1'),
      ('editor_khalid', 'changes its report',             $q$update public.reports set version=2 where space_id='khalid'$q$, '1'),
      ('editor_khalid', 'deletes its report',             $q$delete from public.reports where space_id='khalid'$q$, '1'),
      ('editor_khalid', 'cannot add in NAJIB',            $q$insert into public.reports (workspace_id,id,space_id,report_date,data) values ('{ws}','najib:2000-01-02','najib','2000-01-02','{}')$q$, 'refused'),
      ('editor_khalid', 'cannot change NAJIB',            $q$update public.reports set version=2 where space_id='najib'$q$, '0'),
      ('editor_khalid', 'cannot move a report to NAJIB',  $q$update public.reports set id='najib:2000-01-03', space_id='najib', report_date='2000-01-03' where space_id='khalid'$q$, 'refused'),
      ('editor_khalid', 'reads shared documents only',    $q$select count(*) from public.documents$q$, '1'),
      ('editor_khalid', 'changes a shared document',      $q$update public.documents set version=2 where key='planning'$q$, '1'),
      ('editor_khalid', 'cannot change NAJIB settings',   $q$update public.documents set version=2 where key='reportSettings:najib'$q$, '0'),
      ('editor_khalid', 'cannot read costs',              $q$select count(*) from public.cost_settings$q$, '0'),
      ('editor_khalid', 'cannot change costs',            $q$update public.cost_settings set version=2$q$, '0'),
      ('editor_khalid', 'cannot read the history',        $q$select count(*) from public.audit_log$q$, '0'),
      ('editor_khalid', 'cannot write the history',       $q$insert into public.audit_log (workspace_id,kind,key,action) values ('{ws}','kv','x','update')$q$, 'refused'),
      ('editor_khalid', 'sees only its membership',       $q$select count(*) from public.memberships$q$, '1'),
      ('editor_khalid', 'cannot promote itself',          $q$update public.memberships set role='admin', space_id=null where user_id='{editor_khalid}'$q$, '0'),
      ('editor_khalid', 'cannot rename a space',          $q$update public.spaces set name='X'$q$, '0'),
      ('editor_khalid', 'cannot add a tank link',         $q$insert into public.tank_links (workspace_id,kind,key) values ('{ws}','line','x')$q$, 'refused'),
      ('editor_khalid', 'saves a personal setting',       $q$insert into public.user_settings (workspace_id,user_id,key,value) values ('{ws}','{editor_khalid}','mine','1')$q$, '1'),
      ('editor_khalid', 'cannot read others settings',    $q$select count(*) from public.user_settings$q$, '0'),
      ('editor_khalid', 'lists own and shared files',     $q$select count(*) from public.files$q$, '2'),
      ('editor_khalid', 'cannot add a shared file',       $q$insert into public.files (workspace_id,key,storage_path,sha256,size,mime) values ('{ws}','z','z',repeat('d',64),1,'image/jpeg')$q$, 'refused'),
      ('editor_khalid', 'sees own and shared photos',     $q$select count(*) from storage.objects where bucket_id='photos'$q$, '2'),
      ('editor_khalid', 'uploads in its space',           $q$insert into storage.objects (bucket_id,name) values ('photos','{ws}/khalid/new.jpg')$q$, '1'),
      ('editor_khalid', 'cannot upload in NAJIB',         $q$insert into storage.objects (bucket_id,name) values ('photos','{ws}/najib/new.jpg')$q$, 'refused'),
      ('editor_khalid', 'cannot upload as shared',        $q$insert into storage.objects (bucket_id,name) values ('photos','{ws}/shared/new.jpg')$q$, 'refused'),
      -- viewer of every space, with cost access (the manager)
      ('viewer_costs', 'reads both spaces',         $q$select count(*) from public.reports$q$, '2'),
      ('viewer_costs', 'reads costs',               $q$select count(*) from public.cost_settings$q$, '1'),
      ('viewer_costs', 'reads the history',         $q$select count(*) from public.audit_log$q$, '1'),
      ('viewer_costs', 'cannot add a report',       $q$insert into public.reports (workspace_id,id,space_id,report_date,data) values ('{ws}','khalid:2000-01-02','khalid','2000-01-02','{}')$q$, 'refused'),
      ('viewer_costs', 'cannot change a report',    $q$update public.reports set version=2$q$, '0'),
      ('viewer_costs', 'cannot delete a report',    $q$delete from public.reports$q$, '0'),
      ('viewer_costs', 'cannot change costs',       $q$update public.cost_settings set version=2$q$, '0'),
      ('viewer_costs', 'cannot change documents',   $q$update public.documents set version=2$q$, '0'),
      ('viewer_costs', 'cannot upload a photo',     $q$insert into storage.objects (bucket_id,name) values ('photos','{ws}/khalid/new.jpg')$q$, 'refused'),
      ('viewer_costs', 'saves a personal setting',  $q$insert into public.user_settings (workspace_id,user_id,key,value) values ('{ws}','{viewer_costs}','mine','1')$q$, '1'),
      -- viewer limited to NAJIB
      ('viewer_najib', 'reads only its reports',    $q$select count(*) from public.reports$q$, '1'),
      ('viewer_najib', 'cannot read costs',         $q$select count(*) from public.cost_settings$q$, '0'),
      ('viewer_najib', 'sees own and shared photos',$q$select count(*) from storage.objects where bucket_id='photos'$q$, '2'),
      -- disabled member, and a signed-in user who is member of nothing
      ('inactive', 'reads nothing',                 $q$select count(*) from public.reports$q$, '0'),
      ('inactive', 'sees no photo',                 $q$select count(*) from storage.objects where bucket_id='photos'$q$, '0'),
      ('outsider', 'sees no workspace',             $q$select count(*) from public.workspaces$q$, '0'),
      ('outsider', 'reads nothing',                 $q$select count(*) from public.reports$q$, '0'),
      ('outsider', 'cannot add a report',           $q$insert into public.reports (workspace_id,id,space_id,report_date,data) values ('{ws}','khalid:2000-01-02','khalid','2000-01-02','{}')$q$, 'refused'),
      ('outsider', 'cannot join the workspace',     $q$insert into public.memberships (workspace_id,user_id,role) values ('{ws}','{outsider}','admin')$q$, 'refused')
    ) as c(who, label, sql, expected)
    loop
      num := num + 1;
      stmt := replace(t.sql, '{ws}', ws::text);
      foreach actor in array array['admin', 'editor_khalid', 'viewer_costs', 'viewer_najib', 'inactive', 'outsider'] loop
        stmt := replace(stmt, '{' || actor || '}', ids ->> actor);
      end loop;
      begin  -- one test, undone on its own
        if t.who = 'visitor' then
          perform set_config('request.jwt.claims', '{"role":"anon"}', true);
          perform set_config('role', 'anon', true);
        else
          perform set_config('request.jwt.claims', json_build_object('sub', ids ->> t.who, 'role', 'authenticated')::text, true);
          perform set_config('role', 'authenticated', true);
        end if;
        if stmt like 'select%' then
          execute stmt into n;
        else
          execute stmt;
          get diagnostics n = row_count;
        end if;
        got := n::text;
        raise exception using errcode = 'ZZ001';
      exception
        when sqlstate 'ZZ001' then null;
        when insufficient_privilege or check_violation or raise_exception then got := 'refused';
        when others then got := 'error: ' || sqlerrm;
      end;
      results := results || jsonb_build_object('n', num, 'who', t.who, 'test', t.label, 'expected', t.expected, 'got', got);
    end loop;

    raise exception using errcode = 'ZZ002';  -- undo the test users and data
  exception
    when sqlstate 'ZZ002' then null;
    when others then
      results := results || jsonb_build_object('n', 0, 'who', 'setup', 'test', 'the test could not run', 'expected', '-', 'got', 'error: ' || sqlerrm);
  end;
  perform set_config('role_test.results', results::text, false);
end $do$;

select case when r.got = r.expected then 'OK' else 'FAIL' end as result,
       r.who, r.test, r.expected, r.got,
       count(*) filter (where r.got is distinct from r.expected) over () as failed,
       count(*) over () as tests,
       (select count(*) from auth.users where email like '%@role-test.invalid')
         + (select count(*) from public.workspaces where name = 'ROLE TEST') as left_behind
from jsonb_to_recordset(current_setting('role_test.results')::jsonb) as r(n int, who text, test text, expected text, got text)
order by (r.got = r.expected), r.n;
