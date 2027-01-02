-- Judging: Devpost projects, judge assignments, scores and pitch timers, in
-- judging_* tables. The judging app (ucsdds3 judging platform) is the client.
--
-- Nobody reads or writes the tables directly: row-level security is on with
-- no policies, and anon/authenticated have no privileges. Judges and
-- organizers go through the security definer functions below, which check
-- who's asking: judges by their attendee row (judging_current_judge),
-- organizers by is_event_staff. The judging-import and judging-assign edge
-- functions call the same functions with the caller's own login.
--
-- Judge functions never raise for an expected outcome. They return
-- { status: ... } so the phone's offline queue can tell a permanent refusal
-- (closed, not_assigned, bad_scores) from one worth retrying.
--   judging_me(event)                       everything the judge app shows
--   judging_submit_score(event, project, scores, comment, client_submitted_at)
--                                           final: a different second score is 'locked'
--   judging_start_timer(event, project, force)
--   judging_end_timer(event, project)
--   judging_defer(event, project)           "not here, come back later"
--
-- Organizer functions raise 'Not authorized' for anyone else.
--   judging_console(event)                  one poll for the whole console
--   judging_me_as(event, judge)             what that judge sees
--   judging_submit_score_as(event, judge, project, scores, comment)
--                                           enter or correct a judge's score, any time
--   judging_save_settings, judging_set_judge_override, judging_set_judge_left,
--   judging_import_projects, judging_solver_input, judging_save_run,
--   judging_publish_run, judging_discard_run, judging_results,
--   judging_projects_needing_summary, judging_set_summaries
--
-- Additive and safe to re-run: staging gets it with psql -f before it merges.


-- 1. Tables ---------------------------------------------------------------------

create table if not exists public.judging_settings (
  event_id               uuid primary key references public.events(id) on delete cascade,
  starts_at              timestamptz,
  ends_at                timestamptz,
  grace_seconds          integer not null default 600 check (grace_seconds between 0 and 3600),
  timer_seconds          integer not null default 300 check (timer_seconds between 1 and 7200),
  judges_per_project     integer not null default 3 check (judges_per_project between 1 and 50),
  anchors_per_track      integer not null default 0 check (anchors_per_track between 0 and 50),
  pitch_seconds          integer not null default 120 check (pitch_seconds between 0 and 7200),
  max_projects_per_judge integer check (max_projects_per_judge is null or max_projects_per_judge between 1 and 1000),
  rubrics                jsonb not null default '{}'::jsonb check (jsonb_typeof(rubrics) = 'object'),
  tracks                 jsonb,
  updated_at             timestamptz not null default now(),
  updated_by             uuid,
  check (starts_at is null or ends_at is null or ends_at > starts_at)
);
-- Added after the first staging apply: each event's own tracks. Null = the
-- five DH27 tracks; [] = none yet. Checked by judging_tracks_ok (section 2).
alter table public.judging_settings add column if not exists tracks jsonb;
-- No anchor projects by default (Mohak, 12-31): at 3 judges per project each track
-- connects without them, and an anchor team would pitch to every judge in its track.
alter table public.judging_settings alter column anchors_per_track set default 0;
-- The first part of the timer is the pitch, the rest is questions (Mohak, 12-31).
-- Saved no longer than the timer (judging_save_settings).
alter table public.judging_settings add column if not exists pitch_seconds integer not null default 120
  check (pitch_seconds between 0 and 7200);
-- The room the seating plan was made for ({ rows, per_half_row, seats }), so the
-- judge app can draw the same floor map. Written with the plan (judging_set_tables).
alter table public.judging_settings add column if not exists room jsonb
  check (room is null or jsonb_typeof(room) = 'object');
-- Late submissions (Mohak, 12-31): scores are taken for 10 minutes after the end,
-- not 2. Rows still at the old default move once: only while the column default
-- is still 120, so a re-run never undoes an organizer's own choice of 2 minutes.
do $$
begin
  if (select pg_get_expr(d.adbin, d.adrelid)
        from pg_attrdef d
        join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
       where d.adrelid = 'public.judging_settings'::regclass and a.attname = 'grace_seconds') = '120' then
    update public.judging_settings set grace_seconds = 600 where grace_seconds = 120;
  end if;
end $$;
alter table public.judging_settings alter column grace_seconds set default 600;

create table if not exists public.judging_projects (
  id           uuid primary key default gen_random_uuid(),
  event_id     uuid not null references public.events(id) on delete cascade,
  devpost_url  text not null check (char_length(devpost_url) between 1 and 500),
  slug         text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  title        text not null check (char_length(title) between 1 and 300),
  track        text not null check (track ~ '^[a-z0-9][a-z0-9_]{0,59}$'),
  table_number text check (table_number is null or char_length(table_number) between 1 and 20),
  description  text,
  video_url    text,
  repo_url     text,
  try_it_url   text,
  challenges   text[] not null default '{}',
  team_size    integer check (team_size is null or team_size between 1 and 50),
  hardware     boolean,
  submitted_at timestamptz,
  status       text not null default 'active' check (status in ('active', 'withdrawn')),
  summary      text,
  imported_at  timestamptz not null default now(),
  unique (event_id, devpost_url),
  unique (event_id, slug)
);
-- Added 12-31: the team's answer to the Devpost hardware question. Seating
-- keeps spare seats at a hardware team's table and puts it on an edge.
alter table public.judging_projects add column if not exists hardware boolean;
-- Added after the first staging apply: one-line summaries for judges.
alter table public.judging_projects add column if not exists summary text;

create table if not exists public.judging_runs (
  id           uuid primary key default gen_random_uuid(),
  event_id     uuid not null references public.events(id) on delete cascade,
  kind         text not null check (kind in ('initial', 'fill', 'reassign')),
  status       text not null default 'draft' check (status in ('draft', 'published', 'discarded')),
  config       jsonb not null default '{}'::jsonb,
  report       jsonb not null default '{}'::jsonb,
  proposal     jsonb not null default '{"add": [], "deactivate": []}'::jsonb,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  published_by uuid,
  published_at timestamptz
);
create index if not exists judging_runs_event_idx on public.judging_runs (event_id, created_at desc);

create table if not exists public.judging_assignments (
  id             uuid primary key default gen_random_uuid(),
  event_id       uuid not null references public.events(id) on delete cascade,
  run_id         uuid references public.judging_runs(id) on delete set null,
  attendee_id    uuid not null references public.attendees(id) on delete cascade,
  project_id     uuid not null references public.judging_projects(id) on delete cascade,
  is_anchor      boolean not null default false,
  position       integer not null default 0,
  active         boolean not null default true,
  deferred_at    timestamptz,
  deferred_count integer not null default 0,
  created_at     timestamptz not null default now()
);
-- Old rows stay (active = false) as a record of what was published.
create unique index if not exists judging_assignments_live_key
  on public.judging_assignments (event_id, attendee_id, project_id) where active;
create index if not exists judging_assignments_project_idx
  on public.judging_assignments (event_id, project_id) where active;

create table if not exists public.judging_scores (
  id                  uuid primary key default gen_random_uuid(),
  event_id            uuid not null references public.events(id) on delete cascade,
  attendee_id         uuid not null references public.attendees(id) on delete cascade,
  project_id          uuid not null references public.judging_projects(id) on delete cascade,
  track               text not null check (track ~ '^[a-z0-9][a-z0-9_]{0,59}$'),
  scores              jsonb not null,
  total               integer not null,
  comment             text,
  client_submitted_at timestamptz,
  received_at         timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  submit_count        integer not null default 1,
  edited_by           uuid,
  edited_at           timestamptz,
  unique (event_id, attendee_id, project_id)
);
-- Added 01-01: who entered or corrected the score for the judge, and when
-- (judging_submit_score_as). Null = the judge's own.
alter table public.judging_scores add column if not exists edited_by uuid;
alter table public.judging_scores add column if not exists edited_at timestamptz;
create index if not exists judging_scores_project_idx on public.judging_scores (event_id, project_id);
create index if not exists judging_scores_recent_idx on public.judging_scores (event_id, received_at desc);

-- Added 01-01: each version of a score an organizer replaced. Only ever added to.
create table if not exists public.judging_score_edits (
  id                  uuid primary key default gen_random_uuid(),
  event_id            uuid not null references public.events(id) on delete cascade,
  attendee_id         uuid not null references public.attendees(id) on delete cascade,
  project_id          uuid not null references public.judging_projects(id) on delete cascade,
  track               text not null,
  scores              jsonb not null,
  total               integer not null,
  comment             text,
  client_submitted_at timestamptz,
  received_at         timestamptz not null,
  submit_count        integer not null,
  edited_by           uuid,
  edited_at           timestamptz,
  replaced_by         uuid not null,
  replaced_at         timestamptz not null default now()
);
create index if not exists judging_score_edits_score_idx
  on public.judging_score_edits (event_id, attendee_id, project_id, replaced_at);

create table if not exists public.judging_sessions (
  event_id         uuid not null references public.events(id) on delete cascade,
  project_id       uuid not null references public.judging_projects(id) on delete cascade,
  attendee_id      uuid not null references public.attendees(id) on delete cascade,
  started_at       timestamptz not null default now(),
  duration_seconds integer not null check (duration_seconds > 0),
  ended_at         timestamptz,
  primary key (event_id, project_id)
);

create table if not exists public.judging_judge_overrides (
  event_id    uuid not null references public.events(id) on delete cascade,
  attendee_id uuid not null references public.attendees(id) on delete cascade,
  track       text check (track is null or track ~ '^[a-z0-9][a-z0-9_]{0,59}$'),
  alt_email   text check (alt_email is null or (alt_email = lower(alt_email) and char_length(alt_email) <= 254)),
  left_at     timestamptz,
  updated_by  uuid,
  updated_at  timestamptz not null default now(),
  primary key (event_id, attendee_id),
  unique (event_id, alt_email)
);
-- Added after the first staging apply: judges who leave early.
alter table public.judging_judge_overrides add column if not exists left_at timestamptz;

-- Changed after the first staging apply: track keys used to be one fixed list
-- of five. Now each event has its own list (judging_settings.tracks), so the
-- tables only check a key's shape and the functions check it's on the list.
alter table public.judging_projects drop constraint if exists judging_projects_track_check;
alter table public.judging_projects add constraint judging_projects_track_check
  check (track ~ '^[a-z0-9][a-z0-9_]{0,59}$');
alter table public.judging_scores drop constraint if exists judging_scores_track_check;
alter table public.judging_scores add constraint judging_scores_track_check
  check (track ~ '^[a-z0-9][a-z0-9_]{0,59}$');
alter table public.judging_judge_overrides drop constraint if exists judging_judge_overrides_track_check;
alter table public.judging_judge_overrides add constraint judging_judge_overrides_track_check
  check (track is null or track ~ '^[a-z0-9][a-z0-9_]{0,59}$');

comment on table public.judging_settings is
  'Judging window, pitch timer, assignment targets, tracks and rubrics, one row per event (migration *_judging.sql). Read and written only through the judging_* functions.';
comment on column public.judging_settings.tracks is
  'The event''s tracks in zone order, [{key, name}]. Null = the five DH27 tracks; [] = none yet. The import adds new ones.';
