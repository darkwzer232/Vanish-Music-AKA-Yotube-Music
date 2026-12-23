-- Vanish Sound social: profiles, friends, chat, and "listen together" rooms.
-- Run once in the Supabase SQL Editor, after schema.sql. Safe to run again.
--
-- Everyone signs in with GitHub (the same sign-in as sync). A friend is added by their
-- 8-character friend code; chat is only between accepted friends. Listen-together rooms are
-- private Realtime broadcast channels named room:<10-character code>; any signed-in user
-- who knows the code can join, so the code is the invitation.

-- Profiles ---------------------------------------------------------------------------------

create table if not exists public.profiles (
  id          uuid        primary key default auth.uid() references auth.users (id) on delete cascade,
  name        text        not null default '' check (char_length(name) <= 40),
  friend_code text        not null unique default upper(substr(md5(gen_random_uuid()::text), 1, 8)),
  -- what the user is playing, shown to friends; null when nothing
  now_playing jsonb       check (now_playing is null or pg_column_size(now_playing) <= 4096),
  seen_at     timestamptz not null default now()
);

-- Friendships: one row per request; accepted once the addressee agrees ----------------------

create table if not exists public.friendships (
  requester  uuid        not null references auth.users (id) on delete cascade,
  addressee  uuid        not null references auth.users (id) on delete cascade,
  accepted   boolean     not null default false,
  created_at timestamptz not null default now(),
  primary key (requester, addressee),
  check (requester <> addressee)
);
create index if not exists friendships_addressee on public.friendships (addressee);

-- Realtime tells every subscriber the primary key of a deleted row, whatever the policies say:
-- make that key a random id instead of the two people.
alter table public.friendships add column if not exists id uuid not null default gen_random_uuid();
do $$
begin
  if exists (
    select 1 from information_schema.key_column_usage
    where table_schema = 'public' and constraint_name = 'friendships_pkey' and column_name = 'requester'
  ) then
    alter table public.friendships drop constraint friendships_pkey;
    alter table public.friendships add primary key (id);
  end if;
end;
$$;
create unique index if not exists friendships_pair on public.friendships (requester, addressee);

-- Blocked people cannot send a request, and are not told why ---------------------------------

create table if not exists public.blocks (
  blocker uuid not null references auth.users (id) on delete cascade,
  blocked uuid not null references auth.users (id) on delete cascade,
  primary key (blocker, blocked),
  check (blocker <> blocked)
);
alter table public.blocks enable row level security;
revoke all on public.blocks from anon, authenticated;

-- Messages between friends; a message can carry a track or a room invitation ----------------

create table if not exists public.messages (
  id         bigint      generated always as identity primary key,
  sender     uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  recipient  uuid        not null references auth.users (id) on delete cascade,
  body       text        not null default '' check (char_length(body) <= 2000),
  track      jsonb       check (track is null or pg_column_size(track) <= 4096),
  room       text        check (room is null or room ~ '^[0-9A-Z]{10}$'),
  created_at timestamptz not null default now()
);
create index if not exists messages_recipient on public.messages (recipient, created_at desc);
create index if not exists messages_sender on public.messages (sender, created_at desc);

-- Helpers ------------------------------------------------------------------------------------

-- Accepted friends. Answers only about the caller, so nobody can map who knows whom.
create or replace function public.social_friends(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.friendships f
    where f.accepted
      and (select auth.uid()) in (a, b)
      and ((f.requester = a and f.addressee = b) or (f.requester = b and f.addressee = a))
  );
$$;

-- The caller's profile, made on first use.
create or replace function public.social_me()
returns public.profiles
language plpgsql
security definer
set search_path = ''
as $$
declare
  me public.profiles;
begin
  if auth.uid() is null then
    raise exception 'sign in first';
  end if;
  insert into public.profiles (id) values (auth.uid()) on conflict (id) do nothing;
  select * into me from public.profiles where id = auth.uid();
  return me;
end;
$$;

