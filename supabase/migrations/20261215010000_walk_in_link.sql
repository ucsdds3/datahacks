-- Walk-in link (Mohak, 2026-12-14).
--
-- On the day, someone who never applied turns up. Until now an organizer had to get them to apply on
-- the website, open Applications, review and accept them. This adds a separate, short path: the
-- organizer switches on a secret link (Day of -> Walk-ins), the walk-in opens it on their phone,
-- answers a handful of questions, and is on the check-in roster with a code right away.
--
-- How a walk-in exists without an account
--   A walk-in is NOT an application and has no login. applications is built around a signed-in
--   applicant (row-level security by user_id, decisions, emails, stats, MLH export, waitlist), and
--   public.waivers is keyed by a profile. So a walk-in is:
--     public.walk_ins      what they typed on the form (organizers only, through the functions below)
--     public.attendees     one roster row, application_id and user_id null, source = 'walk_in',
--                          roles {hacker}, a normal hacker code from next_attendee_code
--   Everything the desk does reads public.attendees by code, so check_in_by_code, undo_check_in,
--   record_scan (meals, swag) and the Check-in counts work for a walk-in unchanged.
--   attendees.application_id was already nullable, and the console already counts such rows.
--
-- 1. public.walk_in_links, one row per event: enabled (off by default), the SHA-256 of the link's
--    secret (never the secret; like waiver_inbox_keys), max_walk_ins (default 50). Nobody can read or
--    write it through the API; organizers use set_walk_in_link / new_walk_in_link.
-- 2. public.walk_ins and attendees.source ('application' | 'walk_in').
-- 3. public.walk_in_attempts: one row per form submission with a working link, kept an hour, for the
--    burst limit.
-- 4. Functions
--      walk_in_link_open(token)            anon: is this link live, and the event's name. Nothing else.
--      submit_walk_in(token, fields...)    anon: the form. Answers a status word:
--                                            ok (+ code)          on the roster (the same email again
--                                                                 answers the same code; nothing is
--                                                                 changed by a second submission)
--                                            closed               link off, replaced or wrong
--                                            invalid (+ field)    a field is missing or malformed
--                                            already_registered   the email has an application at this
--                                                                 event (anything but a draft), or is
--                                                                 already on the roster: go to the desk.
--                                                                 Nothing is created or changed.
--                                            full                 max_walk_ins reached
--                                            busy                 more than 30 submissions in a minute
--      walk_in_overview(event)             organizers: the switch, the cap, and who used the link
--      set_walk_in_link(event, enabled, max)   organizers: switch and cap. Switching on the first time
--                                              makes a link and answers its secret, once.
--      new_walk_in_link(event)             organizers: a new secret; the old link stops working
--      remove_walk_in(event, walk_in)      organizers: take a walk-in off the roster (not once checked in)
-- 5. Waivers. A walk-in signs the same DocuSign PowerForm. public.waivers needs a profile, so a
--    walk-in's signature is kept on walk_ins (waiver_signed_at, waiver_source) and copied to their
--    roster row, which is what the desk and the console read.
--      record_waiver_from_inbox   unchanged for accepted applicants; when nobody accepted has the
--                                 email, a walk-in at that event with it is recorded instead
--      mark_waiver_seen           also takes a walk-in's roster row (or walk-in id)
--      lookup_not_on_roster       an email that is a walk-in's answers their roster row, not never_applied
--
-- Additive: three tables, one defaulted column, six new functions, three functions recreated with
-- their existing behaviour kept. Safe to re-run. No row is changed except attendees.source's default.

-- 2. Roster rows say where they came from --------------------------------------

alter table public.attendees
  add column if not exists source text not null default 'application';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'attendees_source_check' and conrelid = 'public.attendees'::regclass) then
    alter table public.attendees add constraint attendees_source_check check (source in ('application', 'walk_in'));
  end if;
end $$;

comment on column public.attendees.source is
  'application (accepted application, the default) or walk_in (registered at the door through the walk-in link; no application or account).';