comment on table public.judging_projects is
  'Projects imported from the Devpost export (migration *_judging.sql). Read and written only through the judging_* functions.';
comment on table public.judging_runs is
  'Each assignment solver run: its proposal, report and whether it was published (migration *_judging.sql).';
comment on table public.judging_assignments is
  'Judge -> project assignments. Live = active; rows are only added by publishing a run (migration *_judging.sql).';
comment on table public.judging_scores is
  'One rubric score per judge per project (migration *_judging.sql). Written only by judging_submit_score (once) and judging_submit_score_as (organizers).';
comment on table public.judging_score_edits is
  'The previous version of every score an organizer changed, and who changed it (migration *_judging.sql). Append-only.';
comment on table public.judging_sessions is
  'Pitch timers, one per project: a soft lock so two judges don''t walk up to the same table (migration *_judging.sql).';
comment on table public.judging_judge_overrides is
  'Organizer fixes per judge: another track, another sign-in email, or that they left (migration *_judging.sql).';

alter table public.judging_settings enable row level security;
alter table public.judging_projects enable row level security;
alter table public.judging_runs enable row level security;
alter table public.judging_assignments enable row level security;
alter table public.judging_scores enable row level security;
alter table public.judging_score_edits enable row level security;
alter table public.judging_sessions enable row level security;
alter table public.judging_judge_overrides enable row level security;

-- Supabase's default privileges give anon/authenticated everything on a new
-- table; take that back. Clients only use the functions.
revoke all on table public.judging_settings, public.judging_projects, public.judging_runs, public.judging_assignments,
                    public.judging_scores, public.judging_sessions, public.judging_judge_overrides
  from public, anon, authenticated;
revoke all on table public.judging_score_edits from public, anon, authenticated, service_role;
grant all on table public.judging_settings, public.judging_projects, public.judging_runs, public.judging_assignments,
                   public.judging_scores, public.judging_sessions, public.judging_judge_overrides
  to service_role;
grant select, insert on table public.judging_score_edits to service_role;


-- 2. Helpers (not callable by clients) -----------------------------------------------

-- Tracks are per event (judging_settings.tracks), in zone order: table numbers
-- are handed out in this order. The first staging apply had fixed-list
-- versions of these helpers with no event argument.
drop function if exists public.judging_tracks();
drop function if exists public.judging_track_name(text);
drop function if exists public.judging_track_keys();

-- The five DH27 tracks: an event's list when it has none of its own (tracks null).
create or replace function public.judging_default_tracks() returns jsonb
  language sql immutable
  set search_path to 'public'
as $$
  select '[{"key": "social_good", "name": "Social Good"},
           {"key": "biotech_life_sciences", "name": "Biotech & Life Sciences"},
           {"key": "defense_cybersecurity", "name": "Defense & Cybersecurity"},
           {"key": "finance", "name": "Finance"},
           {"key": "entertainment", "name": "Entertainment"}]'::jsonb
$$;

-- A track list: null, or at most 50 {key, name} with distinct keys of the
-- shape the tables check, names 1 to 80 characters. [] is a real empty list.
create or replace function public.judging_tracks_ok(p jsonb) returns boolean
  language plpgsql immutable
  set search_path to 'public'
as $$
begin
  if p is null then
    return true;
  end if;
  if jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 50 then
    return false;
  end if;
  return not exists (select 1 from jsonb_array_elements(p) t(v)
                      where jsonb_typeof(t.v) <> 'object'
                         or jsonb_typeof(t.v -> 'key') is distinct from 'string'
                         or (t.v ->> 'key') !~ '^[a-z0-9][a-z0-9_]{0,59}$'
                         or jsonb_typeof(t.v -> 'name') is distinct from 'string'
                         or btrim(t.v ->> 'name') = ''
                         or char_length(t.v ->> 'name') > 80)
     and (select count(distinct t.v ->> 'key') = count(*) from jsonb_array_elements(p) t(v));
end $$;

alter table public.judging_settings drop constraint if exists judging_settings_tracks_check;
alter table public.judging_settings add constraint judging_settings_tracks_check check (public.judging_tracks_ok(tracks));

-- The event's tracks as [{key, name}].
create or replace function public.judging_tracks(p_event_id uuid) returns jsonb
  language sql stable security definer
  set search_path to 'public'
as $$
  select coalesce((select s.tracks from public.judging_settings s where s.event_id = p_event_id),
                  public.judging_default_tracks())
$$;

create or replace function public.judging_track_keys(p_event_id uuid) returns text[]
  language sql stable security definer
  set search_path to 'public'
as $$
  select coalesce(array_agg(t.v ->> 'key' order by t.ord), '{}'::text[])
    from jsonb_array_elements(public.judging_tracks(p_event_id)) with ordinality as t(v, ord)
$$;

-- The track's name at the event; a key that isn't on the list is its own name.
create or replace function public.judging_track_name(p_event_id uuid, p_track text) returns text
  language sql stable security definer
  set search_path to 'public'
as $$
  select coalesce((select t.v ->> 'name' from jsonb_array_elements(public.judging_tracks(p_event_id)) t(v)
                    where t.v ->> 'key' = p_track limit 1),
                  p_track)
$$;

-- Table numbers are text (an organizer can type "A3"; seating writes "23A",
-- table 23 seat group A), but sort by their leading number: 2 before 10, and
-- 23A, 23B next to each other (the text breaks the tie).
create or replace function public.judging_table_sort(p_table_number text) returns integer
  language sql immutable
  set search_path to 'public'
as $$
  select substring(p_table_number from '^[0-9]{1,9}')::integer
$$;

create or replace function public.judging_signed_in_as() returns text
  language sql stable security definer
  set search_path to 'public'
as $$
  select u.email from auth.users u where u.id = auth.uid()
$$;

-- Every judge attendee of the event with the track they judge. An organizer
-- override wins over the application; an application track that isn't on the
-- event's list (sponsor_challenge, or none) means not a track judge: track is
-- null. left_at: the judge went home early.
create or replace function public.judging_judges(p_event_id uuid)
  returns table (attendee_id uuid, name text, email text, code text, track text, track_source text,
                 alt_email text, checked_in_at timestamptz, waiver_signed_at timestamptz, left_at timestamptz)
  language sql stable security definer
  set search_path to 'public'
as $$
  with k as (select public.judging_track_keys(p_event_id) as keys)
  select t.id, t.name, t.email, t.code,
         coalesce(o.track, case when a.judging_track = any (k.keys) then a.judging_track end),
         case when o.track is not null then 'override'
              when a.judging_track = any (k.keys) then 'application' end,
         o.alt_email, t.checked_in_at, t.waiver_signed_at, o.left_at
    from k
   cross join public.attendees t
    left join public.applications a on a.id = t.application_id
    left join public.judging_judge_overrides o on o.event_id = t.event_id and o.attendee_id = t.id
   where t.event_id = p_event_id
     and 'judge' = any (t.roles)
$$;

-- The signed-in user's judge row at the event, or a row of nulls. Matched by
-- user id, else by their confirmed email (read from auth.users, never the
-- JWT) against the roster email or an organizer-set alt email. Judges are
-- seeded without a user id, so the email match is how most of them get in.
create or replace function public.judging_current_judge(p_event_id uuid) returns public.attendees
  language sql stable security definer
  set search_path to 'public'
as $$
  with me as (
    select auth.uid() as uid,
           (select lower(btrim(u.email)) from auth.users u
             where u.id = auth.uid() and u.email_confirmed_at is not null) as email
  )
  select t.*
    from public.attendees t
   cross join me
    left join public.judging_judge_overrides o on o.event_id = t.event_id and o.attendee_id = t.id
   where t.event_id = p_event_id
     and 'judge' = any (t.roles)
     -- A token issued to an OAuth client (the MCP server) never acts as a judge.
     and (auth.jwt() ->> 'client_id') is null
     and (t.user_id = me.uid or lower(btrim(t.email)) = me.email or o.alt_email = me.email)
   order by case when t.user_id = me.uid then 0 when lower(btrim(t.email)) = me.email then 1 else 2 end,
            t.created_at, t.id
   limit 1
$$;

create or replace function public.judging_settings_json(p_event_id uuid) returns jsonb
  language sql stable security definer
  set search_path to 'public'
as $$
  select jsonb_build_object(
           'starts_at', s.starts_at,
           'ends_at', s.ends_at,
           'grace_seconds', coalesce(s.grace_seconds, 600),
           'timer_seconds', coalesce(s.timer_seconds, 300),
           'pitch_seconds', least(coalesce(s.pitch_seconds, 120), coalesce(s.timer_seconds, 300)),
           'judges_per_project', coalesce(s.judges_per_project, 3),
           'anchors_per_track', coalesce(s.anchors_per_track, 0),
           'max_projects_per_judge', s.max_projects_per_judge,
           'rubrics', coalesce(s.rubrics, '{}'::jsonb),
           'room', s.room,
           'updated_at', s.updated_at,
           'updated_by', s.updated_by)
    from (select 1) one
    left join public.judging_settings s on s.event_id = p_event_id
$$;

-- A whole number from p_min to p_max at p ->> p_key. Takes "90" as well as 90:
-- form inputs send strings.
create or replace function public.judging_setting_int(p jsonb, p_key text, p_min integer, p_max integer, p_nullable boolean)
  returns integer
  language plpgsql immutable
  set search_path to 'public'
as $$
declare
  v_text text := btrim(p ->> p_key);
begin
  if v_text is null or v_text = '' then
    if p_nullable then
      return null;
    end if;
    raise exception '% is required.', p_key;
  end if;
  if v_text !~ '^[0-9]{1,9}$' then
    raise exception '% must be a whole number from % to %.', p_key, p_min, p_max;
  end if;
  if v_text::bigint < p_min or v_text::bigint > p_max then
    raise exception '% must be a whole number from % to %.', p_key, p_min, p_max;
  end if;
  return v_text::integer;
end $$;

-- A short read on whether a track has enough judges, for the tally.
create or replace function public.judging_capacity_note(p_projects bigint, p_checked_in bigint, p_per_project integer,
                                                        p_anchors integer, p_max integer) returns text
  language sql immutable
  set search_path to 'public'
as $$
  select case
    when p_projects = 0 then null
    when p_checked_in = 0 then 'No checked-in judges'
    when p_checked_in < p_per_project then
      format('Only %s checked-in judge%s; each project needs %s', p_checked_in, case when p_checked_in = 1 then '' else 's' end, p_per_project)
    else format('About %s projects per judge', l.load)
         || case when p_max is not null and l.load > p_max then format(', more than the max of %s', p_max) else '' end
  end
  from (
    -- Every judge gets the anchors; the other projects' slots are shared out.
    select least(p_anchors, p_projects)
           + ceil((p_projects - least(p_anchors, p_projects)) * p_per_project / nullif(p_checked_in, 0)::numeric) as load
  ) l
$$;


-- 3. Judge functions -------------------------------------------------------------------

