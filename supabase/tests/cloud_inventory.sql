-- Controle Production: what is in the cloud right now. READ ONLY: this query changes nothing.
-- SQL Editor > New query > paste > Run. Used before the data import, to review the test items.

select '1 report' as kind, r.id as item,
       coalesce(json_array_length(r.data -> 'activities'), 0) || ' activity(ies), ' ||
       coalesce(json_array_length(r.data -> 'photos'), 0) || ' photo(s), saved ' || to_char(r.updated_at, 'DD/MM HH24:MI') as detail
  from public.reports r
union all
select '2 photo project', p.id,
       p.space_id || ' | "' || coalesce(p.data ->> 'name', '') || '" | ' || coalesce(json_array_length(p.data -> 'photos'), 0) || ' photo(s)'
  from public.photo_projects p
union all
select '3 document', d.key, coalesce(d.space_id, 'shared') || ', ' || length(d.data::text) || ' characters'
  from public.documents d
union all
select '4 space', s.id, s.name || ' | equipment list: ' || case when s.data::text = '{}' then 'empty' else
       coalesce(json_array_length(s.data -> 'equipment'), 0) || ' group(s)' end
  from public.spaces s
union all
select '5 costs', 'cost settings', count(*) || ' row(s)' from public.cost_settings
union all
select '6 tank links', 'links', count(*) || ' row(s)' from public.tank_links
union all
select '7 images', 'files index', count(*) || ' key(s), ' || count(distinct storage_path) || ' file(s)' from public.files
union all
select '8 storage', 'bucket photos', count(*) || ' object(s), ' || coalesce(round(sum((o.metadata ->> 'size')::bigint) / 1e6, 2), 0) || ' MB'
  from storage.objects o where o.bucket_id = 'photos'
union all
select '9 accounts', 'users', (select count(*) from auth.users) || ' user(s), ' || (select count(*) from public.memberships) || ' member(s)'
order by 1, 2;