-- Who the caller's open requests are from or to: a name and a code, never what they play or
-- when they were online. That is for accepted friends only.
create or replace function public.social_pending()
returns table (id uuid, name text, friend_code text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.name, p.friend_code
  from public.friendships f
  join public.profiles p on p.id = case when f.requester = auth.uid() then f.addressee else f.requester end
  where not f.accepted and auth.uid() in (f.requester, f.addressee);
$$;

-- Codes tried lately, so nobody can guess them by the thousand.
create table if not exists public.friend_attempts (
  who uuid        not null references auth.users (id) on delete cascade,
  at  timestamptz not null default now()
);
create index if not exists friend_attempts_who on public.friend_attempts (who, at);
alter table public.friend_attempts enable row level security;
revoke all on public.friend_attempts from anon, authenticated;

-- Send a friend request by code. If they already asked the caller, this accepts it instead.
-- Returns the friend's profile id, or null when nobody has this code (an exception would undo
-- the record of the attempt).
create or replace function public.social_add_friend(code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  me     uuid := auth.uid();
  target uuid;
begin
  if me is null then
    raise exception 'sign in first';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(me::text, 0));
  delete from public.friend_attempts where who = me and at < now() - interval '1 hour';
  if (select count(*) from public.friend_attempts where who = me) >= 20 then
    raise exception 'too many requests';
  end if;
  insert into public.friend_attempts (who) values (me);
  select id into target from public.profiles where friend_code = upper(trim(code));
  if target is not null then
    -- The same lock as in social_block, so a request cannot slip past a block made meanwhile.
    perform pg_advisory_xact_lock(hashtextextended(least(me, target)::text || greatest(me, target)::text, 0));
  end if;
  -- Asking someone you blocked lifts the block, also when they block you too.
  delete from public.blocks where blocker = me and blocked = target;
  if target is null or exists (select 1 from public.blocks b where b.blocker = target and b.blocked = me) then
    return null;
  end if;
  if target = me then
    raise exception 'this is your own code';
  end if;
  update public.friendships set accepted = true where requester = target and addressee = me;
  if not found then
    insert into public.friendships (requester, addressee) values (me, target) on conflict do nothing;
  end if;
  return target;
end;
$$;

-- Remove a friend or a request, and accept no more requests from them.
create or replace function public.social_block(other uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'sign in first';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(least(me, other)::text || greatest(me, other)::text, 0));
  insert into public.blocks (blocker, blocked) values (me, other) on conflict do nothing;
  delete from public.friendships
    where (requester = me and addressee = other) or (requester = other and addressee = me);
end;
$$;

revoke all on function public.social_block(uuid) from public, anon;
grant execute on function public.social_block(uuid) to authenticated;
revoke all on function public.social_pending() from public, anon;
revoke all on function public.social_friends(uuid, uuid) from public, anon;
revoke all on function public.social_me() from public, anon;
revoke all on function public.social_add_friend(text) from public, anon;
grant execute on function public.social_pending() to authenticated;
grant execute on function public.social_friends(uuid, uuid) to authenticated;
grant execute on function public.social_me() to authenticated;
grant execute on function public.social_add_friend(text) to authenticated;

-- Row level security ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.friendships enable row level security;
alter table public.messages enable row level security;

revoke all on public.profiles, public.friendships, public.messages from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (name, now_playing, seen_at) on public.profiles to authenticated;
grant select, delete on public.friendships to authenticated;
grant update (accepted) on public.friendships to authenticated;
grant select on public.messages to authenticated;
grant insert (recipient, body, track, room) on public.messages to authenticated;

drop policy if exists "profiles: self and linked" on public.profiles;
drop policy if exists "profiles: self and friends" on public.profiles;
create policy "profiles: self and friends" on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.social_friends((select auth.uid()), id));
drop function if exists public.social_linked(uuid, uuid);

drop policy if exists "profiles: update self" on public.profiles;
create policy "profiles: update self" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

drop policy if exists "friendships: own" on public.friendships;
create policy "friendships: own" on public.friendships for select to authenticated
  using (requester = (select auth.uid()) or addressee = (select auth.uid()));