-- The events the caller can open in the judging app: as an organizer
-- (console) or as a judge. Newest first, for the event switcher.
create or replace function public.judging_my_events() returns jsonb
  language sql stable security definer
  set search_path to 'public'
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'name', e.name, 'code', e.code, 'starts_at', e.starts_at, 'ends_at', e.ends_at,
           'is_staff', x.is_staff, 'is_judge', x.is_judge)
           order by e.starts_at desc nulls last, e.name), '[]'::jsonb)
    from public.events e
   cross join lateral (select public.is_event_staff(e.id) as is_staff,
                              (public.judging_current_judge(e.id)).id is not null as is_judge) x
   where auth.uid() is not null
     and (x.is_staff or x.is_judge)
$$;

-- What one judge of the event sees: judging_me for themselves, judging_me_as
-- for an organizer looking at them. Callers check who's asking.
-- Did an organizer enter this score in the first place (not just correct it)?
-- The first version is the oldest edit, or the row itself when it has none.
create or replace function public.judging_entered_by_organizer(p_score public.judging_scores) returns boolean
  language sql stable security definer
  set search_path to 'public'
as $$
  select coalesce(
    (select e.edited_by is not null from public.judging_score_edits e
      where e.event_id = (p_score).event_id and e.attendee_id = (p_score).attendee_id and e.project_id = (p_score).project_id
      order by e.submit_count limit 1),
    (p_score).edited_by is not null)
$$;

create or replace function public.judging_me_for(p_event_id uuid, p_attendee_id uuid) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
declare
  v_judge    public.attendees%rowtype;
  v_track    text;
  v_settings jsonb;
begin
  select t.* into v_judge from public.attendees t
   where t.id = p_attendee_id and t.event_id = p_event_id and 'judge' = any (t.roles);
  if v_judge.id is null then
    return jsonb_build_object('status', 'not_judge', 'signed_in_as', public.judging_signed_in_as());
  end if;
  select jj.track into v_track from public.judging_judges(p_event_id) jj where jj.attendee_id = v_judge.id;
  v_settings := public.judging_settings_json(p_event_id);

  return jsonb_build_object(
    'status', 'ok',
    'signed_in_as', public.judging_signed_in_as(),
    'now', now(),
    'judge', jsonb_build_object(
      'id', v_judge.id, 'name', v_judge.name, 'code', v_judge.code,
      'track', v_track, 'track_name', public.judging_track_name(p_event_id, v_track),
      'checked_in', v_judge.checked_in_at is not null,
      -- Judges see their list before signing; starting a timer or scoring waits for the waiver.
      'waiver_signed', v_judge.waiver_signed_at is not null),
    'settings', jsonb_build_object(
      'starts_at', v_settings -> 'starts_at', 'ends_at', v_settings -> 'ends_at',
      'grace_seconds', v_settings -> 'grace_seconds', 'timer_seconds', v_settings -> 'timer_seconds',
      'pitch_seconds', v_settings -> 'pitch_seconds', 'room', v_settings -> 'room'),
    'rubric', coalesce(v_settings -> 'rubrics' -> v_track, '{"criteria": []}'::jsonb),
    -- Not deferred by position, then deferred ones in the order they were put off.
    'assignments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'assignment_id', a.id,
               'project', jsonb_build_object(
                 'id', p.id, 'title', p.title, 'track', p.track,
                 'track_name', public.judging_track_name(p.event_id, p.track), 'table_number', p.table_number,
                 'description', p.description, 'devpost_url', p.devpost_url, 'video_url', p.video_url,
                 'repo_url', p.repo_url, 'try_it_url', p.try_it_url, 'challenges', p.challenges, 'summary', p.summary),
               -- Scores are checked against the project's track, so the form uses that rubric.
               'rubric', coalesce(v_settings -> 'rubrics' -> p.track, '{"criteria": []}'::jsonb),
               'position', a.position,
               'is_anchor', a.is_anchor,
               'deferred_at', a.deferred_at,
               'my_score', case when s.id is null then null else jsonb_build_object(
                 'scores', s.scores, 'total', s.total, 'comment', s.comment, 'received_at', s.received_at,
                 'edited_at', s.edited_at,
                 -- Entered by an organizer: it doesn't say where the judge has been.
                 'by_organizer', public.judging_entered_by_organizer(s)) end)
             order by a.deferred_at is not null, a.deferred_at, a.position, public.judging_table_sort(p.table_number), p.title)
        from public.judging_assignments a
        join public.judging_projects p on p.id = a.project_id
        left join public.judging_scores s
          on s.event_id = a.event_id and s.attendee_id = a.attendee_id and s.project_id = a.project_id
       where a.event_id = p_event_id and a.attendee_id = v_judge.id and a.active and p.status = 'active'
    ), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'project_id', ss.project_id, 'started_at', ss.started_at, 'duration_seconds', ss.duration_seconds,
               'mine', ss.attendee_id = v_judge.id, 'by_name', t.name)
             order by ss.started_at)
        from public.judging_sessions ss
        join public.attendees t on t.id = ss.attendee_id
       where ss.event_id = p_event_id
         and ss.ended_at is null
         and ss.started_at + ss.duration_seconds * interval '1 second' > now()
         and exists (select 1 from public.judging_assignments a
                      where a.event_id = p_event_id and a.attendee_id = v_judge.id
                        and a.project_id = ss.project_id and a.active)
    ), '[]'::jsonb));
end $$;

create or replace function public.judging_me(p_event_id uuid) returns jsonb
  language sql stable security definer
  set search_path to 'public'
as $$
  select public.judging_me_for(p_event_id, (public.judging_current_judge(p_event_id)).id)
$$;

-- The track of a project on the judge's list, or null when it isn't on it.
create or replace function public.judging_score_track(p_event_id uuid, p_attendee_id uuid, p_project_id uuid) returns text
  language sql stable security definer
  set search_path to 'public'
as $$
  select p.track
    from public.judging_projects p
    join public.judging_assignments a on a.project_id = p.id
   where p.id = p_project_id and p.event_id = p_event_id and p.status = 'active'
     and a.event_id = p_event_id and a.attendee_id = p_attendee_id and a.active
$$;

-- Checks scores against the track's rubric: { status: 'ok', scores, total }
-- with whole numbers, or { status: 'bad_scores', detail }.
create or replace function public.judging_check_scores(p_event_id uuid, p_track text, p_scores jsonb) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
declare
  v_criteria jsonb;
  v_problem  text;
  v_scores   jsonb;
  v_total    integer;
begin
  select s.rubrics -> p_track -> 'criteria' into v_criteria
    from public.judging_settings s where s.event_id = p_event_id;
  if jsonb_typeof(v_criteria) is distinct from 'array' or jsonb_typeof(v_criteria -> 0) is distinct from 'object' then
    return jsonb_build_object('status', 'bad_scores', 'detail', 'There is no rubric for this track yet.');
  end if;
  if jsonb_typeof(p_scores) is distinct from 'object' then
    return jsonb_build_object('status', 'bad_scores', 'detail', 'Scores must be an object of criterion: score.');
  end if;

  -- Exactly the rubric's criteria, each a whole number from 1 to its max (no zeros: Mohak, 01-01).
  select string_agg(x.problem, '; ') into v_problem
    from (
      select format('%s is not on the rubric', k.key) as problem
        from jsonb_object_keys(p_scores) as k(key)
       where not exists (select 1 from jsonb_array_elements(v_criteria) c(v) where c.v ->> 'key' = k.key)
      union all
      select case
               when coalesce(c.v ->> 'max', '') !~ '^[0-9]{1,4}$' then format('the rubric has no max for %s', c.v ->> 'key')
               when p_scores -> (c.v ->> 'key') is null then format('%s is missing', c.v ->> 'key')
               when jsonb_typeof(p_scores -> (c.v ->> 'key')) <> 'number' then format('%s must be a number', c.v ->> 'key')
               when (p_scores ->> (c.v ->> 'key'))::numeric <> trunc((p_scores ->> (c.v ->> 'key'))::numeric)
                 or (p_scores ->> (c.v ->> 'key'))::numeric < 1
                 or (p_scores ->> (c.v ->> 'key'))::numeric > (c.v ->> 'max')::numeric
                 then format('%s must be a whole number from 1 to %s', c.v ->> 'key', c.v ->> 'max')
             end
        from jsonb_array_elements(v_criteria) c(v)
    ) x
   where x.problem is not null;
  if v_problem is not null then
    return jsonb_build_object('status', 'bad_scores', 'detail', v_problem);
  end if;

  select jsonb_object_agg(c.v ->> 'key', (p_scores ->> (c.v ->> 'key'))::numeric::integer),
         sum((p_scores ->> (c.v ->> 'key'))::numeric)::integer
    into v_scores, v_total
    from jsonb_array_elements(v_criteria) c(v);
  return jsonb_build_object('status', 'ok', 'scores', v_scores, 'total', v_total);
end $$;

create or replace function public.judging_clean_comment(p_comment text) returns text
  language sql immutable
  set search_path to 'public'
as $$
  select left(nullif(btrim(coalesce(p_comment, '')), ''), 4000)
$$;

-- The answer for a judge who already has a score on the project, or null when
-- they don't. The same scores and comment again (an offline retry, a double
-- tap) are ok; anything else is locked, because after the first submit only an
-- organizer changes a score. That also covers a late retry of what the judge
-- sent before an organizer's correction. jsonb compares numbers by value: 4.0 = 4.
create or replace function public.judging_resend_answer(p_event_id uuid, p_attendee_id uuid, p_project_id uuid,
                                                        p_scores jsonb, p_comment text) returns jsonb
  language sql volatile security definer
  set search_path to 'public'
as $$
  select case when s.scores = p_scores and s.comment is not distinct from public.judging_clean_comment(p_comment)
              then jsonb_build_object('status', 'ok', 'total', s.total, 'received_at', s.received_at)
              else jsonb_build_object('status', 'locked', 'detail', 'Already submitted. Ask an organizer to change it.') end
    from public.judging_scores s
   where s.event_id = p_event_id and s.attendee_id = p_attendee_id and s.project_id = p_project_id
$$;

create or replace function public.judging_submit_score(p_event_id uuid, p_project_id uuid, p_scores jsonb, p_comment text,
                                                       p_client_submitted_at timestamptz) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_judge    public.attendees%rowtype := public.judging_current_judge(p_event_id);
  v_set      public.judging_settings%rowtype;
  v_track    text;
  v_answer   jsonb;
  v_checked  jsonb;
  v_received timestamptz;
  v_close    timestamptz;
