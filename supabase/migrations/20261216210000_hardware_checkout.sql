-- Hardware checkout: Arduino Uno Q boards (one per person) and sensor kits (one
-- per team), lent at a desk by scanning the hacker's own check-in code.
--
-- 1. Teams. An accepted hacker lists teammates on the portal by the email they
--    applied with (add_teammate). A person is on at most one team, a team is at
--    most 4 people, and a solo hacker is a team of one (made for them the first
--    time they add someone or sign for a sensor kit). Anyone on a team can
--    remove anyone on it, themselves included. Nobody is asked before being
--    added; they can take themselves off.
--      public.hardware_teams         one row per team at an event
--      public.hardware_team_members  attendee -> team (primary key attendee_id: one team each)
--    Teams hang off the check-in roster (public.attendees), so walk-ins count.
--
-- 2. Loans.
--      public.hardware_loans  one row per item handed out: kind ('uno_q' |
--                             'sensor_kit'), the number written on it, who signed
--                             for it, the team (sensor kits), who lent it and
--                             when, and when it came back.
--      public.hardware_stock  how many of each kind the event has, for the
--                             "N of M out" counters (125 boards, 50 kits unless
--                             a row says otherwise).
--    Rules, kept by unique indexes as well as the functions:
--      - an item number is out to one person at a time;
--      - a person has at most one Uno Q out;
--      - a team has at most one sensor kit out. Whoever signed for it can't be
--        taken off the team, and the last person can't leave, until it's back.
--
-- Nothing here is readable or writable through the API directly: every table has
-- RLS on with no policies and no grants. Hackers go through my_team /
-- add_teammate / remove_teammate (their own sign-in only, not an OAuth client's
-- token, as in is_event_staff); the desk goes through hardware_person /
-- hardware_check_out / hardware_return / hardware_overview (organizers of the
-- event). Safe to re-run.

