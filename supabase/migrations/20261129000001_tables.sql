-- Controle Production: migration 1, tables only.
-- Run once, on the empty project, in Supabase: SQL Editor > New query > paste > Run.
-- All or nothing: if one statement fails, nothing is created. Nothing is dropped or deleted.
-- After this script the tables are locked: no visitor and no signed-in user can read or write them
-- (the rules per role come in migration 2). Only the dashboard and the server-side secret key can.

begin;

-- The company. Every row of data belongs to one workspace, so that more can be added later.
create table public.workspaces (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (btrim(name) <> ''),
  created_at  timestamptz not null default now()
);

-- One row per user, linked to Supabase Auth (which holds the e-mail and the password).
create table public.profiles (
  id                 uuid primary key references auth.users (id) on delete cascade,
  full_name          text not null default '',
  username           text,
  legacy_account_id  text unique,                       -- account id in the local database
  created_at         timestamptz not null default now()
);

-- Data spaces of the application (KHALID, NAJIB...), with their equipment lists in "data".
create table public.spaces (
  workspace_id  uuid not null references public.workspaces (id),
  id            text not null check (btrim(id) <> '' and position(':' in id) = 0),
  name          text not null,
  data          jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  primary key (workspace_id, id)
);

-- Who may do what. space_id empty = every space.
create table public.memberships (
  workspace_id  uuid not null references public.workspaces (id),
  user_id       uuid not null references public.profiles (id) on delete cascade,
  role          text not null check (role in ('admin', 'editor', 'viewer')),
  space_id      text,
  sees_costs    boolean not null default false,
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  primary key (workspace_id, user_id),
  foreign key (workspace_id, space_id) references public.spaces (workspace_id, id),
  check (role <> 'admin' or space_id is null)
);
create index memberships_user on public.memberships (user_id);

-- Daily reports: one per space and date. "data" is the report exactly as the application stores it.
create table public.reports (
  workspace_id  uuid not null,
  id            text not null,                          -- "<space>:<yyyy-mm-dd>"
  space_id      text not null,
  report_date   date not null,
  data          jsonb not null,
  version       bigint not null default 1,              -- detects two people saving the same report
  updated_at    timestamptz not null default now(),
  updated_by    uuid references public.profiles (id) on delete set null,
  primary key (workspace_id, id),
  unique (workspace_id, space_id, report_date),
  foreign key (workspace_id, space_id) references public.spaces (workspace_id, id),
  check (split_part(id, ':', 1) = space_id)
);

-- Photo annotation projects.
create table public.photo_projects (
  workspace_id  uuid not null,
  id            text not null,
  space_id      text not null,
  data          jsonb not null,
  version       bigint not null default 1,
  updated_at    timestamptz not null default now(),
  updated_by    uuid references public.profiles (id) on delete set null,
  primary key (workspace_id, id),
  foreign key (workspace_id, space_id) references public.spaces (workspace_id, id)
);
create index photo_projects_space on public.photo_projects (workspace_id, space_id);

-- Other shared documents: weekly follow-up files, parts lists, planning, report settings, task list...
-- space_id empty = shared by every space.
create table public.documents (
  workspace_id  uuid not null references public.workspaces (id),
  key           text not null check (key <> 'costSettings'),   -- costs have their own table
  space_id      text,
  data          jsonb not null,
  version       bigint not null default 1,
  updated_at    timestamptz not null default now(),
  updated_by    uuid references public.profiles (id) on delete set null,
  primary key (workspace_id, key),
  foreign key (workspace_id, space_id) references public.spaces (workspace_id, id)
);

-- Hourly rates and money budgets, apart so that they can be restricted.
create table public.cost_settings (
  workspace_id  uuid primary key references public.workspaces (id),
  data          jsonb not null,
  version       bigint not null default 1,
  updated_at    timestamptz not null default now(),
  updated_by    uuid references public.profiles (id) on delete set null
);