begin
  if v_judge.id is null then
    return jsonb_build_object('status', 'not_judge', 'signed_in_as', public.judging_signed_in_as());
  end if;
  -- Already scored: settled before the window and the check-in, which are about new scores.
  v_answer := public.judging_resend_answer(p_event_id, v_judge.id, p_project_id, p_scores, p_comment);
  if v_answer is not null then
    return v_answer;
  end if;
  if v_judge.checked_in_at is null then
    return jsonb_build_object('status', 'not_checked_in', 'detail', 'Check in at the front desk first.');
  end if;
  if v_judge.waiver_signed_at is null then
    return jsonb_build_object('status', 'waiver_required', 'detail', 'Sign your waiver in the portal before you judge.');
  end if;

  v_track := public.judging_score_track(p_event_id, v_judge.id, p_project_id);
  if v_track is null then
    return jsonb_build_object('status', 'not_assigned', 'detail', 'This project isn''t on your list.');
  end if;

  -- No settings row: the window is open and the defaults apply.
  select * into v_set from public.judging_settings s where s.event_id = p_event_id;
  if v_set.starts_at is not null and now() < v_set.starts_at then
    return jsonb_build_object('status', 'not_open', 'detail', 'Judging hasn''t started yet.');
  end if;
  -- Scores are taken until ends_at + grace_seconds: the end time
  -- is a warning, not a cut-off. After that, a phone that was offline catches up:
  -- a score tapped before the late window closed (client_submitted_at) still
  -- counts if it arrives within 30 minutes of the close.
  if v_set.ends_at is not null then
    v_close := v_set.ends_at + coalesce(v_set.grace_seconds, 600) * interval '1 second';
    if now() > v_close
       and not (p_client_submitted_at is not null and p_client_submitted_at <= v_close
                and now() <= v_close + interval '30 minutes') then
      return jsonb_build_object('status', 'closed', 'detail', 'Judging is closed.');
    end if;
  end if;

  v_checked := public.judging_check_scores(p_event_id, v_track, p_scores);
  if v_checked ->> 'status' <> 'ok' then
    return v_checked;
  end if;

  -- Insert only, never update: if another tab or an organizer got here first,
  -- this waits for them, inserts nothing, and answers like any other resend.
  insert into public.judging_scores as s (event_id, attendee_id, project_id, track, scores, total, comment, client_submitted_at)
  values (p_event_id, v_judge.id, p_project_id, v_track, v_checked -> 'scores', (v_checked ->> 'total')::integer,
          public.judging_clean_comment(p_comment), p_client_submitted_at)
  on conflict (event_id, attendee_id, project_id) do nothing
  returning s.received_at into v_received;
  if v_received is null then
    return public.judging_resend_answer(p_event_id, v_judge.id, p_project_id, p_scores, p_comment);
  end if;

  update public.judging_assignments a
     set deferred_at = null
   where a.event_id = p_event_id and a.attendee_id = v_judge.id and a.project_id = p_project_id
     and a.active and a.deferred_at is not null;

  return jsonb_build_object('status', 'ok', 'total', (v_checked ->> 'total')::integer, 'received_at', v_received);
end $$;

-- A soft lock, like the Firebase timer it replaces: another judge's live timer
-- blocks unless p_force ("Start anyway"), and every timer expires on its own,
-- so a dead phone never keeps a project from being judged. started_at is the
-- server's clock.
create or replace function public.judging_start_timer(p_event_id uuid, p_project_id uuid, p_force boolean default false)
  returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_judge    public.attendees%rowtype := public.judging_current_judge(p_event_id);
  v_cur      public.judging_sessions%rowtype;
  v_duration integer;
  v_started  timestamptz;
  v_ends     timestamptz;
  v_close    timestamptz;
begin
  if v_judge.id is null then
    return jsonb_build_object('status', 'not_judge', 'signed_in_as', public.judging_signed_in_as());
  end if;
  if not exists (select 1 from public.judging_assignments a
                  where a.event_id = p_event_id and a.attendee_id = v_judge.id and a.project_id = p_project_id and a.active) then
    return jsonb_build_object('status', 'not_assigned', 'detail', 'This project isn''t on your list.');
  end if;
  if v_judge.waiver_signed_at is null then
    return jsonb_build_object('status', 'waiver_required', 'detail', 'Sign your waiver in the portal before you judge.');
  end if;
  -- No new pitches once judging has ended, even in the late-submission window
  -- (that's for finishing scores), and not with "Start anyway" either.
  select s.ends_at, s.ends_at + coalesce(s.grace_seconds, 600) * interval '1 second' into v_ends, v_close
    from public.judging_settings s where s.event_id = p_event_id;
  if v_ends is not null and now() > v_ends then
    return jsonb_build_object(
      'status', 'closed',
      'detail', case when now() <= v_close
                     then 'Judging has ended, so no new timers. Scores can still be submitted until the late window closes.'
                     else 'Judging is closed.' end,
      'ends_at', v_ends,
      'scores_until', v_close);
  end if;

  perform pg_advisory_xact_lock(hashtext('judging_timer:' || p_project_id::text));
  select * into v_cur from public.judging_sessions ss where ss.event_id = p_event_id and ss.project_id = p_project_id;
  if v_cur.attendee_id is not null and v_cur.attendee_id <> v_judge.id and v_cur.ended_at is null
     and v_cur.started_at + v_cur.duration_seconds * interval '1 second' > now()
     and not coalesce(p_force, false) then
    return jsonb_build_object(
      'status', 'busy',
      'remaining_seconds', ceil(extract(epoch from v_cur.started_at + v_cur.duration_seconds * interval '1 second' - now()))::integer,
      'by_name', (select t.name from public.attendees t where t.id = v_cur.attendee_id));
  end if;

  select coalesce((select s.timer_seconds from public.judging_settings s where s.event_id = p_event_id), 300) into v_duration;
  insert into public.judging_sessions as ss (event_id, project_id, attendee_id, started_at, duration_seconds, ended_at)
  values (p_event_id, p_project_id, v_judge.id, now(), v_duration, null)
  on conflict (event_id, project_id) do update
     set attendee_id = excluded.attendee_id,
         started_at = excluded.started_at,
         duration_seconds = excluded.duration_seconds,
         ended_at = null
  returning ss.started_at into v_started;

  return jsonb_build_object('status', 'ok', 'started_at', v_started, 'duration_seconds', v_duration);
end $$;

create or replace function public.judging_end_timer(p_event_id uuid, p_project_id uuid) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_judge public.attendees%rowtype := public.judging_current_judge(p_event_id);
begin
  if v_judge.id is null then
    return jsonb_build_object('status', 'not_judge', 'signed_in_as', public.judging_signed_in_as());
  end if;
  -- Only your own timer; someone else's is left running.
  update public.judging_sessions ss
     set ended_at = now()
   where ss.event_id = p_event_id and ss.project_id = p_project_id
     and ss.attendee_id = v_judge.id and ss.ended_at is null;
  return jsonb_build_object('status', 'ok');
end $$;

-- "Not here, come back later": the project moves to the end of the judge's
-- list, unscored. The count stays, so the console can flag repeat misses.
create or replace function public.judging_defer(p_event_id uuid, p_project_id uuid) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_judge public.attendees%rowtype := public.judging_current_judge(p_event_id);
  v_count integer;
begin
  if v_judge.id is null then
    return jsonb_build_object('status', 'not_judge', 'signed_in_as', public.judging_signed_in_as());
  end if;
  update public.judging_assignments a
     set deferred_at = now(),
         deferred_count = a.deferred_count + 1
   where a.event_id = p_event_id and a.attendee_id = v_judge.id and a.project_id = p_project_id and a.active
  returning a.deferred_count into v_count;
  if v_count is null then
    return jsonb_build_object('status', 'not_assigned', 'detail', 'This project isn''t on your list.');
  end if;
  return jsonb_build_object('status', 'ok', 'deferred_count', v_count);
end $$;


-- 4. Organizer functions ------------------------------------------------------------------

-- A judge's app as they see it, for an organizer. Reads only.
create or replace function public.judging_me_as(p_event_id uuid, p_attendee_id uuid) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if not exists (select 1 from public.attendees t
                  where t.id = p_attendee_id and t.event_id = p_event_id and 'judge' = any (t.roles)) then
    raise exception 'That person isn''t a judge at this event.';
  end if;
  return public.judging_me_for(p_event_id, p_attendee_id);
end $$;

-- An organizer enters or corrects a judge's score. Same assignment and rubric
-- checks as the judge's own submit, but no window, check-in or waiver: it's for
-- corrections and testing. The replaced version goes to judging_score_edits.
-- received_at stays when the judge's score arrived, so an edit doesn't show as
-- the judge scoring.
create or replace function public.judging_submit_score_as(p_event_id uuid, p_attendee_id uuid, p_project_id uuid,
                                                          p_scores jsonb, p_comment text) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_track    text;
  v_checked  jsonb;
  v_comment  text := public.judging_clean_comment(p_comment);
  v_old      public.judging_scores%rowtype;
  v_received timestamptz;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if not exists (select 1 from public.attendees t
                  where t.id = p_attendee_id and t.event_id = p_event_id and 'judge' = any (t.roles)) then
    raise exception 'That person isn''t a judge at this event.';
  end if;
  v_track := public.judging_score_track(p_event_id, p_attendee_id, p_project_id);
  if v_track is null then
    return jsonb_build_object('status', 'not_assigned', 'detail', 'This project isn''t on the judge''s list.');
  end if;
  v_checked := public.judging_check_scores(p_event_id, v_track, p_scores);
  if v_checked ->> 'status' <> 'ok' then
    return v_checked;
  end if;

  insert into public.judging_scores as s (event_id, attendee_id, project_id, track, scores, total, comment, edited_by, edited_at)
  values (p_event_id, p_attendee_id, p_project_id, v_track, v_checked -> 'scores', (v_checked ->> 'total')::integer,
          v_comment, auth.uid(), now())
  on conflict (event_id, attendee_id, project_id) do nothing
  returning s.received_at into v_received;

  if v_received is null then
    -- Locked first, so two organizers' edits each keep the version they replaced.
    select * into strict v_old from public.judging_scores s
     where s.event_id = p_event_id and s.attendee_id = p_attendee_id and s.project_id = p_project_id
       for update;
    v_received := v_old.received_at;
    -- The same again (a retry) changes nothing and isn't an edit.
    if v_old.scores is distinct from v_checked -> 'scores' or v_old.comment is distinct from v_comment then
      insert into public.judging_score_edits (event_id, attendee_id, project_id, track, scores, total, comment, client_submitted_at,
                                              received_at, submit_count, edited_by, edited_at, replaced_by)
      values (v_old.event_id, v_old.attendee_id, v_old.project_id, v_old.track, v_old.scores, v_old.total, v_old.comment,
              v_old.client_submitted_at, v_old.received_at, v_old.submit_count, v_old.edited_by, v_old.edited_at, auth.uid());
      update public.judging_scores s
         set track = v_track,
             scores = v_checked -> 'scores',
             total = (v_checked ->> 'total')::integer,
             comment = v_comment,
             updated_at = now(),
             submit_count = s.submit_count + 1,
             edited_by = auth.uid(),
             edited_at = now()
       where s.id = v_old.id;
    end if;
  end if;

  update public.judging_assignments a
     set deferred_at = null
   where a.event_id = p_event_id and a.attendee_id = p_attendee_id and a.project_id = p_project_id
     and a.active and a.deferred_at is not null;

  return jsonb_build_object('status', 'ok', 'total', (v_checked ->> 'total')::integer, 'received_at', v_received);
end $$;

-- Polled every 5 s: one statement, each table read once.
create or replace function public.judging_console(p_event_id uuid) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
declare
  v_settings    jsonb;
  v_tracks      jsonb;
  v_keys        text[];
  v_per_project integer;
  v_anchors     integer;
  v_max         integer;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  v_settings := public.judging_settings_json(p_event_id);
  v_tracks := public.judging_tracks(p_event_id);
  v_keys := public.judging_track_keys(p_event_id);
  v_per_project := (v_settings ->> 'judges_per_project')::integer;
  v_anchors := (v_settings ->> 'anchors_per_track')::integer;
  v_max := (v_settings ->> 'max_projects_per_judge')::integer;

  return (
    with judges as (
      select jj.attendee_id, jj.name, jj.email, jj.code, jj.track, jj.track_source, jj.alt_email,
             jj.checked_in_at, jj.waiver_signed_at, jj.left_at
        from public.judging_judges(p_event_id) jj
    ), projects as (
      select p.id, p.title, p.track, p.table_number, p.status, p.summary, p.devpost_url, p.team_size, p.hardware
        from public.judging_projects p
       where p.event_id = p_event_id
    ), live as (
      select a.attendee_id, a.project_id, a.deferred_at
        from public.judging_assignments a
       where a.event_id = p_event_id and a.active
    ), scores as (
      select s.attendee_id, s.project_id, s.total, s.received_at,
             public.judging_entered_by_organizer(s) as by_organizer
        from public.judging_scores s
       where s.event_id = p_event_id
    ), seen as (
      -- Where each judge was last: the table they timed or scored. A project
      -- keeps one timer, so the next judge's timer there replaces this one's.
      select distinct on (v.attendee_id) v.attendee_id, v.project_id, v.at
        from (select s.attendee_id, s.project_id, s.received_at as at from scores s where not s.by_organizer
              union all
              select ss.attendee_id, ss.project_id,
                     least(coalesce(ss.ended_at, ss.started_at + ss.duration_seconds * interval '1 second'), now())
                from public.judging_sessions ss
               where ss.event_id = p_event_id) v
       order by v.attendee_id, v.at desc, v.project_id
    ), live_by_judge as (
      select l.attendee_id, count(*) as assigned, count(*) filter (where l.deferred_at is not null) as deferred
        from live l group by l.attendee_id
    ), scores_by_judge as (
      select s.attendee_id, count(*) as scored, max(s.received_at) filter (where not s.by_organizer) as last_scored_at
        from scores s group by s.attendee_id
    ), live_by_project as (
      select l.project_id, count(*) as assigned, count(*) filter (where l.deferred_at is not null) as deferred
        from live l group by l.project_id
    ), scores_by_project as (
      select s.project_id, count(*) as scored, round(avg(s.total), 2) as mean_total
        from scores s group by s.project_id
    ), tally as (
      select k.track, k.ord,
             (select count(*) from projects p where p.track = k.track and p.status = 'active') as projects,
             (select count(*) from judges j where j.track = k.track) as judges,
             (select count(*) from judges j where j.track = k.track and j.checked_in_at is not null) as checked_in,
             (select count(*) from judges j join live_by_judge lj on lj.attendee_id = j.attendee_id
               where j.track = k.track) as assigned_judges
        from unnest(v_keys) with ordinality as k(track, ord)
    )
    select jsonb_build_object(
      'now', now(),
      'settings', v_settings,
      'tracks', v_tracks,
      'judges', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'attendee_id', j.attendee_id, 'name', j.name, 'email', j.email, 'code', j.code,
                 'track', j.track, 'track_source', j.track_source, 'alt_email', j.alt_email,
                 'checked_in_at', j.checked_in_at, 'waiver_signed_at', j.waiver_signed_at, 'left_at', j.left_at,
                 'assigned', coalesce(lj.assigned, 0), 'scored', coalesce(sj.scored, 0), 'deferred', coalesce(lj.deferred, 0),
                 'last_scored_at', sj.last_scored_at, 'last_project_id', sn.project_id, 'last_seen_at', sn.at)
               order by j.name, j.attendee_id)
          from judges j
          left join live_by_judge lj on lj.attendee_id = j.attendee_id
          left join scores_by_judge sj on sj.attendee_id = j.attendee_id
          left join seen sn on sn.attendee_id = j.attendee_id
      ), '[]'::jsonb),
      'projects', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', p.id, 'title', p.title, 'track', p.track, 'table_number', p.table_number, 'status', p.status,
                 'summary', p.summary, 'devpost_url', p.devpost_url, 'team_size', p.team_size, 'hardware', p.hardware,
                 'assigned', coalesce(lp.assigned, 0), 'scored', coalesce(sp.scored, 0), 'deferred', coalesce(lp.deferred, 0),
                 'mean_total', sp.mean_total)
               order by public.judging_table_sort(p.table_number) nulls last, p.table_number, p.title)
          from projects p
          left join live_by_project lp on lp.project_id = p.id
          left join scores_by_project sp on sp.project_id = p.id
      ), '[]'::jsonb),
      'tally', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'track', t.track, 'projects', t.projects, 'judges', t.judges, 'judges_checked_in', t.checked_in,
                 'assigned_judges', t.assigned_judges, 'needed_slots', t.projects * v_per_project,
                 'capacity_note', public.judging_capacity_note(t.projects, t.checked_in, v_per_project, v_anchors, v_max))
               order by t.ord)
          from tally t
      ), '[]'::jsonb),
      -- A draft's proposal is shown for review; published ones leave it out to keep the poll small.
      'runs', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', r.id, 'kind', r.kind, 'status', r.status, 'created_at', r.created_at,
                 'published_at', r.published_at, 'report', r.report)
                 || case when r.status = 'draft' then jsonb_build_object('proposal', r.proposal) else '{}'::jsonb end
               order by r.created_at desc, r.id)
          from public.judging_runs r
         where r.event_id = p_event_id
      ), '[]'::jsonb),
      'sessions', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'project_id', ss.project_id, 'attendee_id', ss.attendee_id,
                 'started_at', ss.started_at, 'duration_seconds', ss.duration_seconds)
               order by ss.started_at)
          from public.judging_sessions ss
         where ss.event_id = p_event_id
           and ss.ended_at is null
           and ss.started_at + ss.duration_seconds * interval '1 second' > now()
      ), '[]'::jsonb),
      'recent_scores', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'attendee_id', rs.attendee_id, 'project_id', rs.project_id, 'total', rs.total, 'received_at', rs.received_at)
               order by rs.received_at desc)
          from (select s.attendee_id, s.project_id, s.total, s.received_at
                  from scores s order by s.received_at desc limit 20) rs
      ), '[]'::jsonb))
  );
