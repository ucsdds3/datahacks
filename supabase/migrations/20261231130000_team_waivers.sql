-- The DataHacks team signs the liability waiver too (Mohak, 2026-12-31).
--
-- Organizers and volunteers have no application, so nothing could record a
-- waiver for them. They sign the same PowerForm as hackers, mentors and judges:
--
-- * Organizers (event_roles 'organizer': the console, all applications) sign
--   from a banner across the console. Their waiver goes in public.waivers like
--   an applicant's.
-- * Volunteers are a list of emails an organizer keeps in the console
--   (public.event_volunteers). Being on it opens nothing: no console, no
--   applications, no check-in. An organizer sends each volunteer their own
--   signing link from the console. It is its own table,
--   not an event_roles role, because several checks treat any event_roles row
--   as belonging to the event (mentor_roster, the glasses check-in, the apply
--   reminders). Like a walk-in's, a volunteer's waiver is kept on their own row,
--   so it needs no portal account.
--
-- Functions:
-- 1. record_waiver_from_inbox (DocuSign's completion email): as in
--    20261215010000_walk_in_link, plus the event's organizers (by login email)
--    among the accounts; with no account, a volunteer's row, then a walk-in's.
-- 2. add_volunteer / remove_volunteer: organizers keep the volunteer list.
-- 3. team_waivers(event): organizers, open organizer invites and volunteers,
--    each with their waiver, for the console.
-- 4. mark_team_waiver_seen(event, email, note): an organizer marks a teammate
--    signed after seeing their DocuSign completion email. Never themselves.
--
-- An organizer reads their own waiver through the existing "waivers self read"
-- policy. Nobody signed in can read or write event_volunteers directly.
--
-- Additive: one table, one function replaced with the same signature and
-- results, five new functions (one a private helper). Safe to re-run.

create table if not exists public.event_volunteers (
  event_id           uuid not null references public.events(id) on delete cascade,
  email              text not null,
  name               text,
  added_by           uuid references public.profiles(id) on delete set null,
  added_at           timestamptz not null default now(),
  waiver_signed_at   timestamptz,
  waiver_source      text,
  waiver_recorded_by uuid references public.profiles(id) on delete set null,
  waiver_note        text,
  primary key (event_id, email),
  constraint event_volunteers_email_check
    check (email = lower(btrim(email)) and char_length(email) <= 320 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint event_volunteers_name_check check (name is null or char_length(name) <= 200),
  constraint event_volunteers_source_check check (waiver_source is null or waiver_source in ('docusign_inbox', 'manual')),
  constraint event_volunteers_note_check check (waiver_note is null or char_length(waiver_note) <= 500)
);
comment on table public.event_volunteers is
  'DataHacks volunteers per event (no console access), with their liability waiver. Read and written only through add_volunteer, remove_volunteer, team_waivers, mark_team_waiver_seen and the inbox listener.';

alter table public.event_volunteers enable row level security;
revoke all on table public.event_volunteers from public, anon, authenticated;
grant all on table public.event_volunteers to service_role;


-- The signed-in account's email, lowercased (null when signed out).
create or replace function public.my_login_email() returns text
  language sql stable security definer
  set search_path to 'public'
as $$
  select lower(u.email) from auth.users u where u.id = auth.uid();
$$;
revoke all on function public.my_login_email() from public, anon, authenticated;
grant execute on function public.my_login_email() to service_role;


-- 1. Completion emails ------------------------------------------------------------
-- As in 20261215010000_walk_in_link.sql, plus organizers and volunteers.

create or replace function public.record_waiver_from_inbox(
  p_token text, p_event_code text, p_email text, p_signed_at timestamptz default null, p_note text default null
) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_event  uuid;
  v_email  text := lower(btrim(coalesce(p_email, '')));
  v_signed timestamptz := least(coalesce(p_signed_at, now()), now());
  v_note   text := nullif(left(btrim(coalesce(p_note, '')), 500), '');
  v_users  uuid[];
  v_rows   int;
  v_walk   uuid;
begin
  if p_token is null or char_length(p_token) < 32 or not exists (
    select 1 from public.waiver_inbox_keys
     where token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
  ) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select id into v_event from public.events where upper(code) = upper(btrim(coalesce(p_event_code, '')));
  if v_event is null then
    return jsonb_build_object('status', 'no_event');
  end if;
  if v_email = '' or char_length(v_email) > 320 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    return jsonb_build_object('status', 'bad_email');
  end if;

  -- Accounts: everyone accepted at this event who uses this email (application or
  -- login email), and every organizer of the event who signs in with it. One
  -- account in both lists counts once.
  select array_agg(distinct m.user_id) into v_users from (
    select a.user_id
      from public.applications a
      left join public.profiles p on p.id = a.user_id
     where a.event_id = v_event
       and a.status = 'accepted'
       and a.user_id is not null
       and (lower(a.email) = v_email or lower(p.email) = v_email)
    union
    select er.user_id
      from public.event_roles er
      join auth.users u on u.id = er.user_id
      left join public.profiles p on p.id = er.user_id
     where er.event_id = v_event
       and er.role = 'organizer'
       and (lower(u.email) = v_email or lower(p.email) = v_email)
  ) m;

  if v_users is null then
    -- No account: a volunteer (their own row), else a walk-in (one per event and email).
    if exists (select 1 from public.event_volunteers v where v.event_id = v_event and v.email = v_email) then
      update public.event_volunteers
         set waiver_signed_at = v_signed, waiver_source = 'docusign_inbox', waiver_recorded_by = null, waiver_note = v_note
       where event_id = v_event and email = v_email and waiver_signed_at is null;
      get diagnostics v_rows = row_count;
      return jsonb_build_object('status', case when v_rows > 0 then 'recorded' else 'already_on_file' end);
    end if;
    select w.id into v_walk from public.walk_ins w where w.event_id = v_event and w.email = v_email;
    if v_walk is null then
      return jsonb_build_object('status', 'no_match');
    end if;
    return jsonb_build_object('status',
      case when public.set_walk_in_waiver(v_walk, v_signed, 'docusign_inbox', null, v_note) then 'recorded' else 'already_on_file' end);
  end if;
  if array_length(v_users, 1) > 1 then
    return jsonb_build_object('status', 'ambiguous');
  end if;

  insert into public.waivers (event_id, user_id, signed_at, envelope_id, source, recorded_by, note)
  values (v_event, v_users[1], v_signed, null, 'docusign_inbox', null, v_note)
  on conflict (event_id, user_id) do nothing;
  get diagnostics v_rows = row_count;
  return jsonb_build_object('status', case when v_rows > 0 then 'recorded' else 'already_on_file' end);
end $$;

revoke all on function public.record_waiver_from_inbox(text, text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.record_waiver_from_inbox(text, text, text, timestamptz, text) to anon, authenticated, service_role;


-- 2. The volunteer list -----------------------------------------------------------

create or replace function public.add_volunteer(p_event_id uuid, p_email text, p_name text default null) returns text
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_name  text := nullif(left(btrim(coalesce(p_name, '')), 200), '');
  v_new   boolean;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if char_length(v_email) > 320 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception 'That isn''t an email address.' using errcode = '22023';
  end if;
  -- An organizer already signs from the console.
  if exists (
    select 1 from public.event_roles er join auth.users u on u.id = er.user_id
     where er.event_id = p_event_id and er.role = 'organizer' and lower(u.email) = v_email
  ) or exists (select 1 from public.organizer_invites i where i.event_id = p_event_id and i.email = v_email) then
    return 'organizer';
  end if;

  insert into public.event_volunteers (event_id, email, name, added_by)
  values (p_event_id, v_email, v_name, auth.uid())
  on conflict (event_id, email) do update set name = coalesce(excluded.name, public.event_volunteers.name)
  returning (xmax = 0) into v_new;
  return case when v_new then 'added' else 'updated' end;
end $$;

revoke all on function public.add_volunteer(uuid, text, text) from public, anon, authenticated;
grant execute on function public.add_volunteer(uuid, text, text) to authenticated, service_role;

create or replace function public.remove_volunteer(p_event_id uuid, p_email text) returns text
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_rows int;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  delete from public.event_volunteers where event_id = p_event_id and email = lower(btrim(coalesce(p_email, '')));
  get diagnostics v_rows = row_count;
  return case when v_rows > 0 then 'removed' else 'not_found' end;
end $$;

revoke all on function public.remove_volunteer(uuid, text) from public, anon, authenticated;
grant execute on function public.remove_volunteer(uuid, text) to authenticated, service_role;


-- 3. The team and their waivers ---------------------------------------------------

create or replace function public.team_waivers(p_event_id uuid)
  returns table(email text, name text, role text, status text, signed_at timestamptz, source text)
  language plpgsql stable security definer
  set search_path to 'public'
as $$
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  return query
  select lower(u.email)::text, null::text, 'organizer'::text, 'active'::text, w.signed_at, w.source
    from public.event_roles er
    join auth.users u on u.id = er.user_id
    left join public.waivers w on w.event_id = er.event_id and w.user_id = er.user_id
   where er.event_id = p_event_id and er.role = 'organizer'
  union all
  select i.email, null::text, 'organizer'::text, 'invited'::text, null::timestamptz, null::text
    from public.organizer_invites i
   where i.event_id = p_event_id
     and not exists (
       select 1 from public.event_roles er join auth.users u on u.id = er.user_id
        where er.event_id = p_event_id and er.role = 'organizer' and lower(u.email) = i.email
     )
  union all
  -- A volunteer who is also an accepted applicant may have signed as one.
  select v.email, v.name, 'volunteer'::text, 'active'::text,
         coalesce(v.waiver_signed_at, acct.signed_at), coalesce(v.waiver_source, acct.source)
    from public.event_volunteers v
    left join lateral (
      select w.signed_at, w.source
        from public.waivers w join public.profiles p on p.id = w.user_id
       where w.event_id = v.event_id and lower(p.email) = v.email
       order by w.signed_at limit 1
    ) acct on true
   where v.event_id = p_event_id
  order by 3, 1;
end $$;

revoke all on function public.team_waivers(uuid) from public, anon, authenticated;
grant execute on function public.team_waivers(uuid) to authenticated, service_role;


-- 4. One organizer marks a teammate signed ----------------------------------------

create or replace function public.mark_team_waiver_seen(p_event_id uuid, p_email text, p_note text default null) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_note  text := nullif(left(btrim(coalesce(p_note, '')), 500), '');
  v_user  uuid;
  v_rows  int;
  w       public.waivers%rowtype;
  vol     public.event_volunteers%rowtype;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if v_email = public.my_login_email() then
    return jsonb_build_object('status', 'self');
  end if;

  select er.user_id into v_user
    from public.event_roles er
    join auth.users u on u.id = er.user_id
   where er.event_id = p_event_id and er.role = 'organizer' and lower(u.email) = v_email
   limit 1;

  if v_user is not null then
    insert into public.waivers (event_id, user_id, signed_at, envelope_id, source, recorded_by, note)
    values (p_event_id, v_user, now(), null, 'manual', auth.uid(), v_note)
    on conflict (event_id, user_id) do nothing;
    get diagnostics v_rows = row_count;
    select * into w from public.waivers where event_id = p_event_id and user_id = v_user;
    return jsonb_build_object('status', case when v_rows > 0 then 'marked' else 'already_on_file' end,
      'signed_at', w.signed_at, 'source', w.source);
  end if;

  select * into vol from public.event_volunteers where event_id = p_event_id and email = v_email;
  if found then
    if vol.waiver_signed_at is not null then
      return jsonb_build_object('status', 'already_on_file', 'signed_at', vol.waiver_signed_at, 'source', vol.waiver_source);
    end if;
    update public.event_volunteers
       set waiver_signed_at = now(), waiver_source = 'manual', waiver_recorded_by = auth.uid(), waiver_note = v_note
     where event_id = p_event_id and email = v_email
     returning * into vol;
    return jsonb_build_object('status', 'marked', 'signed_at', vol.waiver_signed_at, 'source', vol.waiver_source);
  end if;

  -- Added as an organizer, but hasn't signed in yet: no account to attach a waiver to.
  if exists (select 1 from public.organizer_invites i where i.event_id = p_event_id and i.email = v_email) then
    return jsonb_build_object('status', 'invited');
  end if;
  return jsonb_build_object('status', 'not_on_team');
end $$;

revoke all on function public.mark_team_waiver_seen(uuid, text, text) from public, anon, authenticated;
grant execute on function public.mark_team_waiver_seen(uuid, text, text) to authenticated, service_role;

