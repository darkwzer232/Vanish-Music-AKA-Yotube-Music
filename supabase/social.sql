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

-- Any friendship row between a and b, accepted or not (so a request shows who sent it).
create or replace function public.social_linked(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.friendships f
    where (f.requester = a and f.addressee = b) or (f.requester = b and f.addressee = a)
  );
$$;

create or replace function public.social_friends(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.friendships f
    where f.accepted and ((f.requester = a and f.addressee = b) or (f.requester = b and f.addressee = a))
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

-- Send a friend request by code. If they already asked the caller, this accepts it instead.
-- Returns the friend's profile id.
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
  select id into target from public.profiles where friend_code = upper(trim(code));
  if target is null then
    raise exception 'no user with this code';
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

revoke all on function public.social_linked(uuid, uuid) from public, anon;
revoke all on function public.social_friends(uuid, uuid) from public, anon;
revoke all on function public.social_me() from public, anon;
revoke all on function public.social_add_friend(text) from public, anon;
grant execute on function public.social_linked(uuid, uuid) to authenticated;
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
create policy "profiles: self and linked" on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.social_linked((select auth.uid()), id));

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

-- Listen-together rooms: private broadcast and presence channels named room:<code>.
drop policy if exists "vanish rooms: read" on realtime.messages;
create policy "vanish rooms: read" on realtime.messages for select to authenticated
  using ((select realtime.topic()) ~ '^room:[0-9A-Z]{10}$' and extension in ('broadcast', 'presence'));

drop policy if exists "vanish rooms: write" on realtime.messages;
create policy "vanish rooms: write" on realtime.messages for insert to authenticated
  with check ((select realtime.topic()) ~ '^room:[0-9A-Z]{10}$' and extension in ('broadcast', 'presence'));