end $$;

-- Saves only the keys it knows; a key that's left out keeps its value, and
-- null clears starts_at, ends_at or max_projects_per_judge. The track list
-- isn't one of them: the import adds tracks.
-- A rubric's criteria as sorted [key, max] pairs: what scores depend on.
create or replace function public.judging_rubric_shape(p_rubric jsonb) returns jsonb
  language sql immutable
  set search_path to 'public'
as $$
  select coalesce(jsonb_agg(jsonb_build_array(c.v ->> 'key', btrim(c.v ->> 'max')) order by c.v ->> 'key'), '[]'::jsonb)
    from jsonb_array_elements(case when jsonb_typeof(p_rubric -> 'criteria') = 'array'
                                   then p_rubric -> 'criteria' else '[]'::jsonb end) c(v)
$$;

create or replace function public.judging_save_settings(p_event_id uuid, p_settings jsonb) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_keys      text[];
  v_merged    jsonb;
  v_starts    timestamptz;
  v_ends      timestamptz;
  v_rubrics   jsonb;
  v_track     text;
  v_rubric    jsonb;
  v_grace     integer;
  v_timer     integer;
  v_per       integer;
  v_anchors   integer;
  v_max       integer;
  v_pitch     integer;
  v_old       jsonb;
  v_locked    text;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if jsonb_typeof(p_settings) is distinct from 'object' then
    raise exception 'Settings must be an object.';
  end if;
  -- An import adding a track writes its rubric: wait for it, so this save
  -- doesn't put back the rubrics from before.
  perform pg_advisory_xact_lock(hashtext('judging_import:' || p_event_id::text));

  v_old := public.judging_settings_json(p_event_id);
  v_merged := v_old || coalesce((
         select jsonb_object_agg(e.key, e.value) from jsonb_each(p_settings) e
          where e.key in ('starts_at', 'ends_at', 'grace_seconds', 'timer_seconds', 'pitch_seconds', 'judges_per_project',
                          'anchors_per_track', 'max_projects_per_judge', 'rubrics')), '{}'::jsonb);

  v_starts := nullif(btrim(v_merged ->> 'starts_at'), '')::timestamptz;
  v_ends := nullif(btrim(v_merged ->> 'ends_at'), '')::timestamptz;
  if v_starts is not null and v_ends is not null and v_ends <= v_starts then
    raise exception 'The end must be after the start.';
  end if;
  v_grace := public.judging_setting_int(v_merged, 'grace_seconds', 0, 3600, false);
  v_timer := public.judging_setting_int(v_merged, 'timer_seconds', 1, 7200, false);
  v_per := public.judging_setting_int(v_merged, 'judges_per_project', 1, 50, false);
  v_anchors := public.judging_setting_int(v_merged, 'anchors_per_track', 0, 50, false);
  v_max := public.judging_setting_int(v_merged, 'max_projects_per_judge', 1, 1000, true);
  v_pitch := public.judging_setting_int(v_merged, 'pitch_seconds', 0, 7200, false);
  -- A shorter timer takes the pitch part down with it; asking for both at once can't.
  if v_pitch > v_timer and p_settings ? 'pitch_seconds' then
    raise exception 'The pitch part (% s) can''t be longer than the pitch timer (% s).', v_pitch, v_timer;
  end if;
  v_pitch := least(v_pitch, v_timer);

  -- Scores are checked against these, so a broken rubric would refuse every score.
  v_rubrics := coalesce(nullif(v_merged -> 'rubrics', 'null'::jsonb), '{}'::jsonb);
  if jsonb_typeof(v_rubrics) <> 'object' then
    raise exception 'Rubrics must be an object of track: { criteria }.';
  end if;
  v_keys := public.judging_track_keys(p_event_id);
  for v_track, v_rubric in select e.key, e.value from jsonb_each(v_rubrics) e loop
    if not (v_track = any (v_keys)) then
      raise exception 'Unknown track in the rubrics: %', v_track;
    end if;
    if jsonb_typeof(v_rubric -> 'criteria') is distinct from 'array' then
      raise exception 'The % rubric needs a list of criteria.', v_track;
    end if;
    if jsonb_array_length(v_rubric -> 'criteria') = 0
       or exists (select 1 from jsonb_array_elements(v_rubric -> 'criteria') c(v)
                   where jsonb_typeof(c.v) <> 'object'
                      or coalesce(btrim(c.v ->> 'key'), '') = ''
                      or coalesce(c.v ->> 'max', '') !~ '^[1-9][0-9]{0,3}$')
       or (select count(distinct c.v ->> 'key') <> count(*) from jsonb_array_elements(v_rubric -> 'criteria') c(v)) then
      raise exception 'Each % criterion needs its own key and a max from 1 to 9999.', v_track;
    end if;
  end loop;

  -- Scores are stored per criterion key and checked against max: once a track
  -- has scores, its keys and maxes stay. Names and descriptions can change.
  select string_agg(public.judging_track_name(p_event_id, t.track), ', ' order by t.track) into v_locked
    from (select distinct sc.track from public.judging_scores sc where sc.event_id = p_event_id) t
   where public.judging_rubric_shape(v_old -> 'rubrics' -> t.track) is distinct from public.judging_rubric_shape(v_rubrics -> t.track);
  if v_locked is not null then
    raise exception 'Already scored, so criteria keys and max points can''t change: %. Names and descriptions can.', v_locked;
  end if;

  insert into public.judging_settings as s (event_id, starts_at, ends_at, grace_seconds, timer_seconds, pitch_seconds,
                                            judges_per_project, anchors_per_track, max_projects_per_judge, rubrics,
                                            updated_at, updated_by)
  values (p_event_id, v_starts, v_ends, v_grace, v_timer, v_pitch, v_per, v_anchors, v_max, v_rubrics, now(), auth.uid())
  on conflict (event_id) do update
     set starts_at = excluded.starts_at,
         ends_at = excluded.ends_at,
         grace_seconds = excluded.grace_seconds,
         timer_seconds = excluded.timer_seconds,
         pitch_seconds = excluded.pitch_seconds,
         judges_per_project = excluded.judges_per_project,
         anchors_per_track = excluded.anchors_per_track,
         max_projects_per_judge = excluded.max_projects_per_judge,
         rubrics = excluded.rubrics,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by;

  return public.judging_settings_json(p_event_id);
