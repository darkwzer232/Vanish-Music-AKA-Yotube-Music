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
-- Supabase grants everything on new tables, and row rules do not cover TRUNCATE.
revoke all on public.sync_documents from anon, authenticated;
grant select, insert, update, delete on public.sync_documents to authenticated;

-- ───────────── sign-in handoff (computer → phone) ─────────────
-- Google refuses sign-in inside apps on phones, so the signed-in computer hands its YouTube
-- Music session over (src-tauri/src/handoff.rs). A row holds only ciphertext, encrypted with
-- a key derived from a one-time code shown on the computer; the row id is a hash of the
-- code. Rows live 10 minutes and are deleted when claimed.

create table if not exists public.login_handoff (
  id text primary key check (id ~ '^[0-9a-f]{64}$'),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  payload text not null check (length(payload) < 65536),
  expires_at timestamptz not null default now() + interval '10 minutes'
);

alter table public.login_handoff enable row level security;

drop policy if exists "own rows: insert" on public.login_handoff;
create policy "own rows: insert" on public.login_handoff
  for insert to authenticated
  with check ((select auth.uid()) = user_id and expires_at <= now() + interval '10 minutes');

drop policy if exists "own rows: delete" on public.login_handoff;
create policy "own rows: delete" on public.login_handoff
  for delete to authenticated
  using ((select auth.uid()) = user_id);

revoke all on public.login_handoff from anon, authenticated;
grant insert, delete on public.login_handoff to authenticated;

-- One code per person: a new one cancels the old one, and expired rows go. Definer, because the
-- delete also covers other people's expired rows.
create or replace function public.login_handoff_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- One at a time per person, or two codes made at once would both stay valid.
  perform pg_advisory_xact_lock(hashtextextended('handoff:' || new.user_id::text, 0));
  delete from public.login_handoff where expires_at < now() or user_id = new.user_id;
  new.expires_at := now() + interval '10 minutes';
  return new;
end;
$$;
revoke all on function public.login_handoff_insert() from public, anon, authenticated;
drop trigger if exists login_handoff_insert on public.login_handoff;
create trigger login_handoff_insert before insert on public.login_handoff
  for each row execute function public.login_handoff_insert();

-- The phone is not signed in: it claims a row by its exact id only (no listing), and the row
-- is gone afterwards. Security definer, so it is a fixed, narrow entry point.
create or replace function public.claim_login_handoff(handoff_id text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  p text;
begin
  delete from public.login_handoff where expires_at < now();
  delete from public.login_handoff
    where id = handoff_id and expires_at >= now()
    returning payload into p;
  return p;
end;
$$;

revoke execute on function public.claim_login_handoff(text) from public;
grant execute on function public.claim_login_handoff(text) to anon, authenticated;