-- 1. The link -----------------------------------------------------------------

create table if not exists public.walk_in_links (
  event_id     uuid primary key references public.events(id) on delete cascade,
  enabled      boolean not null default false,
  token_sha256 text check (token_sha256 is null or token_sha256 ~ '^[0-9a-f]{64}$'),
  max_walk_ins integer not null default 50 check (max_walk_ins between 0 and 1000),
  rotated_at   timestamptz,
  updated_at   timestamptz not null default now(),
  updated_by   uuid
);

create unique index if not exists walk_in_links_token_key on public.walk_in_links (token_sha256)
  where token_sha256 is not null;

comment on table public.walk_in_links is
  'Per event: whether the walk-in link is on, the SHA-256 of its secret, and how many walk-ins it may add. No one can read it through the API.';

alter table public.walk_in_links enable row level security;
revoke all on table public.walk_in_links from public, anon, authenticated;
grant all on table public.walk_in_links to service_role;


-- 2. Walk-ins -----------------------------------------------------------------

create table if not exists public.walk_ins (
  id                      uuid primary key default gen_random_uuid(),
  event_id                uuid not null references public.events(id) on delete cascade,
  attendee_id             uuid not null unique references public.attendees(id) on delete cascade,
  first_name              text not null,
  last_name               text not null,
  email                   text not null,
  school                  text not null,
  is_18_plus              boolean not null,
  emergency_contact_name  text not null,
  emergency_contact_phone text not null,
  dietary_restrictions    text,
  waiver_signed_at        timestamptz,
  waiver_source           text,
  waiver_recorded_by      uuid,
  waiver_note             text,
  created_at              timestamptz not null default now(),
  constraint walk_ins_event_email_key unique (event_id, email),
  constraint walk_ins_first_name_check check (char_length(first_name) between 1 and 100 and first_name !~ '[\x01-\x1f\x7f]'),
  constraint walk_ins_last_name_check check (char_length(last_name) between 1 and 100 and last_name !~ '[\x01-\x1f\x7f]'),
  -- As application_email_check, and stored lower case.
  constraint walk_ins_email_check check (email = lower(email) and char_length(email) <= 254
    and email ~ '^[a-z0-9._+''-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  constraint walk_ins_school_check check (char_length(school) between 1 and 200 and school !~ '[\x01-\x1f\x7f]'),
  constraint walk_ins_is_18_plus_check check (is_18_plus),
  constraint walk_ins_emergency_contact_name_check check (char_length(emergency_contact_name) between 1 and 200
    and emergency_contact_name !~ '[\x01-\x1f\x7f]'),
  -- As application_emergency_contact_phone_check.
  constraint walk_ins_emergency_contact_phone_check check (emergency_contact_phone ~ '^(\(\d{3}\) \d{3}-\d{4}|\+\d{7,15})$'),
  constraint walk_ins_dietary_restrictions_check check (dietary_restrictions is null
    or (char_length(dietary_restrictions) between 1 and 300 and dietary_restrictions !~ '[\x01-\x1f\x7f]')),
  constraint walk_ins_waiver_source_check check (waiver_source is null or waiver_source in ('docusign_inbox', 'manual')),
  constraint walk_ins_waiver_check check ((waiver_signed_at is null) = (waiver_source is null)),
  constraint walk_ins_waiver_note_check check (waiver_note is null or char_length(waiver_note) <= 500)
);

create index if not exists walk_ins_event_created_idx on public.walk_ins (event_id, created_at);

comment on table public.walk_ins is
  'People who registered at the door through the walk-in link: no application, no account. Each has one roster row (attendees, source walk_in). Organizers read them through walk_in_overview; no one can read or write the table through the API.';

alter table public.walk_ins enable row level security;
revoke all on table public.walk_ins from public, anon, authenticated;
grant all on table public.walk_ins to service_role;


-- 3. Submissions, for the burst limit -------------------------------------------

create table if not exists public.walk_in_attempts (
  id       bigint generated always as identity primary key,
  event_id uuid not null references public.events(id) on delete cascade,
  at       timestamptz not null default clock_timestamp()
);

create index if not exists walk_in_attempts_event_at_idx on public.walk_in_attempts (event_id, at);

comment on table public.walk_in_attempts is
  'One row per walk-in form submission with a working link, kept for an hour: submit_walk_in refuses more than 30 a minute per event.';

alter table public.walk_in_attempts enable row level security;
revoke all on table public.walk_in_attempts from public, anon, authenticated;
grant all on table public.walk_in_attempts to service_role;


-- 4. Helpers (not callable through the API) -------------------------------------

-- The enabled link a secret opens, if any. A secret is 64 hex characters; anything else can't match.
create or replace function public.walk_in_link_for(p_token text) returns public.walk_in_links
  language sql stable security definer
  set search_path to 'public'
as $$
  select l from public.walk_in_links l
   where p_token ~ '^[0-9a-f]{64}$'
     and l.enabled
     and l.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
$$;

-- A new secret: 64 hex characters, 244 random bits (two random UUIDs).
create or replace function public.new_walk_in_token() returns text
  language sql volatile
  set search_path to 'public'
as $$
  select replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
$$;

-- Records a walk-in's waiver (the first one stays) on their row and the roster's copy. True if it was new.
create or replace function public.set_walk_in_waiver(
  p_walk_in_id uuid, p_signed_at timestamptz, p_source text, p_by uuid, p_note text
) returns boolean
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  w public.walk_ins%rowtype;
begin
  update public.walk_ins
     set waiver_signed_at = p_signed_at, waiver_source = p_source, waiver_recorded_by = p_by, waiver_note = p_note
   where id = p_walk_in_id and waiver_signed_at is null
  returning * into w;
  if not found then
    return false;
  end if;
  update public.attendees set waiver_signed_at = w.waiver_signed_at where id = w.attendee_id;
  return true;
end $$;

revoke all on function public.walk_in_link_for(text) from public, anon, authenticated;
revoke all on function public.new_walk_in_token() from public, anon, authenticated;
revoke all on function public.set_walk_in_waiver(uuid, timestamptz, text, uuid, text) from public, anon, authenticated;
grant execute on function public.walk_in_link_for(text) to service_role;
grant execute on function public.new_walk_in_token() to service_role;
grant execute on function public.set_walk_in_waiver(uuid, timestamptz, text, uuid, text) to service_role;


-- 4. The public page ------------------------------------------------------------

create or replace function public.walk_in_link_open(p_token text) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
declare
  l public.walk_in_links%rowtype;
begin
  l := public.walk_in_link_for(p_token);
  if l.event_id is null then
    return jsonb_build_object('open', false);
  end if;
  return jsonb_build_object('open', true, 'event_name', (select e.name from public.events e where e.id = l.event_id));
end $$;

revoke all on function public.walk_in_link_open(text) from public, anon, authenticated;
grant execute on function public.walk_in_link_open(text) to anon, authenticated, service_role;


create or replace function public.submit_walk_in(
  p_token                   text,
  p_first_name              text,
  p_last_name               text,
  p_email                   text,
  p_school                  text,
  p_is_18_plus              boolean,
  p_emergency_contact_name  text,
  p_emergency_contact_phone text,
  p_dietary_restrictions    text default null
) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  l        public.walk_in_links%rowtype;
  v_first  text := btrim(coalesce(p_first_name, ''));
  v_last   text := btrim(coalesce(p_last_name, ''));
  v_email  text := lower(btrim(coalesce(p_email, '')));
  v_school text := btrim(coalesce(p_school, ''));
  v_ec     text := btrim(coalesce(p_emergency_contact_name, ''));
  v_phone  text := btrim(coalesce(p_emergency_contact_phone, ''));
  v_diet   text := nullif(btrim(coalesce(p_dietary_restrictions, '')), '');
  v_field  text;
  v_code   text;
  v_att    uuid;
begin
  -- Off, replaced, mistyped: one answer, so a guess learns nothing.
  l := public.walk_in_link_for(p_token);
  if l.event_id is null then
    return jsonb_build_object('status', 'closed');
  end if;

  -- One submission at a time per event: the counts below can't be raced past.
  perform pg_advisory_xact_lock(hashtext('walk_in:' || l.event_id::text));

  delete from public.walk_in_attempts where at < clock_timestamp() - interval '1 hour';
  if (select count(*) from public.walk_in_attempts
       where event_id = l.event_id and at > clock_timestamp() - interval '1 minute') >= 30 then
    return jsonb_build_object('status', 'busy');
  end if;
  insert into public.walk_in_attempts (event_id) values (l.event_id);

  v_field := case
    when v_first = '' or char_length(v_first) > 100 or v_first ~ '[\x01-\x1f\x7f]' then 'first_name'
    when v_last = '' or char_length(v_last) > 100 or v_last ~ '[\x01-\x1f\x7f]' then 'last_name'
    when char_length(v_email) > 254 or v_email !~ '^[a-z0-9._+''-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$' then 'email'
    when v_school = '' or char_length(v_school) > 200 or v_school ~ '[\x01-\x1f\x7f]' then 'school'
    when p_is_18_plus is not true then 'is_18_plus'
    when v_ec = '' or char_length(v_ec) > 200 or v_ec ~ '[\x01-\x1f\x7f]' then 'emergency_contact_name'
    when v_phone !~ '^(\(\d{3}\) \d{3}-\d{4}|\+\d{7,15})$' then 'emergency_contact_phone'
    when v_diet is not null and (char_length(v_diet) > 300 or v_diet ~ '[\x01-\x1f\x7f]') then 'dietary_restrictions'
  end;
  if v_field is not null then
    return jsonb_build_object('status', 'invalid', 'field', v_field);
  end if;

  -- The same person again (a reload, a second tap): their code. Nothing they typed this time is saved.
  select t.code into v_code
    from public.walk_ins w join public.attendees t on t.id = w.attendee_id
   where w.event_id = l.event_id and w.email = v_email;
  if found then
    return jsonb_build_object('status', 'ok', 'code', v_code);
  end if;

  -- The email has an application here (anything past a draft), or is on the roster already: the desk
  -- sorts it out. One answer for every case, and the application is never touched.
  if exists (
       select 1 from public.applications a
         left join public.profiles p on p.id = a.user_id
        where a.event_id = l.event_id and a.status <> 'draft'
          and v_email in (lower(btrim(a.email)), lower(p.email)))
     or exists (
       select 1 from public.attendees t
        where t.event_id = l.event_id and lower(btrim(t.email)) = v_email) then
    return jsonb_build_object('status', 'already_registered');
  end if;

  if (select count(*) from public.walk_ins where event_id = l.event_id) >= l.max_walk_ins then
    return jsonb_build_object('status', 'full');
  end if;

  -- The same lock upsert_attendee takes before picking the next code.
  perform pg_advisory_xact_lock(hashtext(l.event_id::text));
  v_code := public.next_attendee_code(l.event_id, array['hacker']);

  -- is_18_plus_on_event_day stays null (unknown): it means "by birthdate", and a ticked box isn't one.
  insert into public.attendees (event_id, application_id, user_id, code, name, email, roles, affiliation, source)
  values (l.event_id, null, null, v_code, v_first || ' ' || v_last, v_email, array['hacker'], v_school, 'walk_in')
  returning id into v_att;

  insert into public.walk_ins (event_id, attendee_id, first_name, last_name, email, school, is_18_plus,
                               emergency_contact_name, emergency_contact_phone, dietary_restrictions)
  values (l.event_id, v_att, v_first, v_last, v_email, v_school, true, v_ec, v_phone, v_diet);

  return jsonb_build_object('status', 'ok', 'code', v_code);
end $$;

revoke all on function public.submit_walk_in(text, text, text, text, text, boolean, text, text, text) from public, anon, authenticated;
grant execute on function public.submit_walk_in(text, text, text, text, text, boolean, text, text, text) to anon, authenticated, service_role;


-- 4. Organizers ---------------------------------------------------------------

create or replace function public.walk_in_overview(p_event_id uuid) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
declare
  l public.walk_in_links%rowtype;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select * into l from public.walk_in_links where event_id = p_event_id;
  return jsonb_build_object(
    'enabled', coalesce(l.enabled, false),
    'has_link', l.token_sha256 is not null,
    'max_walk_ins', coalesce(l.max_walk_ins, 50),
    'rotated_at', l.rotated_at,
    'walk_ins', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', w.id, 'attendee_id', w.attendee_id, 'code', t.code,
               'name', w.first_name || ' ' || w.last_name, 'email', w.email, 'school', w.school,
               'emergency_contact_name', w.emergency_contact_name,
               'emergency_contact_phone', w.emergency_contact_phone,
               'dietary_restrictions', w.dietary_restrictions,
               'created_at', w.created_at, 'checked_in_at', t.checked_in_at,
               'waiver_signed_at', w.waiver_signed_at)
             order by w.created_at desc, w.id)
        from public.walk_ins w join public.attendees t on t.id = w.attendee_id
       where w.event_id = p_event_id), '[]'::jsonb));