end $$;

-- Writes the seating plan: each active project's table spot ("23A"), all at
-- once. Every active project must be in the plan, each spot used once, so a
-- half-applied or stale plan can't leave two teams at one spot. p_room, when
-- given, is the room the plan was made for: { rows, per_half_row, seats }.
drop function if exists public.judging_set_tables(uuid, jsonb);
create or replace function public.judging_set_tables(p_event_id uuid, p_tables jsonb, p_room jsonb default null) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_problem text;
  v_count   integer;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if jsonb_typeof(p_tables) is distinct from 'array' or jsonb_array_length(p_tables) = 0 then
    raise exception 'The plan must be a list of { project_id, table_number }.';
  end if;
  if p_room is not null and (jsonb_typeof(p_room) <> 'object'
       or coalesce(p_room ->> 'rows', '') !~ '^[0-9]{1,2}$' or (p_room ->> 'rows')::int not between 1 and 40
       or coalesce(p_room ->> 'per_half_row', '') !~ '^[0-9]{1,2}$' or (p_room ->> 'per_half_row')::int not between 1 and 12
       or coalesce(p_room ->> 'seats', '6') !~ '^[0-9]{1,2}$' or coalesce(p_room ->> 'seats', '6')::int not between 1 and 20) then
    raise exception 'The room must be { rows: 1-40, per_half_row: 1-12, seats: 1-20 }.';
  end if;
  -- The import writes projects under this lock; a plan made before it is stale.
  perform pg_advisory_xact_lock(hashtext('judging_import:' || p_event_id::text));

  select string_agg(x.problem, '; ') into v_problem from (
    select 'not a { project_id, table_number }' as problem
      from jsonb_array_elements(p_tables) e(v)
     where jsonb_typeof(e.v) <> 'object'
        or coalesce(e.v ->> 'project_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or char_length(btrim(coalesce(e.v ->> 'table_number', ''))) not between 1 and 20
     having count(*) > 0
    union all
    select 'a project is in the plan twice'
      from jsonb_array_elements(p_tables) e(v) group by e.v ->> 'project_id' having count(*) > 1
    union all
    select 'two teams have spot ' || btrim(e.v ->> 'table_number')
      from jsonb_array_elements(p_tables) e(v) group by btrim(e.v ->> 'table_number') having count(*) > 1
  ) x;
  if v_problem is not null then
    raise exception 'The seating plan has problems: %', v_problem;
  end if;

  select string_agg(coalesce(p.title, e.v ->> 'project_id'), ', ') into v_problem
    from jsonb_array_elements(p_tables) e(v)
    left join public.judging_projects p
      on p.id = (e.v ->> 'project_id')::uuid and p.event_id = p_event_id and p.status = 'active'
   where p.id is null;
  if v_problem is not null then
    raise exception 'Not active projects of this event: %. Import again, then re-run seating.', v_problem;
  end if;
  select string_agg(p.title, ', ' order by p.title) into v_problem
    from public.judging_projects p
   where p.event_id = p_event_id and p.status = 'active'
     and not exists (select 1 from jsonb_array_elements(p_tables) e(v) where (e.v ->> 'project_id')::uuid = p.id);
  if v_problem is not null then
    raise exception 'The plan leaves out: %. Re-run seating.', v_problem;
  end if;

  update public.judging_projects p
     set table_number = btrim(e.v ->> 'table_number')
    from jsonb_array_elements(p_tables) e(v)
   where p.id = (e.v ->> 'project_id')::uuid and p.event_id = p_event_id;
  get diagnostics v_count = row_count;
  if p_room is not null then
    insert into public.judging_settings as s (event_id, room, updated_at, updated_by)
    values (p_event_id, jsonb_build_object('rows', (p_room ->> 'rows')::int, 'per_half_row', (p_room ->> 'per_half_row')::int,
                                           'seats', coalesce((p_room ->> 'seats')::int, 6)), now(), auth.uid())
    on conflict (event_id) do update set room = excluded.room, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  end if;
  return jsonb_build_object('status', 'ok', 'updated', v_count);
end $$;

-- Sets both: a null track or alt email clears that one. For a judge in the
-- wrong track, or one who signs in with another email than they applied with.
-- The track must be on the event's list.
create or replace function public.judging_set_judge_override(p_event_id uuid, p_attendee_id uuid, p_track text, p_alt_email text)
  returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_track text := nullif(btrim(coalesce(p_track, '')), '');
  v_email text := nullif(lower(btrim(coalesce(p_alt_email, ''))), '');
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if not exists (select 1 from public.attendees t
                  where t.id = p_attendee_id and t.event_id = p_event_id and 'judge' = any (t.roles)) then
    raise exception 'That person isn''t a judge at this event.';
  end if;
  if v_track is not null and not (v_track = any (public.judging_track_keys(p_event_id))) then
    raise exception 'Unknown track: %', v_track;
  end if;
  if v_email is not null and (char_length(v_email) > 254 or v_email !~ '^[a-z0-9._+''-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$') then
    raise exception 'That doesn''t look like an email address.';
  end if;
  if v_email is not null and exists (select 1 from public.judging_judge_overrides o
                                      where o.event_id = p_event_id and o.alt_email = v_email and o.attendee_id <> p_attendee_id) then
    raise exception '% is already the sign-in email of another judge.', v_email;
  end if;

  insert into public.judging_judge_overrides as o (event_id, attendee_id, track, alt_email, updated_by, updated_at)
  values (p_event_id, p_attendee_id, v_track, v_email, auth.uid(), now())
  on conflict (event_id, attendee_id) do update
     set track = excluded.track,
         alt_email = excluded.alt_email,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at;
  delete from public.judging_judge_overrides o
   where o.event_id = p_event_id and o.attendee_id = p_attendee_id
     and o.track is null and o.alt_email is null and o.left_at is null;

  return (select jsonb_build_object('attendee_id', jj.attendee_id, 'track', jj.track,
                                    'track_source', jj.track_source, 'alt_email', jj.alt_email)
            from public.judging_judges(p_event_id) jj where jj.attendee_id = p_attendee_id);
end $$;

-- The console's "Left" / "Back": a judge who left gets no new projects from
-- the solver. Their scores and live rows stay as they are.
create or replace function public.judging_set_judge_left(p_event_id uuid, p_attendee_id uuid, p_left boolean) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if not exists (select 1 from public.attendees t
                  where t.id = p_attendee_id and t.event_id = p_event_id and 'judge' = any (t.roles)) then
    raise exception 'That person isn''t a judge at this event.';
  end if;
  insert into public.judging_judge_overrides as o (event_id, attendee_id, left_at, updated_by, updated_at)
  values (p_event_id, p_attendee_id, case when coalesce(p_left, false) then now() end, auth.uid(), now())
  on conflict (event_id, attendee_id) do update
     set left_at = excluded.left_at,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at;
  delete from public.judging_judge_overrides o
   where o.event_id = p_event_id and o.attendee_id = p_attendee_id
     and o.track is null and o.alt_email is null and o.left_at is null;
  return jsonb_build_object('status', 'ok');
end $$;

-- Re-uploading the export adds new projects and never touches existing ones
-- (matched by Devpost URL). Projects without a table number get the next ones
-- after the event's highest, zone by zone in the event's track order, by title
-- within a zone. A row's track key that isn't on the event's list yet goes on
-- the end of it (named by the row's track_name), with a generic rubric to start from.
create or replace function public.judging_import_projects(p_event_id uuid, p_rows jsonb) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_generic  constant jsonb := '{"criteria": [
    {"key": "impact", "name": "Problem & impact", "max": 10, "description": ""},
    {"key": "use_of_data", "name": "Use of data", "max": 10, "description": ""},
    {"key": "technical_execution", "name": "Technical execution", "max": 10, "description": ""},
    {"key": "creativity", "name": "Creativity & originality", "max": 10, "description": ""},
    {"key": "presentation", "name": "Presentation & clarity", "max": 10, "description": ""}]}';
  v_bad_row  bigint;
  v_bad_what text;
  v_tracks   jsonb;
  v_new      jsonb;
  v_keys     text[];
  v_next     integer;
  v_seated   boolean;
  v_inserted jsonb := '[]'::jsonb;
  r          record;
  v_base     text;
  v_slug     text;
  v_n        integer;
  v_table    text;
  v_id       uuid;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Rows must be a list.';
  end if;
  if jsonb_array_length(p_rows) > 2000 then
    raise exception 'At most 2000 rows at a time.';
  end if;

  -- A bad row stops the whole import: half an import is harder to fix.
  select x.ord, coalesce(nullif(btrim(x.v ->> 'title'), ''), 'no title') into v_bad_row, v_bad_what
    from jsonb_array_elements(p_rows) with ordinality as x(v, ord)
   where jsonb_typeof(x.v) <> 'object'
      or coalesce(btrim(x.v ->> 'devpost_url'), '') = ''
      or coalesce(btrim(x.v ->> 'title'), '') = ''
      or jsonb_typeof(x.v -> 'track') is distinct from 'string'
      or (x.v ->> 'track') !~ '^[a-z0-9][a-z0-9_]{0,59}$'
   order by x.ord
   limit 1;
  if v_bad_row is not null then
    raise exception 'Row % (%) needs a Devpost URL, a title and a track (a key of a-z, 0-9 and _).', v_bad_row, v_bad_what;
  end if;

  -- One import per event at a time, so two can't hand out the same numbers
  -- or add tracks over each other.
  perform pg_advisory_xact_lock(hashtext('judging_import:' || p_event_id::text));

  -- New track keys go after the event's tracks in the order the rows first use
  -- them (null = the DH27 five, which are kept), each named by its first
  -- non-blank track_name. Settings are only written when there's a new track.
  v_tracks := public.judging_tracks(p_event_id);
  select coalesce(jsonb_agg(jsonb_build_object('key', n.track, 'name', coalesce(n.name, n.track)) order by n.first), '[]'::jsonb)
    into v_new
    from (select x.v ->> 'track' as track, min(x.ord) as first,
                 (array_agg(nm.name order by x.ord) filter (where nm.name is not null))[1] as name
            from jsonb_array_elements(p_rows) with ordinality as x(v, ord)
           cross join lateral (
             -- One line, 80 characters at most.
             select case when jsonb_typeof(x.v -> 'track_name') = 'string'
                         then nullif(btrim(left(btrim(regexp_replace(x.v ->> 'track_name', '\s+', ' ', 'g')), 80)), '') end as name
           ) nm
           where not exists (select 1 from jsonb_array_elements(v_tracks) t(v) where t.v ->> 'key' = x.v ->> 'track')
           group by x.v ->> 'track') n;
  if jsonb_array_length(v_new) > 0 then
    if jsonb_array_length(v_tracks) + jsonb_array_length(v_new) > 50 then
      raise exception 'An event can have at most 50 tracks; this import would make it %.',
        jsonb_array_length(v_tracks) + jsonb_array_length(v_new);
    end if;
    v_tracks := v_tracks || v_new;
    -- A rubric already there wins over the generic one.
    insert into public.judging_settings as s (event_id, tracks, rubrics, updated_at, updated_by)
    values (p_event_id, v_tracks, (select jsonb_object_agg(t.v ->> 'key', v_generic) from jsonb_array_elements(v_new) t(v)),
            now(), auth.uid())
    on conflict (event_id) do update
       set tracks = excluded.tracks,
           rubrics = excluded.rubrics || s.rubrics,
           updated_at = excluded.updated_at,
           updated_by = excluded.updated_by;
  end if;
  select array_agg(t.v ->> 'key' order by t.ord) into v_keys
    from jsonb_array_elements(v_tracks) with ordinality as t(v, ord);

  select coalesce(max(n.num), 0) + 1 into v_next
    from (select public.judging_table_sort(p.table_number) as num
            from public.judging_projects p where p.event_id = p_event_id
          union all
          select public.judging_table_sort(btrim(x.v ->> 'table_number'))
            from jsonb_array_elements(p_rows) x(v)) n;
  -- Once seating has written spots ("23A"), a plain number would read as a
  -- seated table: a late project gets no table until seating runs again.
  v_seated := exists (select 1 from public.judging_projects p
                       where p.event_id = p_event_id and p.status = 'active' and p.table_number ~ '^[0-9]+[A-Z]$');

  for r in
    with given as (
      select x.ord, x.v,
             regexp_replace(btrim(x.v ->> 'devpost_url'), '/+$', '') as url,
             btrim(x.v ->> 'title') as title,
             x.v ->> 'track' as track
        from jsonb_array_elements(p_rows) with ordinality as x(v, ord)
    ), firsts as (
      select distinct on (g.url) g.ord, g.v, g.url, g.title, g.track
        from given g
       order by g.url, g.ord
    )
    select f.ord, f.v, f.url, f.title, f.track
      from firsts f
     where not exists (select 1 from public.judging_projects p where p.event_id = p_event_id and p.devpost_url = f.url)
     order by array_position(v_keys, f.track), lower(f.title), f.title, f.ord
  loop
    v_base := btrim(left(coalesce(nullif(btrim(regexp_replace(lower(r.title), '[^a-z0-9]+', '-', 'g'), '-'), ''), 'project'), 60), '-');
    v_slug := v_base;
    v_n := 1;
    while exists (select 1 from public.judging_projects p where p.event_id = p_event_id and p.slug = v_slug) loop
      v_n := v_n + 1;
      v_slug := v_base || '-' || v_n;
    end loop;

    v_table := nullif(btrim(r.v ->> 'table_number'), '');
    if v_table is null and not v_seated then
      v_table := v_next::text;
      v_next := v_next + 1;
    end if;

    insert into public.judging_projects (event_id, devpost_url, slug, title, track, table_number, description,
                                         video_url, repo_url, try_it_url, challenges, team_size, hardware, submitted_at)
    values (p_event_id, r.url, v_slug, r.title, r.track, v_table,
            nullif(btrim(r.v ->> 'description'), ''),
            nullif(btrim(r.v ->> 'video_url'), ''),
            nullif(btrim(r.v ->> 'repo_url'), ''),
            nullif(btrim(r.v ->> 'try_it_url'), ''),
            case when jsonb_typeof(r.v -> 'challenges') = 'array'
                 then array(select btrim(c.c) from jsonb_array_elements_text(r.v -> 'challenges') c(c) where btrim(c.c) <> '')
                 else '{}'::text[] end,
            case when btrim(r.v ->> 'team_size') ~ '^[0-9]{1,2}$' then nullif(btrim(r.v ->> 'team_size')::integer, 0) end,
            case lower(btrim(r.v ->> 'hardware')) when 'true' then true when 'false' then false end,
            nullif(btrim(r.v ->> 'submitted_at'), '')::timestamptz)
    returning id into v_id;

    v_inserted := v_inserted || jsonb_build_array(jsonb_build_object('id', v_id, 'title', r.title, 'track', r.track, 'table_number', v_table));
  end loop;

  return jsonb_build_object('inserted', v_inserted,
                            'skipped_existing', jsonb_array_length(p_rows) - jsonb_array_length(v_inserted));