create table if not exists public.hardware_teams (
  id         uuid primary key default gen_random_uuid(),
  event_id   uuid not null references public.events(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists hardware_teams_event_idx on public.hardware_teams (event_id);

create table if not exists public.hardware_team_members (
  attendee_id uuid primary key references public.attendees(id) on delete cascade,
  team_id     uuid not null references public.hardware_teams(id) on delete cascade,
  event_id    uuid not null references public.events(id) on delete cascade,
  added_at    timestamptz not null default now()
);
create index if not exists hardware_team_members_team_idx on public.hardware_team_members (team_id);

-- Guesses at "is this email an accepted hacker": add_teammate allows 30 an hour per person.
create table if not exists public.team_add_attempts (
  user_id uuid not null,
  at      timestamptz not null default now()
);
create index if not exists team_add_attempts_user_idx on public.team_add_attempts (user_id, at);

create table if not exists public.hardware_stock (
  event_id uuid not null references public.events(id) on delete cascade,
  kind     text not null,
  total    integer not null,
  primary key (event_id, kind),
  constraint hardware_stock_kind_check check (kind in ('uno_q', 'sensor_kit')),
  constraint hardware_stock_total_check check (total between 0 and 100000)
);

create table if not exists public.hardware_loans (
  id             uuid primary key default gen_random_uuid(),
  event_id       uuid not null references public.events(id) on delete cascade,
  kind           text not null,
  item_number    text not null,
  attendee_id    uuid not null references public.attendees(id) on delete cascade,
  team_id        uuid references public.hardware_teams(id) on delete set null,
  checked_out_at timestamptz not null default now(),
  checked_out_by uuid,
  returned_at    timestamptz,
  returned_by    uuid,
  constraint hardware_loans_kind_check check (kind in ('uno_q', 'sensor_kit')),
  constraint hardware_loans_item_check check (char_length(item_number) between 1 and 40 and item_number !~ '[\x01-\x1f\x7f]'),
  constraint hardware_loans_return_check check (returned_at is null or returned_at >= checked_out_at)
);
create index if not exists hardware_loans_event_idx on public.hardware_loans (event_id, checked_out_at);
create unique index if not exists hardware_loans_item_out_key
  on public.hardware_loans (event_id, kind, item_number) where returned_at is null;
create unique index if not exists hardware_loans_one_board_key
  on public.hardware_loans (attendee_id) where kind = 'uno_q' and returned_at is null;
create unique index if not exists hardware_loans_one_kit_key
  on public.hardware_loans (team_id) where kind = 'sensor_kit' and returned_at is null;

alter table public.hardware_teams enable row level security;
alter table public.hardware_team_members enable row level security;
alter table public.team_add_attempts enable row level security;
alter table public.hardware_stock enable row level security;
alter table public.hardware_loans enable row level security;
revoke all on table public.hardware_teams, public.hardware_team_members, public.team_add_attempts, public.hardware_stock, public.hardware_loans
  from public, anon, authenticated;

comment on table public.hardware_teams is 'Hacker teams at an event, formed on the portal (add_teammate) or at the hardware desk.';
comment on table public.hardware_team_members is 'Who is on which team: one team per roster row.';
comment on table public.hardware_loans is 'Uno Q boards and sensor kits lent at the hardware desk. Written through hardware_check_out / hardware_return.';
comment on table public.hardware_stock is 'How many boards and sensor kits the event has, for the desk counters.';

-- The signed-in hacker's own roster row at the event (null if they have none).
create or replace function public.my_hacker_attendee(p_event_id uuid)
  returns public.attendees
  language sql stable security definer
  set search_path to 'public'
as $$
  select a.* from public.attendees a
   where a.event_id = p_event_id and a.user_id = auth.uid() and 'hacker' = any(a.roles)
   order by a.created_at limit 1
$$;
revoke all on function public.my_hacker_attendee(uuid) from public, anon, authenticated;

-- A team as the portal and the desk show it. Names only: no emails.
create or replace function public.team_json(p_team_id uuid, p_me uuid default null)
  returns jsonb
  language sql stable security definer
  set search_path to 'public'
as $$
  select jsonb_build_object(
    'team_id', p_team_id,
    'members', coalesce((
      select jsonb_agg(jsonb_build_object('attendee_id', a.id, 'name', a.name, 'me', a.id = p_me) order by m.added_at, a.name)
        from public.hardware_team_members m join public.attendees a on a.id = m.attendee_id
       where m.team_id = p_team_id), '[]'::jsonb),
    'sensor_kit', (
      select jsonb_build_object('loan_id', l.id, 'item_number', l.item_number, 'holder_id', l.attendee_id, 'holder', h.name, 'checked_out_at', l.checked_out_at)
        from public.hardware_loans l join public.attendees h on h.id = l.attendee_id
       where l.team_id = p_team_id and l.kind = 'sensor_kit' and l.returned_at is null)
  )
$$;
revoke all on function public.team_json(uuid, uuid) from public, anon, authenticated;

-- The portal's Team page.
create or replace function public.my_team(p_event_id uuid)
  returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
declare
  me     public.attendees;
  v_team uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if (auth.jwt() ->> 'client_id') is not null then raise exception 'Manage your team on the DataHacks portal.'; end if;
  me := public.my_hacker_attendee(p_event_id);
  if me.id is null then return jsonb_build_object('on_roster', false); end if;
  select team_id into v_team from public.hardware_team_members where attendee_id = me.id;
  if v_team is null then
    return jsonb_build_object('on_roster', true, 'team_id', null, 'sensor_kit', null,
      'members', jsonb_build_array(jsonb_build_object('attendee_id', me.id, 'name', me.name, 'me', true)));
  end if;
  return jsonb_build_object('on_roster', true) || public.team_json(v_team, me.id);
end $$;

-- Puts a roster row on a team of its own if it has none; returns the team.
create or replace function public.ensure_team(p_attendee public.attendees)
  returns uuid
  language plpgsql security definer
  set search_path to 'public'
as $$
declare v_team uuid;
begin
  select team_id into v_team from public.hardware_team_members where attendee_id = p_attendee.id;
  if v_team is null then
    insert into public.hardware_teams (event_id) values (p_attendee.event_id) returning id into v_team;
    insert into public.hardware_team_members (attendee_id, team_id, event_id) values (p_attendee.id, v_team, p_attendee.event_id);
  end if;
  return v_team;
end $$;
revoke all on function public.ensure_team(public.attendees) from public, anon, authenticated;

create or replace function public.add_teammate(p_event_id uuid, p_email text)
  returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  me       public.attendees;
  them     public.attendees;
  v_email  text := lower(btrim(coalesce(p_email, '')));
  v_team   uuid;
  v_theirs uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if (auth.jwt() ->> 'client_id') is not null then raise exception 'Manage your team on the DataHacks portal.'; end if;
  me := public.my_hacker_attendee(p_event_id);
  if me.id is null then raise exception 'Only accepted hackers can form a team.'; end if;
  if v_email = '' or char_length(v_email) > 254 then
    raise exception 'Enter your teammate''s email.' using errcode = 'invalid_parameter_value';
  end if;

  if (select count(*) from public.team_add_attempts where user_id = auth.uid() and at > now() - interval '1 hour') >= 30 then
    raise exception 'Too many tries. Wait a while and try again.';
  end if;
  insert into public.team_add_attempts (user_id) values (auth.uid());

  -- One at a time per event, so two people adding each other can't both win.
  perform pg_advisory_xact_lock(hashtext('team:' || p_event_id::text));

  select * into them from public.attendees
   where event_id = p_event_id and lower(email) = v_email and 'hacker' = any(roles)
   order by created_at limit 1;
  if not found then
    raise exception 'No accepted hacker has that email. Ask them for the email they applied with.';
  end if;
  if them.id = me.id then raise exception 'That''s you. You''re already on your team.'; end if;

  v_team := public.ensure_team(me);
  select team_id into v_theirs from public.hardware_team_members where attendee_id = them.id;
  if v_theirs = v_team then return public.my_team(p_event_id); end if;
  if v_theirs is not null then
    if (select count(*) from public.hardware_team_members where team_id = v_theirs) > 1
       or exists (select 1 from public.hardware_loans where team_id = v_theirs and kind = 'sensor_kit' and returned_at is null) then
      raise exception '% is already on another team. They can leave it on their portal first.', them.name;
    end if;
    delete from public.hardware_teams where id = v_theirs;
  end if;
  if (select count(*) from public.hardware_team_members where team_id = v_team) >= 4 then
    raise exception 'A team is at most 4 people.';
  end if;
  insert into public.hardware_team_members (attendee_id, team_id, event_id) values (them.id, v_team, p_event_id);
  return public.my_team(p_event_id);
end $$;

-- Takes someone off the caller's team (themselves included).
create or replace function public.remove_teammate(p_event_id uuid, p_attendee_id uuid)
  returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  me     public.attendees;
  v_team uuid;
  v_kit  public.hardware_loans;
begin
  if auth.uid() is null then raise exception 'Sign in first.'; end if;
  if (auth.jwt() ->> 'client_id') is not null then raise exception 'Manage your team on the DataHacks portal.'; end if;
  me := public.my_hacker_attendee(p_event_id);
  if me.id is null then raise exception 'Only accepted hackers can form a team.'; end if;
  perform pg_advisory_xact_lock(hashtext('team:' || p_event_id::text));

  select team_id into v_team from public.hardware_team_members where attendee_id = me.id;
  if v_team is null or not exists (select 1 from public.hardware_team_members where team_id = v_team and attendee_id = p_attendee_id) then
    raise exception 'They aren''t on your team.';
  end if;
  select * into v_kit from public.hardware_loans where team_id = v_team and kind = 'sensor_kit' and returned_at is null;
  if found and v_kit.attendee_id = p_attendee_id then
    raise exception '% signed for the team''s sensor kit (%). Return it at the hardware desk first.',
      case when p_attendee_id = me.id then 'You' else 'They' end, v_kit.item_number;
  end if;
  delete from public.hardware_team_members where attendee_id = p_attendee_id;
  if not exists (select 1 from public.hardware_team_members where team_id = v_team) then
    delete from public.hardware_teams where id = v_team;
  end if;
  return public.my_team(p_event_id);
end $$;

-- How many of each kind the event has and how many are out.
create or replace function public.hardware_counts(p_event_id uuid)
  returns jsonb
  language sql stable security definer
  set search_path to 'public'
as $$
  select jsonb_object_agg(k.kind, jsonb_build_object(
    'total', coalesce((select s.total from public.hardware_stock s where s.event_id = p_event_id and s.kind = k.kind), k.fallback),
    'out', (select count(*) from public.hardware_loans l where l.event_id = p_event_id and l.kind = k.kind and l.returned_at is null)))
  from (values ('uno_q', 125), ('sensor_kit', 50)) as k(kind, fallback)
$$;
revoke all on function public.hardware_counts(uuid) from public, anon, authenticated;

-- The desk, after a scan: who this is, what they and their team hold.
create or replace function public.hardware_person(p_event_id uuid, p_code text)
  returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  r      public.attendees;
  v_team uuid;
begin
  if not public.is_event_staff(p_event_id) then raise exception 'Not authorized'; end if;
  select * into r from public.attendees where event_id = p_event_id and code = v_code;
  if not found then
    return jsonb_build_object('status', 'not_on_roster', 'code', v_code, 'counts', public.hardware_counts(p_event_id));
  end if;
  select team_id into v_team from public.hardware_team_members where attendee_id = r.id;
  return jsonb_build_object(
    'status', 'ok',
    'attendee', jsonb_build_object('id', r.id, 'code', r.code, 'name', r.name, 'email', r.email, 'roles', r.roles, 'checked_in', r.checked_in_at is not null),
    'uno_q', (select jsonb_build_object('loan_id', l.id, 'item_number', l.item_number, 'checked_out_at', l.checked_out_at)
                from public.hardware_loans l where l.attendee_id = r.id and l.kind = 'uno_q' and l.returned_at is null),
    'team', case when v_team is null
      then jsonb_build_object('team_id', null, 'sensor_kit', null, 'members', jsonb_build_array(jsonb_build_object('attendee_id', r.id, 'name', r.name, 'me', true)))
      else public.team_json(v_team, r.id) end,
    'counts', public.hardware_counts(p_event_id));
end $$;

create or replace function public.hardware_check_out(p_event_id uuid, p_code text, p_kind text, p_item_number text)
  returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_item text := upper(regexp_replace(btrim(coalesce(p_item_number, '')), '\s+', ' ', 'g'));
  r      public.attendees;
  v_team uuid;
  held   public.hardware_loans;
  v_who  text;
begin
  if not public.is_event_staff(p_event_id) then raise exception 'Not authorized'; end if;
  if p_kind is null or p_kind not in ('uno_q', 'sensor_kit') then
    raise exception 'Pick a board or a sensor kit.' using errcode = 'invalid_parameter_value';
  end if;
  if v_item = '' or char_length(v_item) > 40 or v_item ~ '[\x01-\x1f\x7f]' then
    raise exception 'Enter the number on the item.' using errcode = 'invalid_parameter_value';
  end if;
  select * into r from public.attendees where event_id = p_event_id and code = v_code;
  if not found then
    return jsonb_build_object('status', 'not_on_roster', 'code', v_code);
  end if;
  perform pg_advisory_xact_lock(hashtext('team:' || p_event_id::text));

  select * into held from public.hardware_loans
   where event_id = p_event_id and kind = p_kind and item_number = v_item and returned_at is null;
  if found then
    select name into v_who from public.attendees where id = held.attendee_id;
    return public.hardware_person(p_event_id, v_code) || jsonb_build_object('status', 'item_out', 'item_number', v_item, 'holder', v_who);
  end if;

  if p_kind = 'uno_q' then
    if exists (select 1 from public.hardware_loans where attendee_id = r.id and kind = 'uno_q' and returned_at is null) then
      return public.hardware_person(p_event_id, v_code) || jsonb_build_object('status', 'already_has');
    end if;
    insert into public.hardware_loans (event_id, kind, item_number, attendee_id, checked_out_by)
    values (p_event_id, 'uno_q', v_item, r.id, auth.uid());
  else
    v_team := public.ensure_team(r);
    if exists (select 1 from public.hardware_loans where team_id = v_team and kind = 'sensor_kit' and returned_at is null) then
      return public.hardware_person(p_event_id, v_code) || jsonb_build_object('status', 'team_has');
    end if;
    insert into public.hardware_loans (event_id, kind, item_number, attendee_id, team_id, checked_out_by)
    values (p_event_id, 'sensor_kit', v_item, r.id, v_team, auth.uid());
  end if;
  return public.hardware_person(p_event_id, v_code) || jsonb_build_object('status', 'checked_out', 'kind', p_kind, 'item_number', v_item);
end $$;

create or replace function public.hardware_return(p_event_id uuid, p_loan_id uuid)
  returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare l public.hardware_loans;
begin
  if not public.is_event_staff(p_event_id) then raise exception 'Not authorized'; end if;
  update public.hardware_loans set returned_at = now(), returned_by = auth.uid()
   where id = p_loan_id and event_id = p_event_id and returned_at is null
  returning * into l;
  if not found then
    select * into l from public.hardware_loans where id = p_loan_id and event_id = p_event_id;
    if not found then raise exception 'That loan isn''t at this event.'; end if;
  end if;
  return jsonb_build_object('status', 'returned', 'loan_id', l.id, 'kind', l.kind, 'item_number', l.item_number, 'returned_at', l.returned_at);
end $$;

-- The console's Hardware list: every loan, with who to chase.
create or replace function public.hardware_overview(p_event_id uuid)
  returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
begin
  if not public.is_event_staff(p_event_id) then raise exception 'Not authorized'; end if;
  return jsonb_build_object(
    'counts', public.hardware_counts(p_event_id),
    'loans', coalesce((
      select jsonb_agg(jsonb_build_object(
        'loan_id', l.id, 'kind', l.kind, 'item_number', l.item_number,
        'code', a.code, 'name', a.name, 'email', a.email,
        'phone', (select ap.phone from public.applications ap where ap.id = a.application_id),
        'team', case when l.team_id is null then null else (
          select jsonb_agg(ta.name order by m.added_at, ta.name)
            from public.hardware_team_members m join public.attendees ta on ta.id = m.attendee_id where m.team_id = l.team_id) end,
        'checked_out_at', l.checked_out_at, 'returned_at', l.returned_at) order by l.checked_out_at desc)
      from public.hardware_loans l join public.attendees a on a.id = l.attendee_id
      where l.event_id = p_event_id), '[]'::jsonb));
end $$;

revoke all on function public.my_team(uuid) from public, anon;
revoke all on function public.add_teammate(uuid, text) from public, anon;
revoke all on function public.remove_teammate(uuid, uuid) from public, anon;
revoke all on function public.hardware_person(uuid, text) from public, anon;
revoke all on function public.hardware_check_out(uuid, text, text, text) from public, anon;
revoke all on function public.hardware_return(uuid, uuid) from public, anon;
revoke all on function public.hardware_overview(uuid) from public, anon;
grant execute on function public.my_team(uuid) to authenticated, service_role;
grant execute on function public.add_teammate(uuid, text) to authenticated, service_role;
grant execute on function public.remove_teammate(uuid, uuid) to authenticated, service_role;
grant execute on function public.hardware_person(uuid, text) to authenticated, service_role;
grant execute on function public.hardware_check_out(uuid, text, text, text) to authenticated, service_role;
grant execute on function public.hardware_return(uuid, uuid) to authenticated, service_role;
grant execute on function public.hardware_overview(uuid) to authenticated, service_role;