end $$;

create or replace function public.set_walk_in_link(
  p_event_id uuid, p_enabled boolean default null, p_max_walk_ins integer default null
) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  l       public.walk_in_links%rowtype;
  v_token text;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_max_walk_ins is not null and p_max_walk_ins not between 0 and 1000 then
    raise exception 'The most walk-ins must be 0 to 1000.' using errcode = '22023', hint = 'max_walk_ins';
  end if;

  insert into public.walk_in_links (event_id) values (p_event_id) on conflict (event_id) do nothing;
  select * into l from public.walk_in_links where event_id = p_event_id for update;

  -- Switched on with no link yet: make one. Its secret is answered now and never again.
  if coalesce(p_enabled, false) and l.token_sha256 is null then
    v_token := public.new_walk_in_token();
  end if;

  update public.walk_in_links
     set enabled      = coalesce(p_enabled, enabled),
         max_walk_ins = coalesce(p_max_walk_ins, max_walk_ins),
         token_sha256 = case when v_token is null then token_sha256 else encode(sha256(convert_to(v_token, 'UTF8')), 'hex') end,
         rotated_at   = case when v_token is null then rotated_at else now() end,
         updated_at   = now(),
         updated_by   = auth.uid()
   where event_id = p_event_id
  returning * into l;

  return jsonb_build_object('enabled', l.enabled, 'max_walk_ins', l.max_walk_ins, 'has_link', l.token_sha256 is not null)
         || case when v_token is null then '{}'::jsonb else jsonb_build_object('token', v_token) end;
