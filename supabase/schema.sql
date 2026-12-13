-- Vanish Sound sync: one row per user and document (library, settings, session).
-- Run once in the Supabase SQL Editor of your project. Safe to run again.
--
-- The app merges changes itself; the server only stores the latest merged document and a
-- version number. A write names the version it was based on (PATCH ...&version=eq.N), so a
-- device that missed another device's write gets 0 rows back, pulls, merges and retries.

create table if not exists public.sync_documents (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text        not null check (kind in ('library', 'settings', 'session')),
  data       jsonb       not null,
  device     text        not null default '' check (char_length(device) <= 100),
  version    bigint      not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind),
  -- a library of a few thousand tracks is well under 1 MB; this stops runaway writes
  constraint sync_documents_size check (pg_column_size(data) <= 5 * 1024 * 1024)
);

-- The server owns version and time: clients cannot rewind them or move a row to another user.
create or replace function public.sync_documents_bump()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.user_id    := old.user_id;
  new.kind       := old.kind;
  new.version    := old.version + 1;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists sync_documents_bump on public.sync_documents;
create trigger sync_documents_bump
  before update on public.sync_documents
  for each row execute function public.sync_documents_bump();

create or replace function public.sync_documents_insert()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.version    := 1;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists sync_documents_insert on public.sync_documents;
create trigger sync_documents_insert
  before insert on public.sync_documents
  for each row execute function public.sync_documents_insert();

-- Trigger functions are not API endpoints.
revoke execute on function public.sync_documents_bump() from public, anon, authenticated;
revoke execute on function public.sync_documents_insert() from public, anon, authenticated;

alter table public.sync_documents enable row level security;

-- Each signed-in user sees and changes only their own rows.
drop policy if exists "own rows: select" on public.sync_documents;
create policy "own rows: select" on public.sync_documents
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "own rows: insert" on public.sync_documents;
create policy "own rows: insert" on public.sync_documents
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "own rows: update" on public.sync_documents;
create policy "own rows: update" on public.sync_documents
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "own rows: delete" on public.sync_documents;
create policy "own rows: delete" on public.sync_documents
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Data API access: signed-in users only, never anonymous visitors.
revoke all on public.sync_documents from anon;
grant select, insert, update, delete on public.sync_documents to authenticated;