end $$;

-- What the solver needs: checked-in judges with a track who haven't left,
-- active projects, and the live assignments (fill and reassign build on them).
create or replace function public.judging_solver_input(p_event_id uuid) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  return jsonb_build_object(
    'settings', public.judging_settings_json(p_event_id),
    'judges', coalesce((
      select jsonb_agg(jsonb_build_object('attendee_id', jj.attendee_id, 'name', jj.name, 'track', jj.track)
                       order by jj.name, jj.attendee_id)
        from public.judging_judges(p_event_id) jj
       where jj.checked_in_at is not null and jj.track is not null and jj.left_at is null
    ), '[]'::jsonb),
    'projects', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'title', p.title, 'track', p.track, 'table_number', p.table_number)
                       order by public.judging_table_sort(p.table_number) nulls last, p.table_number, p.title)
        from public.judging_projects p
       where p.event_id = p_event_id and p.status = 'active'
    ), '[]'::jsonb),
    'live', coalesce((
      select jsonb_agg(jsonb_build_object(
               'assignment_id', a.id, 'attendee_id', a.attendee_id, 'project_id', a.project_id,
               'is_anchor', a.is_anchor, 'position', a.position,
               'scored', exists (select 1 from public.judging_scores s
                                  where s.event_id = a.event_id and s.attendee_id = a.attendee_id and s.project_id = a.project_id))
             order by a.attendee_id, a.position)
        from public.judging_assignments a
       where a.event_id = p_event_id and a.active
    ), '[]'::jsonb));
end $$;