end $$;

create or replace function public.new_walk_in_link(p_event_id uuid) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_token text := public.new_walk_in_token();
  l       public.walk_in_links%rowtype;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  insert into public.walk_in_links (event_id, token_sha256, rotated_at, updated_by)
  values (p_event_id, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), now(), auth.uid())
  on conflict (event_id) do update
    set token_sha256 = excluded.token_sha256, rotated_at = excluded.rotated_at,
        updated_at = now(), updated_by = excluded.updated_by
  returning * into l;
  return jsonb_build_object('token', v_token, 'enabled', l.enabled, 'max_walk_ins', l.max_walk_ins, 'has_link', true);
end $$;

create or replace function public.remove_walk_in(p_event_id uuid, p_walk_in_id uuid) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  w public.walk_ins%rowtype;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select * into w from public.walk_ins where id = p_walk_in_id and event_id = p_event_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  -- The roster row goes, and the walk-in with it (cascade). Someone already checked in stays.
  delete from public.attendees where id = w.attendee_id and source = 'walk_in' and checked_in_at is null;
  if not found then
    return jsonb_build_object('status', 'checked_in');
  end if;
  return jsonb_build_object('status', 'removed');
end $$;

revoke all on function public.walk_in_overview(uuid) from public, anon, authenticated;
revoke all on function public.set_walk_in_link(uuid, boolean, integer) from public, anon, authenticated;
revoke all on function public.new_walk_in_link(uuid) from public, anon, authenticated;
revoke all on function public.remove_walk_in(uuid, uuid) from public, anon, authenticated;
grant execute on function public.walk_in_overview(uuid) to authenticated, service_role;
grant execute on function public.set_walk_in_link(uuid, boolean, integer) to authenticated, service_role;
grant execute on function public.new_walk_in_link(uuid) to authenticated, service_role;
grant execute on function public.remove_walk_in(uuid, uuid) to authenticated, service_role;