-- Personal settings, private to each user.
create table public.user_settings (
  workspace_id  uuid not null references public.workspaces (id),
  user_id       uuid not null references public.profiles (id) on delete cascade,
  key           text not null,
  value         jsonb not null,
  updated_at    timestamptz not null default now(),
  primary key (workspace_id, user_id, key)
);

-- Index of the images. The files themselves go to Supabase Storage.
create table public.files (
  workspace_id  uuid not null references public.workspaces (id),
  key           text not null,                          -- same key as today, e.g. "rp:<id>:o"
  space_id      text,
  storage_path  text not null,
  sha256        text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size          bigint not null check (size >= 0),
  mime          text not null,
  created_at    timestamptz not null default now(),
  created_by    uuid references public.profiles (id) on delete set null,
  primary key (workspace_id, key),
  foreign key (workspace_id, space_id) references public.spaces (workspace_id, id)
);
create index files_content on public.files (workspace_id, sha256);

-- Tank links chosen by hand. tank_id empty = "belongs to no tank".
create table public.tank_links (
  workspace_id  uuid not null references public.workspaces (id),
  kind          text not null check (kind in ('line', 'excel')),
  key           text not null,
  tank_id       text,
  updated_at    timestamptz not null default now(),
  updated_by    uuid references public.profiles (id) on delete set null,
  primary key (workspace_id, kind, key)
);

-- Previous versions of the parts lists and follow-up files.
create table public.document_history (
  id            bigint generated by default as identity primary key,
  workspace_id  uuid not null references public.workspaces (id),
  key           text not null,
  data          jsonb not null,
  replaced_at   timestamptz not null default now(),
  replaced_by   uuid references public.profiles (id) on delete set null
);
create index document_history_key on public.document_history (workspace_id, key, replaced_at);

-- Who changed what and when, with the value before the change.
create table public.audit_log (
  id                 bigint generated by default as identity primary key,
  workspace_id       uuid not null references public.workspaces (id),
  at                 timestamptz not null default now(),
  last_at            timestamptz not null default now(),
  user_id            uuid references public.profiles (id) on delete set null,
  user_name          text,
  legacy_account_id  text,
  kind               text not null check (kind in ('kv', 'project', 'link', 'restore')),
  key                text not null,
  action             text not null check (action in ('create', 'update', 'delete', 'restore')),
  before             jsonb,
  summary            text,
  saves              integer not null default 1
);
create index audit_log_key on public.audit_log (workspace_id, key, at);
create index audit_log_at on public.audit_log (workspace_id, at);

-- Security: Row Level Security on, and no access at all for the two public roles until migration 2.
alter table public.workspaces        enable row level security;
alter table public.profiles          enable row level security;
alter table public.spaces            enable row level security;
alter table public.memberships       enable row level security;
alter table public.reports           enable row level security;
alter table public.photo_projects    enable row level security;
alter table public.documents         enable row level security;
alter table public.cost_settings     enable row level security;
alter table public.user_settings     enable row level security;
alter table public.files             enable row level security;
alter table public.tank_links        enable row level security;
alter table public.document_history  enable row level security;
alter table public.audit_log         enable row level security;

revoke all on table
  public.workspaces, public.profiles, public.spaces, public.memberships, public.reports,
  public.photo_projects, public.documents, public.cost_settings, public.user_settings, public.files,
  public.tank_links, public.document_history, public.audit_log
from anon, authenticated;

-- The server-side secret key (used later by the import script, never by the browser).
grant select, insert, update, delete on table
  public.workspaces, public.profiles, public.spaces, public.memberships, public.reports,
  public.photo_projects, public.documents, public.cost_settings, public.user_settings, public.files,
  public.tank_links, public.document_history, public.audit_log
to service_role;
grant usage, select on sequence public.document_history_id_seq, public.audit_log_id_seq to service_role;

commit;

-- Check: 13 rows, each with rowsecurity = true.
select tablename, rowsecurity from pg_tables where schemaname = 'public' order by tablename;