-- proposal = { add: [{attendee_id, project_id, is_anchor, position}], deactivate: [assignment_id] }.
-- Returns the new draft's id.
create or replace function public.judging_save_run(p_event_id uuid, p_kind text, p_config jsonb, p_report jsonb, p_proposal jsonb)
  returns uuid
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_uuid       constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_add        jsonb := coalesce(nullif(p_proposal -> 'add', 'null'::jsonb), '[]'::jsonb);
  v_deactivate jsonb := coalesce(nullif(p_proposal -> 'deactivate', 'null'::jsonb), '[]'::jsonb);
  v_id         uuid;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if p_kind is null or p_kind not in ('initial', 'fill', 'reassign') then
    raise exception 'Unknown run kind: %', p_kind;
  end if;
  if p_proposal is not null and jsonb_typeof(p_proposal) <> 'object' then
    raise exception 'The proposal must be an object.';
  end if;
  if jsonb_typeof(v_add) <> 'array' or jsonb_typeof(v_deactivate) <> 'array' then
    raise exception 'The proposal''s add and deactivate must be lists.';
  end if;
  if jsonb_array_length(v_add) + jsonb_array_length(v_deactivate) > 10000 then
    raise exception 'The proposal is too big.';
  end if;
  if exists (select 1 from jsonb_array_elements(v_add) x(v)
              where jsonb_typeof(x.v) <> 'object'
                 or coalesce(x.v ->> 'attendee_id', '') !~ v_uuid
                 or coalesce(x.v ->> 'project_id', '') !~ v_uuid
                 or coalesce(jsonb_typeof(x.v -> 'is_anchor'), 'null') not in ('boolean', 'null')
                 or coalesce(x.v ->> 'position', '0') !~ '^-?[0-9]{1,9}$') then
    raise exception 'Each row to add needs an attendee_id and a project_id (ids), is_anchor true/false and a whole-number position.';
  end if;
  if exists (select 1 from jsonb_array_elements(v_deactivate) x(v)
              where jsonb_typeof(x.v) <> 'string' or (x.v #>> '{}') !~ v_uuid) then
    raise exception 'Each row to deactivate must be an assignment id.';
  end if;

  insert into public.judging_runs (event_id, kind, config, report, proposal, created_by)
  values (p_event_id, p_kind, coalesce(p_config, '{}'::jsonb), coalesce(p_report, '{}'::jsonb),
          jsonb_build_object('add', v_add, 'deactivate', v_deactivate), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- Published assignments never move once judging starts: an initial run
-- replaces everything only while there are no scores; fill and reassign only
-- add rows and turn off unscored ones. Added rows go after each judge's last
-- live position, in the order the run gives.
create or replace function public.judging_publish_run(p_event_id uuid, p_run_id uuid) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_run         public.judging_runs%rowtype;
  v_deactivated integer := 0;
  v_n           integer;
  v_added       integer;
  v_left        uuid;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  perform pg_advisory_xact_lock(hashtext('judging_publish:' || p_event_id::text));

  select * into v_run from public.judging_runs r where r.id = p_run_id and r.event_id = p_event_id for update;
  if v_run.id is null then
    raise exception 'Run not found';
  end if;
  if v_run.status <> 'draft' then
    raise exception 'Only a draft run can be published; this one is %.', v_run.status;
  end if;
  if exists (select 1 from jsonb_array_elements(v_run.proposal -> 'add') x(v)
              where not exists (select 1 from public.attendees t
                                 where t.id = (x.v ->> 'attendee_id')::uuid and t.event_id = p_event_id and 'judge' = any (t.roles))
                 or not exists (select 1 from public.judging_projects p
                                 where p.id = (x.v ->> 'project_id')::uuid and p.event_id = p_event_id)) then
    raise exception 'The run lists a judge or project that isn''t in this event.';
  end if;

  if v_run.kind = 'initial' then
    -- Any score at all means judging has started, whichever run made the row.
    if exists (select 1 from public.judging_scores s where s.event_id = p_event_id) then
      raise exception 'Judging has started';
    end if;
    update public.judging_assignments a set active = false where a.event_id = p_event_id and a.active;
    get diagnostics v_deactivated = row_count;
    update public.judging_runs r set status = 'discarded'
     where r.event_id = p_event_id and r.id <> p_run_id and r.status in ('draft', 'published');
  end if;

  update public.judging_assignments a
     set active = false
   where a.event_id = p_event_id and a.active
     and a.id in (select (x.v #>> '{}')::uuid from jsonb_array_elements(v_run.proposal -> 'deactivate') x(v))
     and not exists (select 1 from public.judging_scores s
                      where s.event_id = a.event_id and s.attendee_id = a.attendee_id and s.project_id = a.project_id);
  get diagnostics v_n = row_count;
  v_deactivated := v_deactivated + v_n;

  insert into public.judging_assignments (event_id, run_id, attendee_id, project_id, is_anchor, position)
  select p_event_id, v_run.id, n.attendee_id, n.project_id, n.is_anchor,
         coalesce(m.last_position, 0) + (row_number() over (partition by n.attendee_id order by n.pos nulls last, n.ord))::integer
    from (
      select distinct on ((x.v ->> 'attendee_id')::uuid, (x.v ->> 'project_id')::uuid)
             (x.v ->> 'attendee_id')::uuid as attendee_id,
             (x.v ->> 'project_id')::uuid as project_id,
             coalesce((x.v ->> 'is_anchor')::boolean, false) as is_anchor,
             (x.v ->> 'position')::integer as pos,
             x.ord
        from jsonb_array_elements(v_run.proposal -> 'add') with ordinality as x(v, ord)
       order by (x.v ->> 'attendee_id')::uuid, (x.v ->> 'project_id')::uuid, x.ord
    ) n
    left join lateral (
      select max(a.position) as last_position
        from public.judging_assignments a
       where a.event_id = p_event_id and a.attendee_id = n.attendee_id and a.active
    ) m on true
   where not exists (select 1 from public.judging_assignments a
                      where a.event_id = p_event_id and a.attendee_id = n.attendee_id
                        and a.project_id = n.project_id and a.active);
  get diagnostics v_added = row_count;

  -- A reassign moves a judge's work off them because they left: mark it, so
  -- later fill runs don't hand them new projects.
  if v_run.kind = 'reassign'
     and coalesce(v_run.config ->> 'attendee_id', '') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    v_left := (v_run.config ->> 'attendee_id')::uuid;
    insert into public.judging_judge_overrides as o (event_id, attendee_id, left_at, updated_by, updated_at)
    select p_event_id, t.id, now(), auth.uid(), now()
      from public.attendees t
     where t.id = v_left and t.event_id = p_event_id and 'judge' = any (t.roles)
    on conflict (event_id, attendee_id) do update
       set left_at = excluded.left_at,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at;
  end if;

  update public.judging_runs r
     set status = 'published', published_by = auth.uid(), published_at = now()
   where r.id = v_run.id;

  return jsonb_build_object('added', v_added, 'deactivated', v_deactivated);
end $$;

create or replace function public.judging_discard_run(p_event_id uuid, p_run_id uuid) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  update public.judging_runs r set status = 'discarded'
   where r.id = p_run_id and r.event_id = p_event_id and r.status = 'draft';
  if not found then
    raise exception 'Only a draft run can be discarded.';
  end if;
  return jsonb_build_object('id', p_run_id, 'status', 'discarded');
end $$;

-- Raw averages, in the event's track order. Normalization runs elsewhere and
-- reads judging_scores itself.
create or replace function public.judging_results(p_event_id uuid) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
declare
  v_keys text[];
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  v_keys := public.judging_track_keys(p_event_id);
  return jsonb_build_object(
    'projects', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'title', p.title, 'track', p.track, 'table_number', p.table_number, 'summary', p.summary,
               'n', coalesce(sc.n, 0), 'mean_total', sc.mean_total, 'min_total', sc.min_total, 'max_total', sc.max_total)
             order by array_position(v_keys, p.track), sc.mean_total desc nulls last,
                      public.judging_table_sort(p.table_number), p.title)
        from public.judging_projects p
        left join (
          select s.project_id, count(*) as n, round(avg(s.total), 2) as mean_total,
                 min(s.total) as min_total, max(s.total) as max_total
            from public.judging_scores s
           where s.event_id = p_event_id
           group by s.project_id
        ) sc on sc.project_id = p.id
       where p.event_id = p_event_id and p.status = 'active'
    ), '[]'::jsonb),
    'judges', coalesce((
      select jsonb_agg(jsonb_build_object(
               'attendee_id', jj.attendee_id, 'name', jj.name, 'track', jj.track, 'n', sc.n, 'mean_total', sc.mean_total)
             order by array_position(v_keys, jj.track) nulls last, jj.name)
        from public.judging_judges(p_event_id) jj
        join (
          select s.attendee_id, count(*) as n, round(avg(s.total), 2) as mean_total
            from public.judging_scores s
           where s.event_id = p_event_id
           group by s.attendee_id
        ) sc on sc.attendee_id = jj.attendee_id
    ), '[]'::jsonb));
end $$;

create or replace function public.judging_projects_needing_summary(p_event_id uuid) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', p.id, 'title', p.title, 'track', p.track, 'description', p.description)
                     order by p.sort, p.table_number, p.title)
      from (select q.id, q.title, q.track, q.description, q.table_number, public.judging_table_sort(q.table_number) as sort
              from public.judging_projects q
             where q.event_id = p_event_id and q.status = 'active' and q.summary is null
             order by public.judging_table_sort(q.table_number) nulls last, q.table_number, q.title
             limit 200) p
  ), '[]'::jsonb);
end $$;

-- Summaries are one line for a phone screen: whitespace collapsed, 120 characters at most.
create or replace function public.judging_set_summaries(p_event_id uuid, p_rows jsonb) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_updated integer;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Rows must be a list.';
  end if;
  update public.judging_projects p
     set summary = btrim(left(r.summary, 120))
    from (
      select distinct on (lower(x.v ->> 'id')) (x.v ->> 'id')::uuid as id,
             btrim(regexp_replace(x.v ->> 'summary', '\s+', ' ', 'g')) as summary
        from jsonb_array_elements(p_rows) x(v)
       where x.v ->> 'id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
         and btrim(coalesce(x.v ->> 'summary', '')) <> ''
       order by lower(x.v ->> 'id')
    ) r
   where p.id = r.id and p.event_id = p_event_id;
  get diagnostics v_updated = row_count;
  return jsonb_build_object('updated', v_updated);
end $$;


-- 5. Who can call what -----------------------------------------------------------------

revoke all on function public.judging_default_tracks() from public, anon, authenticated;
revoke all on function public.judging_tracks_ok(jsonb) from public, anon, authenticated;
revoke all on function public.judging_tracks(uuid) from public, anon, authenticated;
revoke all on function public.judging_track_keys(uuid) from public, anon, authenticated;
revoke all on function public.judging_track_name(uuid, text) from public, anon, authenticated;
-- The tracks check runs as whoever writes the row: the staging seed writes settings as service_role.
grant execute on function public.judging_tracks_ok(jsonb) to service_role;
revoke all on function public.judging_table_sort(text) from public, anon, authenticated;
revoke all on function public.judging_signed_in_as() from public, anon, authenticated;
revoke all on function public.judging_judges(uuid) from public, anon, authenticated;
revoke all on function public.judging_current_judge(uuid) from public, anon, authenticated;
revoke all on function public.judging_settings_json(uuid) from public, anon, authenticated;
revoke all on function public.judging_setting_int(jsonb, text, integer, integer, boolean) from public, anon, authenticated;
revoke all on function public.judging_capacity_note(bigint, bigint, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.judging_me_for(uuid, uuid) from public, anon, authenticated;
revoke all on function public.judging_score_track(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.judging_check_scores(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.judging_clean_comment(text) from public, anon, authenticated;
revoke all on function public.judging_resend_answer(uuid, uuid, uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.judging_entered_by_organizer(public.judging_scores) from public, anon, authenticated;

revoke all on function public.judging_me(uuid) from public, anon;
revoke all on function public.judging_me_as(uuid, uuid) from public, anon;
revoke all on function public.judging_submit_score_as(uuid, uuid, uuid, jsonb, text) from public, anon;
revoke all on function public.judging_my_events() from public, anon;
revoke all on function public.judging_set_tables(uuid, jsonb, jsonb) from public, anon;
revoke all on function public.judging_rubric_shape(jsonb) from public, anon, authenticated;
revoke all on function public.judging_submit_score(uuid, uuid, jsonb, text, timestamptz) from public, anon;
revoke all on function public.judging_start_timer(uuid, uuid, boolean) from public, anon;
revoke all on function public.judging_end_timer(uuid, uuid) from public, anon;
revoke all on function public.judging_defer(uuid, uuid) from public, anon;
revoke all on function public.judging_console(uuid) from public, anon;
revoke all on function public.judging_save_settings(uuid, jsonb) from public, anon;
revoke all on function public.judging_set_judge_override(uuid, uuid, text, text) from public, anon;
revoke all on function public.judging_set_judge_left(uuid, uuid, boolean) from public, anon;
revoke all on function public.judging_import_projects(uuid, jsonb) from public, anon;
revoke all on function public.judging_solver_input(uuid) from public, anon;
revoke all on function public.judging_save_run(uuid, text, jsonb, jsonb, jsonb) from public, anon;
revoke all on function public.judging_publish_run(uuid, uuid) from public, anon;
revoke all on function public.judging_discard_run(uuid, uuid) from public, anon;
revoke all on function public.judging_results(uuid) from public, anon;
revoke all on function public.judging_projects_needing_summary(uuid) from public, anon;
revoke all on function public.judging_set_summaries(uuid, jsonb) from public, anon;

grant execute on function public.judging_me(uuid) to authenticated, service_role;
grant execute on function public.judging_me_as(uuid, uuid) to authenticated, service_role;
grant execute on function public.judging_submit_score_as(uuid, uuid, uuid, jsonb, text) to authenticated, service_role;
grant execute on function public.judging_my_events() to authenticated, service_role;
grant execute on function public.judging_set_tables(uuid, jsonb, jsonb) to authenticated, service_role;
grant execute on function public.judging_rubric_shape(jsonb) to service_role;
grant execute on function public.judging_submit_score(uuid, uuid, jsonb, text, timestamptz) to authenticated, service_role;
grant execute on function public.judging_start_timer(uuid, uuid, boolean) to authenticated, service_role;
grant execute on function public.judging_end_timer(uuid, uuid) to authenticated, service_role;
grant execute on function public.judging_defer(uuid, uuid) to authenticated, service_role;
grant execute on function public.judging_console(uuid) to authenticated, service_role;
grant execute on function public.judging_save_settings(uuid, jsonb) to authenticated, service_role;
grant execute on function public.judging_set_judge_override(uuid, uuid, text, text) to authenticated, service_role;
grant execute on function public.judging_set_judge_left(uuid, uuid, boolean) to authenticated, service_role;
grant execute on function public.judging_import_projects(uuid, jsonb) to authenticated, service_role;
grant execute on function public.judging_solver_input(uuid) to authenticated, service_role;
grant execute on function public.judging_save_run(uuid, text, jsonb, jsonb, jsonb) to authenticated, service_role;
grant execute on function public.judging_publish_run(uuid, uuid) to authenticated, service_role;
grant execute on function public.judging_discard_run(uuid, uuid) to authenticated, service_role;
grant execute on function public.judging_results(uuid) to authenticated, service_role;
grant execute on function public.judging_projects_needing_summary(uuid) to authenticated, service_role;
grant execute on function public.judging_set_summaries(uuid, jsonb) to authenticated, service_role;