-- 5. Waivers --------------------------------------------------------------------

-- As in 20261214010000_waiver_inbox.sql, plus: when no accepted applicant has the email, a walk-in
-- at the event with it is recorded.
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

  -- Everyone accepted at this event, with a portal account, who uses this email.
  select array_agg(distinct a.user_id) into v_users
    from public.applications a
    left join public.profiles p on p.id = a.user_id
   where a.event_id = v_event
     and a.status = 'accepted'
     and a.user_id is not null
     and (lower(a.email) = v_email or lower(p.email) = v_email);

  if v_users is null then
    -- Nobody accepted: a walk-in (one per event and email).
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


-- As in 20261105180000_waiver_powerform.sql, plus: `person` may be a walk-in's roster row or walk-in id.
create or replace function public.mark_waiver_seen(p_event_id uuid, p_person_id uuid, p_note text default null) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_app_id uuid;
  a        public.applications%rowtype;
  v_code   text;
  v_name   text;
  w        public.waivers%rowtype;
  wi       public.walk_ins%rowtype;
  v_note   text := nullif(left(btrim(coalesce(p_note, '')), 500), '');
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  -- Also how the check-in app tells whether this function exists: a call
  -- without a person changes nothing and answers this error.
  if p_person_id is null then
    raise exception 'Say whose waiver to mark' using errcode = '22004';
  end if;

  -- A walk-in: no application or account, so the waiver is kept on their own row.
  select * into wi from public.walk_ins
   where event_id = p_event_id and p_person_id in (attendee_id, id);
  if found then
    select code, name into v_code, v_name from public.attendees where id = wi.attendee_id;
    if public.set_walk_in_waiver(wi.id, now(), 'manual', auth.uid(), v_note) then
      return jsonb_build_object('status', 'marked', 'signed_at', now(), 'code', v_code, 'name', v_name);
    end if;
    return jsonb_build_object('status', 'already_on_file', 'signed_at', wi.waiver_signed_at, 'source', wi.waiver_source, 'code', v_code, 'name', v_name);
  end if;

  -- An attendee id (check-in app) or an application id (console).
  select application_id into v_app_id from public.attendees
   where event_id = p_event_id and id = p_person_id;
  v_app_id := coalesce(v_app_id, p_person_id);

  select * into a from public.applications where id = v_app_id and event_id = p_event_id;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if a.status is distinct from 'accepted' then
    return jsonb_build_object('status', 'not_accepted', 'application_status', a.status);
  end if;
  if a.user_id is null then
    return jsonb_build_object('status', 'no_account');
  end if;

  select code, name into v_code, v_name from public.attendees where application_id = a.id;

  insert into public.waivers (event_id, user_id, signed_at, envelope_id, source, recorded_by, note)
  values (p_event_id, a.user_id, now(), null, 'manual', auth.uid(), v_note)
  on conflict (event_id, user_id) do nothing
  returning * into w;

  if found then
    return jsonb_build_object('status', 'marked', 'signed_at', w.signed_at, 'code', v_code, 'name', v_name);
  end if;
  select * into w from public.waivers where event_id = p_event_id and user_id = a.user_id;
  return jsonb_build_object('status', 'already_on_file', 'signed_at', w.signed_at, 'source', w.source, 'code', v_code, 'name', v_name);
