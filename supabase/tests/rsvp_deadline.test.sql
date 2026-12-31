-- A hacker's own RSVP deadline: applications.rsvp_deadline, set_rsvp_deadline,
-- and set_attendance honouring it (migration *_rsvp_deadline_override.sql).
-- Run with supabase/tests/run.sh.
\set ON_ERROR_STOP on

-- Runs one statement as a request with these JWT claims and API role.
-- Returns 'ok' or 'SQLSTATE: message'.
create function pg_temp.as_claims(p_claims jsonb, p_role text, p_sql text) returns text language plpgsql as $$
declare v text := 'ok';
begin
  perform set_config('request.jwt.claims', (p_claims || jsonb_build_object('role', p_role))::text, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function pg_temp.as_req(p_sub uuid, p_role text, p_sql text) returns text language sql as $$
  select pg_temp.as_claims(jsonb_build_object('sub', p_sub), p_role, p_sql) $$;
-- Same, returning the statement's single value as text.
create function pg_temp.val_claims(p_claims jsonb, p_role text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', (p_claims || jsonb_build_object('role', p_role))::text, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql into v;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function pg_temp.val_as(p_sub uuid, p_role text, p_sql text) returns text language sql as $$
  select pg_temp.val_claims(jsonb_build_object('sub', p_sub), p_role, p_sql) $$;
create function pg_temp.expect(label text, got text, want text) returns void language plpgsql as $$
begin
  if got like want then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %: got [%], want [%]', label, got, want; end if;
end $$;

\set ev '00000000-0000-0000-0000-00000000d001'
\set other '00000000-0000-0000-0000-00000000d002'
\set org '''77777777-0000-0000-0000-000000000001'''
\set late '''77777777-0000-0000-0000-000000000002'''
\set usual '''77777777-0000-0000-0000-000000000003'''
\set mentor '''77777777-0000-0000-0000-000000000004'''
\set orgother '''77777777-0000-0000-0000-000000000005'''
\set sneaky '''77777777-0000-0000-0000-000000000006'''

insert into public.events (id, name, code, applications_open) values
  (:'ev', 'RSVP Deadline Test', 'RSVPD', true),
  (:'other', 'Other', 'RSVPE', true);
insert into auth.users (id, email, email_confirmed_at) values
  (:org, 'org@example.com', now()), (:late, 'late@example.com', now()), (:usual, 'usual@example.com', now()),
  (:mentor, 'mentor@example.com', now()), (:orgother, 'orgother@example.com', now()), (:sneaky, 'sneaky@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.event_roles (event_id, user_id, role) values (:'ev', :org, 'organizer'), (:'other', :orgother, 'organizer');

select pg_temp.expect('two hackers apply',
  (select string_agg(pg_temp.as_req(u, 'authenticated', format(
     $q$insert into applications (user_id, event_id, applicant_type, status, first_name) values (%L, %L, 'hacker', 'submitted', 'Hal')$q$, u, :'ev')), ',')
     from unnest(array[:late, :usual]::uuid[]) u),
  'ok,ok');
select pg_temp.expect('a mentor applies',
  pg_temp.as_req(:mentor, 'authenticated', format($q$insert into applications (user_id, event_id, applicant_type, status, first_name, organization, role_title, linkedin_url, ucsd_affiliation, acknowledged_onsite_mentoring)
    values (%L, %L, 'mentor', 'submitted', 'Mo', 'Org', 'Eng', 'https://linkedin.com/in/x', 'none', true)$q$, :mentor, :'ev')), 'ok');

create function pg_temp.app(p_user uuid) returns uuid language sql as $$
  select id from public.applications where user_id = p_user $$;
create function pg_temp.deadline(p_user uuid) returns text language sql as $$
  select coalesce(rsvp_deadline::text, 'none') from public.applications where user_id = p_user $$;
-- An organizer (or anyone) calling set_rsvp_deadline; returns the reply as text.
create function pg_temp.set_deadline(p_caller uuid, p_event uuid, p_user uuid, p_deadline text) returns text language sql as $$
  select pg_temp.val_as(p_caller, 'authenticated', format($q$select set_rsvp_deadline(%L, %L, %L::timestamptz)::text$q$, p_event, pg_temp.app(p_user), p_deadline)) $$;
-- The hacker's answer through set_attendance, as they'd call it from the portal.
create function pg_temp.rsvp(p_user uuid, p_answer text) returns text language sql as $$
  select pg_temp.val_as(p_user, 'authenticated', format($q$select set_attendance(%L, %L) ->> 'attendance'$q$,
    (select event_id from public.applications where user_id = p_user), p_answer)) $$;

select pg_temp.expect('organizer accepts both hackers and the mentor',
  pg_temp.as_req(:org, 'authenticated', format($q$select stage_decisions(%L, %L::uuid[], 'accepted')$q$, :'ev',
    array[pg_temp.app(:late), pg_temp.app(:usual), pg_temp.app(:mentor)])), 'ok');
select pg_temp.expect('and releases',
  pg_temp.as_req(:org, 'authenticated', format($q$select release_decisions(%L)$q$, :'ev')), 'ok');


-- 1. The column and privileges --------------------------------------------------

select pg_temp.expect('everyone starts on the global deadline',
  (select count(*)::text from applications where rsvp_deadline is not null), '0');
select pg_temp.expect('applicants and organizers can read it (rows are still row-level security''s)',
  has_column_privilege('authenticated', 'public.applications', 'rsvp_deadline', 'SELECT')::text, 'true');
select pg_temp.expect('anon can''t', has_column_privilege('anon', 'public.applications', 'rsvp_deadline', 'SELECT')::text, 'false');
select pg_temp.expect('anon can''t call set_rsvp_deadline',
  pg_temp.as_req(null, 'anon', format($q$select set_rsvp_deadline(%L, %L, now())$q$, :'ev', pg_temp.app(:late))), '42501: %');


-- 2. Organizers set and clear it --------------------------------------------------

select pg_temp.expect('the event''s organizer gives one hacker until December 30, 11:59:59 PM Pacific',
  ((pg_temp.set_deadline(:org, :'ev', :late, '2026-12-30 23:59:59-08')::jsonb ->> 'id')::uuid = pg_temp.app(:late))::text, 'true');
select pg_temp.expect('saved on their application',
  (select (rsvp_deadline = timestamptz '2026-12-30 23:59:59-08')::text from applications where id = pg_temp.app(:late)), 'true');
select pg_temp.expect('the reply has their deadline as the one that counts',
  (select ((r ->> 'rsvp_deadline')::timestamptz = timestamptz '2026-12-30 23:59:59-08'
           and (r ->> 'effective')::timestamptz = timestamptz '2026-12-30 23:59:59-08')::text
     from (select pg_temp.set_deadline(:org, :'ev', :late, '2026-12-30 23:59:59-08')::jsonb r) x), 'true');
select pg_temp.expect('everyone else keeps the global one', pg_temp.deadline(:usual), 'none');
select pg_temp.expect('the hacker reads their own deadline',
  pg_temp.val_as(:late, 'authenticated', $q$select (rsvp_deadline = timestamptz '2026-12-30 23:59:59-08')::text from applications$q$), 'true');
select pg_temp.expect('another applicant can''t see it (row-level security: no rows)',
  pg_temp.val_as(:usual, 'authenticated', $q$select count(*)::text from applications where rsvp_deadline is not null$q$), '0');
select pg_temp.expect('the event''s organizer can',
  pg_temp.val_as(:org, 'authenticated', $q$select count(*)::text from applications where rsvp_deadline is not null$q$), '1');

select pg_temp.expect('null clears it',
  (select (r -> 'rsvp_deadline') = 'null'::jsonb
          and (r ->> 'effective')::timestamptz = public.attendance_change_deadline()
     from (select pg_temp.set_deadline(:org, :'ev', :late, null)::jsonb r) x)::text, 'true');
select pg_temp.expect('back on the global deadline', pg_temp.deadline(:late), 'none');
select pg_temp.expect('clearing it again is fine', pg_temp.set_deadline(:org, :'ev', :late, null)::jsonb ->> 'id', '%-%');

select pg_temp.expect('a mentor has no RSVP deadline',
  pg_temp.set_deadline(:org, :'ev', :mentor, '2026-12-30 23:59:59-08'), '23514: Only hackers have an RSVP deadline.');


-- 3. Refused for anyone but the event's organizers --------------------------------

select pg_temp.expect('the hacker can''t set their own',
  pg_temp.set_deadline(:late, :'ev', :late, '2027-01-10 23:59:59-08'), 'P0001: Not authorized');
select pg_temp.expect('nor another applicant',
  pg_temp.set_deadline(:sneaky, :'ev', :late, '2027-01-10 23:59:59-08'), 'P0001: Not authorized');
select pg_temp.expect('nor an organizer of another event',
  pg_temp.set_deadline(:orgother, :'ev', :late, '2027-01-10 23:59:59-08'), 'P0001: Not authorized');
select pg_temp.expect('even naming their own event',
  pg_temp.set_deadline(:orgother, :'other', :late, '2027-01-10 23:59:59-08'), 'P0002: That application wasn''t found at this event.');
select pg_temp.expect('nor the organizer''s AI app (OAuth client)',
  pg_temp.val_claims(jsonb_build_object('sub', :org, 'client_id', 'some-ai-app'), 'authenticated',
    format($q$select set_rsvp_deadline(%L, %L, '2027-01-10 23:59:59-08')::text$q$, :'ev', pg_temp.app(:late))), 'P0001: Not authorized');
select pg_temp.expect('a signed-out request',
  pg_temp.set_deadline(null, :'ev', :late, '2027-01-10 23:59:59-08'), 'P0001: Not authorized');
select pg_temp.expect('nothing saved by any of that', pg_temp.deadline(:late), 'none');


-- 4. Not through the API -----------------------------------------------------------

select pg_temp.expect('an applicant inserting a deadline',
  pg_temp.as_req(:sneaky, 'authenticated', format($q$insert into applications (user_id, event_id, applicant_type, status, first_name, rsvp_deadline)
    values (%L, %L, 'hacker', 'draft', 'Sy', '2027-06-01')$q$, :sneaky, :'ev')), 'ok');
select pg_temp.expect('gets none saved', pg_temp.deadline(:sneaky), 'none');
select pg_temp.expect('setting it on their own draft',
  pg_temp.as_req(:sneaky, 'authenticated', format($q$update applications set rsvp_deadline = '2027-06-01' where user_id = %L$q$, :sneaky)), 'ok');
select pg_temp.expect('leaves it unset', pg_temp.deadline(:sneaky), 'none');
select pg_temp.expect('an organizer''s direct update',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set rsvp_deadline = '2027-06-01' where id = %L$q$, pg_temp.app(:late))), 'ok');
select pg_temp.expect('leaves it unset too (it goes through set_rsvp_deadline)', pg_temp.deadline(:late), 'none');
select pg_temp.expect('and isn''t stamped as an edit',
  (select (edited_at is null)::text from applications where id = pg_temp.app(:late)), 'true');


-- 5. Changing a decline honours their deadline --------------------------------------

-- The global deadline has passed.
create or replace function public.attendance_change_deadline() returns timestamptz language sql immutable set search_path to ''
as $f$ select now() - interval '1 day' $f$;

select pg_temp.expect('both hackers say they can''t make it',
  pg_temp.rsvp(:late, 'declined') || ',' || pg_temp.rsvp(:usual, 'declined'), 'declined,declined');
select pg_temp.expect('past the global deadline, a decline is final for someone without their own',
  pg_temp.rsvp(:usual, 'confirmed'), 'P0001: You''ve already told us you can''t make it. To change it, email info@ds3.club.');
select pg_temp.expect('and for the other one, before they get more time',
  pg_temp.rsvp(:late, 'confirmed'), 'P0001: You''ve already told us you can''t make it.%');

select pg_temp.expect('the organizer gives one of them until tomorrow',
  pg_temp.set_deadline(:org, :'ev', :late, (now() + interval '1 day')::text)::jsonb ->> 'id', '%-%');
select pg_temp.expect('they can switch back to coming', pg_temp.rsvp(:late, 'confirmed'), 'confirmed');
select pg_temp.expect('and back again, until their deadline', pg_temp.rsvp(:late, 'declined'), 'declined');
select pg_temp.expect('the other hacker still can''t',
  pg_temp.rsvp(:usual, 'confirmed'), 'P0001: You''ve already told us you can''t make it.%');

select pg_temp.expect('their deadline counts even when it''s earlier than the global one',
  pg_temp.set_deadline(:org, :'ev', :late, (now() - interval '2 days')::text)::jsonb ->> 'id', '%-%');
create or replace function public.attendance_change_deadline() returns timestamptz language sql immutable set search_path to ''
as $f$ select now() + interval '1 day' $f$;
select pg_temp.expect('so past it, their decline is final', pg_temp.rsvp(:late, 'confirmed'), 'P0001: You''ve already told us you can''t make it.%');
select pg_temp.expect('while everyone else is on the global one, still open',
  pg_temp.rsvp(:usual, 'confirmed'), 'confirmed');

select pg_temp.expect('cleared, they''re back on the global deadline',
  pg_temp.set_deadline(:org, :'ev', :late, null)::jsonb ->> 'id', '%-%');
select pg_temp.expect('which is still open', pg_temp.rsvp(:late, 'confirmed'), 'confirmed');

-- Their own deadline is a hard cutoff for a first "coming" (*_rsvp_hard_cutoff.sql).
update applications set attendance = null, attendance_at = null where id = pg_temp.app(:late);
select pg_temp.expect('given a deadline that has passed',
  pg_temp.set_deadline(:org, :'ev', :late, (now() - interval '1 day')::text)::jsonb ->> 'id', '%-%');
select pg_temp.expect('no answer by then: coming is refused',
  pg_temp.rsvp(:late, 'confirmed'), 'P0001: The RSVP deadline has passed, so your spot has gone to someone on the waitlist.');
select pg_temp.expect('and nothing is saved',
  (select coalesce(attendance, 'none') from applications where id = pg_temp.app(:late)), 'none');
select pg_temp.expect('can''t make it is still taken', pg_temp.rsvp(:late, 'declined'), 'declined');

update applications set attendance = null, attendance_at = null where id = pg_temp.app(:late);
select pg_temp.expect('before their deadline, a first answer is taken',
  pg_temp.set_deadline(:org, :'ev', :late, (now() + interval '1 day')::text)::jsonb ->> 'id', '%-%');
select pg_temp.expect('coming', pg_temp.rsvp(:late, 'confirmed'), 'confirmed');
select pg_temp.expect('once the deadline passes, someone who said coming keeps it',
  pg_temp.set_deadline(:org, :'ev', :late, (now() - interval '1 day')::text)::jsonb ->> 'id', '%-%');
select pg_temp.expect('saying it again is fine', pg_temp.rsvp(:late, 'confirmed'), 'confirmed');
select pg_temp.expect('and coming can still become can''t make it', pg_temp.rsvp(:late, 'declined'), 'declined');

-- On the global deadline (no deadline of their own), a first answer stays soft.
update applications set attendance = null, attendance_at = null where id = pg_temp.app(:usual);
create or replace function public.attendance_change_deadline() returns timestamptz language sql immutable set search_path to ''
as $f$ select now() - interval '1 day' $f$;
select pg_temp.expect('past the global deadline, someone without their own can still say coming',
  pg_temp.rsvp(:usual, 'confirmed'), 'confirmed');