drop policy if exists "friendships: accept" on public.friendships;
create policy "friendships: accept" on public.friendships for update to authenticated
  using (addressee = (select auth.uid())) with check (addressee = (select auth.uid()));

drop policy if exists "friendships: remove" on public.friendships;
create policy "friendships: remove" on public.friendships for delete to authenticated
  using (requester = (select auth.uid()) or addressee = (select auth.uid()));

drop policy if exists "messages: own" on public.messages;
create policy "messages: own" on public.messages for select to authenticated
  using (sender = (select auth.uid()) or recipient = (select auth.uid()));

drop policy if exists "messages: to friends" on public.messages;
create policy "messages: to friends" on public.messages for insert to authenticated
  with check (sender = (select auth.uid()) and public.social_friends((select auth.uid()), recipient));

-- At most 30 messages a minute from one person.
create or replace function public.social_message_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- One at a time per sender, or several sent at once would all pass the count.
  perform pg_advisory_xact_lock(hashtextextended(new.sender::text, 2));
  if (select count(*) from public.messages where sender = new.sender and created_at > now() - interval '1 minute') >= 30 then
    raise exception 'too many messages';
  end if;
  return new;
end;
$$;
revoke all on function public.social_message_limit() from public, anon, authenticated;
drop trigger if exists social_message_limit on public.messages;
create trigger social_message_limit before insert on public.messages
  for each row execute function public.social_message_limit();

-- Realtime ---------------------------------------------------------------------------------------

-- Row changes (new messages, friend requests, what friends play) reach the app through
-- Realtime, filtered by the policies above.
do $$
declare
  t text;
begin
  foreach t in array array['profiles', 'friendships', 'messages'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end;
$$;

-- Listen-together rooms: private broadcast and presence channels.
-- room:<code> carries what the host plays, and only the host may broadcast there.
-- roomreq:<code> carries the guests' questions (hello, ping).
create table if not exists public.rooms (
  code text primary key check (code ~ '^[0-9A-Z]{10}$'),
  host uuid not null references auth.users (id) on delete cascade,
  opened_at timestamptz not null default now()
);
-- From the first draft of this table: one room per host and no date.
alter table public.rooms add column if not exists opened_at timestamptz not null default now();
alter table public.rooms drop constraint if exists rooms_host_key;
create index if not exists rooms_host on public.rooms (host);
alter table public.rooms enable row level security;
revoke all on public.rooms from anon, authenticated;

-- Called by the host before it joins. The rows stay for good (a few bytes each): without its row
-- anyone with the code could lead whoever is still in the room or follows an old invitation.
create or replace function public.social_open_room(room_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'sign in first';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text, 1));
  if (select count(*) from public.rooms where host = auth.uid() and opened_at > now() - interval '1 hour') >= 60 then
    raise exception 'too many rooms';
  end if;
  insert into public.rooms (code, host) values (room_code, auth.uid());
end;
$$;

-- A room without a row was opened by a version before 2.0.16: there anyone may speak.
create or replace function public.social_may_lead(topic text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select not exists (
    select 1 from public.rooms r where 'room:' || r.code = topic and r.host is distinct from auth.uid()
  );
$$;

revoke all on function public.social_open_room(text) from public, anon;
revoke all on function public.social_may_lead(text) from public, anon;
grant execute on function public.social_open_room(text) to authenticated;
grant execute on function public.social_may_lead(text) to authenticated;

drop policy if exists "vanish rooms: read" on realtime.messages;
create policy "vanish rooms: read" on realtime.messages for select to authenticated
  using ((select realtime.topic()) ~ '^(room|roomreq):[0-9A-Z]{10}$' and extension in ('broadcast', 'presence'));

drop policy if exists "vanish rooms: write" on realtime.messages;
create policy "vanish rooms: write" on realtime.messages for insert to authenticated
  with check (
    ((select realtime.topic()) ~ '^room:[0-9A-Z]{10}$'
      and (extension = 'presence' or (extension = 'broadcast' and public.social_may_lead((select realtime.topic())))))
    or ((select realtime.topic()) ~ '^roomreq:[0-9A-Z]{10}$' and extension = 'broadcast')
  );