end $$;

revoke all on function public.mark_waiver_seen(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.mark_waiver_seen(uuid, uuid, text) to authenticated, service_role;


-- As in 20261214040000_lookup_withdrawn.sql, plus: an email with no application at this event (or only
-- a draft) that is a walk-in's answers their roster row (on_roster or already_checked_in) instead of never_applied.
create or replace function public.lookup_not_on_roster(p_event_id uuid, p_code_or_email text) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
declare
  v_q     text := btrim(coalesce(p_code_or_email, ''));
  v_app   public.applications%rowtype;
  v_att   public.attendees%rowtype;
  v_other text;
  v_reason text;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if v_q = '' then
    raise exception 'Enter a check-in code or an email address.';
  end if;

  if position('@' in v_q) = 0 then
    -- A check-in code.
    select * into v_att from public.attendees where event_id = p_event_id and code = upper(v_q);
    if not found then
      select e.name into v_other from public.attendees t join public.events e on e.id = t.event_id
       where upper(t.code) = upper(v_q) limit 1;
      return jsonb_build_object('reason', case when v_other is null then 'unknown_code' else 'wrong_event' end,
                                'event_name', v_other);
    end if;
    select * into v_app from public.applications where id = v_att.application_id;
  else
    -- An email: the application's own, or the account's.
    select a.* into v_app
      from public.applications a
      left join public.profiles p on p.id = a.user_id
     where a.event_id = p_event_id
       and lower(v_q) in (lower(btrim(a.email)), lower(p.email))
     order by (a.applicant_type = 'hacker') desc, a.created_at
     limit 1;
    -- No application here, or only a draft: a walk-in's roster row, if the email is one's.
    if v_app.id is null or v_app.status = 'draft' then
      select t.* into v_att
        from public.walk_ins w join public.attendees t on t.id = w.attendee_id
       where w.event_id = p_event_id and w.email = lower(v_q);
      if found then
        v_app := null;
      end if;
    end if;
    if v_att.id is null and v_app.id is null then
      select e.name into v_other
        from public.applications a
        left join public.profiles p on p.id = a.user_id
        join public.events e on e.id = a.event_id
       where a.event_id <> p_event_id and lower(v_q) in (lower(btrim(a.email)), lower(p.email))
       order by e.starts_at desc nulls last
       limit 1;
      return jsonb_build_object('reason', case when v_other is null then 'never_applied' else 'wrong_event' end,
                                'event_name', v_other);
    end if;
    if v_app.id is not null then
      select * into v_att from public.attendees where application_id = v_app.id;
    end if;
  end if;

  v_reason := case
    when v_att.checked_in_at is not null then 'already_checked_in'
    when v_app.id is null then 'on_roster'
    when v_app.status = 'accepted' and v_app.no_show_at is not null then 'no_show'
    when v_app.status = 'accepted' then 'on_roster'
    when v_app.status = 'waitlisted' then 'waitlisted'
    when v_app.status = 'rejected' then 'rejected'
    when v_app.status = 'withdrawn' then 'withdrawn'
    when v_app.status = 'submitted' then 'not_decided'
    else 'not_submitted'
  end;

  return jsonb_build_object(
    'reason', v_reason,
    'name', coalesce(nullif(btrim(concat_ws(' ', v_app.first_name, v_app.last_name)), ''), v_att.name, 'Unknown'),
    'status', v_app.status,
    'applicant_type', v_app.applicant_type,
    'application_id', v_app.id,
    'code', v_att.code,
    'opted_in', v_app.waitlist_opt_in_at is not null,
    'offered_at', v_app.waitlist_offered_at,
    'offer_expires_at', v_app.waitlist_offer_expires_at);
end $$;

revoke all on function public.lookup_not_on_roster(uuid, text) from public, anon;
grant execute on function public.lookup_not_on_roster(uuid, text) to authenticated, service_role;
