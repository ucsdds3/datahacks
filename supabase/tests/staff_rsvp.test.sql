-- Accepted mentors and judges saying whether they're coming:
-- set_staff_attendance (migration *_staff_attendance.sql). The columns, their
-- privileges and the guard trigger are hackers' too (hacker_rsvp.test.sql).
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
-- A user's answer at an event, as "answer/has a time", or "none".
create function pg_temp.answer(p_user uuid, p_event uuid) returns text language sql as $$
  select coalesce(attendance || '/' || (attendance_at is not null)::text, 'none')
    from public.applications where user_id = p_user and event_id = p_event $$;
-- The user's answer through set_staff_attendance, as they'd call it from the portal.
create function pg_temp.rsvp(p_user uuid, p_event uuid, p_answer text) returns text language sql as $$
  select pg_temp.val_as(p_user, 'authenticated', format($q$select set_staff_attendance(%L, %L) ->> 'attendance'$q$, p_event, p_answer)) $$;
-- The same through hackers' set_attendance.
create function pg_temp.hacker_rsvp(p_user uuid, p_event uuid, p_answer text) returns text language sql as $$
  select pg_temp.val_as(p_user, 'authenticated', format($q$select set_attendance(%L, %L) ->> 'attendance'$q$, p_event, p_answer)) $$;

\set ev '00000000-0000-0000-0000-00000000f101'
\set other '00000000-0000-0000-0000-00000000f102'
\set org '''77777777-0000-0000-0000-000000000001'''
\set judge '''77777777-0000-0000-0000-000000000002'''
\set mentor '''77777777-0000-0000-0000-000000000003'''
\set hybrid '''77777777-0000-0000-0000-000000000004'''
\set waiting '''77777777-0000-0000-0000-000000000005'''
\set pending '''77777777-0000-0000-0000-000000000006'''
\set rejected '''77777777-0000-0000-0000-000000000007'''
\set hacker '''77777777-0000-0000-0000-000000000008'''
\set staged '''77777777-0000-0000-0000-000000000009'''

insert into public.events (id, name, code, applications_open) values
  (:'ev', 'Staff RSVP Test', 'SRSVP', true),
  (:'other', 'Other', 'SRSVO', true);
insert into auth.users (id, email, email_confirmed_at) values
  (:org, 'org@example.com', now()), (:judge, 'judge@example.com', now()), (:mentor, 'mentor@example.com', now()),
  (:hybrid, 'hybrid@example.com', now()), (:waiting, 'waiting@example.com', now()), (:pending, 'pending@example.com', now()),
  (:rejected, 'rejected@example.com', now()), (:hacker, 'hacker@example.com', now()), (:staged, 'staged@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.event_roles (event_id, user_id, role) values (:'ev', :org, 'organizer');

-- Each application is an API insert by its owner.
create function pg_temp.apply(p_user uuid, p_event uuid, p_type text) returns text language sql as $$
  select pg_temp.as_req(p_user, 'authenticated', case p_type
    when 'hacker' then format($q$insert into applications (user_id, event_id, applicant_type, status, first_name) values (%L, %L, 'hacker', 'submitted', 'Hal')$q$, p_user, p_event)
    else format($q$insert into applications (user_id, event_id, applicant_type, status, first_name, organization, role_title, linkedin_url, ucsd_affiliation,
                    acknowledged_onsite_mentoring, judging_track, acknowledged_in_person_judging)
                  values (%L, %L, %L, 'submitted', 'Sam', 'Org', 'Eng', 'https://linkedin.com/in/x', 'none', %L, %L, %L)$q$,
                p_user, p_event, p_type, p_type <> 'judge', case when p_type = 'mentor' then null else 'entertainment' end, p_type <> 'mentor')
  end) $$;
select pg_temp.expect('a judge, a mentor, a hybrid and others apply',
  (select string_agg(pg_temp.apply(u, e, t), ',')
     from (values (:judge::uuid, :'ev'::uuid, 'judge'), (:mentor, :'ev', 'mentor'), (:hybrid, :'ev', 'hybrid'),
                  (:waiting, :'ev', 'judge'), (:pending, :'ev', 'mentor'), (:rejected, :'ev', 'judge'),
                  (:hacker, :'ev', 'hacker'), (:staged, :'ev', 'judge'), (:judge, :'other', 'judge')) v(u, e, t)),
  'ok,ok,ok,ok,ok,ok,ok,ok,ok');

create function pg_temp.app(p_user uuid, p_event uuid) returns uuid language sql as $$
  select id from public.applications where user_id = p_user and event_id = p_event $$;
create function pg_temp.stage(p_org uuid, p_event uuid, p_users uuid[], p_decision text) returns text language sql as $$
  select pg_temp.as_req(p_org, 'authenticated', format($q$select stage_decisions(%L, %L::uuid[], %L)$q$, p_event,
    (select array_agg(pg_temp.app(u, p_event)) from unnest(p_users) u), p_decision)) $$;


-- 1. Who can call it -------------------------------------------------------------

select pg_temp.expect('anon can''t call set_staff_attendance',
  pg_temp.as_req(null, 'anon', format($q$select set_staff_attendance(%L, 'confirmed')$q$, :'ev')), '42501: %');
select pg_temp.expect('a judge under review can''t answer',
  pg_temp.rsvp(:judge, :'ev', 'confirmed'), 'P0001: Only accepted mentors and judges can tell us if they''re coming.');

select pg_temp.expect('organizer stages accepts',
  pg_temp.stage(:org, :'ev', array[:judge, :mentor, :hybrid, :hacker, :staged]::uuid[], 'accepted'), 'ok');
select pg_temp.expect('a waitlist', pg_temp.stage(:org, :'ev', array[:waiting]::uuid[], 'waitlisted'), 'ok');
select pg_temp.expect('and a rejection', pg_temp.stage(:org, :'ev', array[:rejected]::uuid[], 'rejected'), 'ok');
select pg_temp.expect('staged as accepted, not released: still refused, same words',
  pg_temp.rsvp(:judge, :'ev', 'confirmed'), 'P0001: Only accepted mentors and judges can tell us if they''re coming.');
select pg_temp.expect('organizer releases',
  pg_temp.as_req(:org, 'authenticated', format($q$select release_decisions(%L)$q$, :'ev')), 'ok');
-- Released as accepted, then a rejection staged and not released: they still see accepted.
select pg_temp.expect('a rejection staged over a released accept',
  pg_temp.stage(:org, :'ev', array[:staged]::uuid[], 'rejected'), 'ok');

select pg_temp.expect('a waitlisted judge can''t answer',
  pg_temp.rsvp(:waiting, :'ev', 'confirmed'), 'P0001: Only accepted mentors and judges%');
select pg_temp.expect('a rejected judge can''t',
  pg_temp.rsvp(:rejected, :'ev', 'declined'), 'P0001: Only accepted mentors and judges%');
select pg_temp.expect('a mentor still under review can''t',
  pg_temp.rsvp(:pending, :'ev', 'confirmed'), 'P0001: Only accepted mentors and judges%');
select pg_temp.expect('an accepted hacker can''t use it (theirs is set_attendance)',
  pg_temp.rsvp(:hacker, :'ev', 'confirmed'), 'P0001: You don''t have a mentor or judge application for this event.');
select pg_temp.expect('and an accepted judge can''t use the hackers'' one',
  pg_temp.hacker_rsvp(:judge, :'ev', 'confirmed'), 'P0001: You don''t have a hacker application for this event.');
select pg_temp.expect('nor an organizer, for anyone (it''s always the caller''s own)',
  pg_temp.rsvp(:org, :'ev', 'confirmed'), 'P0001: You don''t have a mentor or judge application for this event.');
select pg_temp.expect('accepted here, but not at the other event',
  pg_temp.rsvp(:judge, :'other', 'confirmed'), 'P0001: Only accepted mentors and judges%');
select pg_temp.expect('a signed-out request is refused',
  pg_temp.as_req(null, 'authenticated', format($q$select set_staff_attendance(%L, 'confirmed')$q$, :'ev')), 'P0001: Sign in first.');
select pg_temp.expect('an AI app''s token (OAuth client) can''t answer for them',
  pg_temp.as_claims(jsonb_build_object('sub', :judge, 'client_id', 'some-ai-app'), 'authenticated', format($q$select set_staff_attendance(%L, 'confirmed')$q$, :'ev')),
  'P0001: Tell us if you''re coming on the DataHacks portal.');
select pg_temp.expect('only confirmed or declined',
  pg_temp.rsvp(:judge, :'ev', 'maybe'), '22023: Answer confirmed or declined.');
select pg_temp.expect('not null either',
  pg_temp.as_req(:judge, 'authenticated', format($q$select set_staff_attendance(%L, null)$q$, :'ev')), '22023: %');
select pg_temp.expect('nothing saved by any of that',
  (select count(*)::text from applications where attendance is not null or attendance_at is not null), '0');


-- 2. Answering --------------------------------------------------------------------

select pg_temp.expect('an accepted judge says they''ll be there', pg_temp.rsvp(:judge, :'ev', 'confirmed'), 'confirmed');
select pg_temp.expect('saved with the server''s time', pg_temp.answer(:judge, :'ev'), 'confirmed/true');
select pg_temp.expect('their application at the other event is untouched', pg_temp.answer(:judge, :'other'), 'none');
update applications set attendance_at = '2027-01-02T10:00:00Z' where id = pg_temp.app(:judge, :'ev');
select pg_temp.expect('confirming again changes nothing', pg_temp.rsvp(:judge, :'ev', 'confirmed'), 'confirmed');
select pg_temp.expect('and keeps the first time', (select attendance_at::date::text from applications where id = pg_temp.app(:judge, :'ev')), '2027-01-02');

select pg_temp.expect('an accepted mentor answers', pg_temp.rsvp(:mentor, :'ev', 'confirmed'), 'confirmed');
select pg_temp.expect('a mentor-and-judge answers once, for both days', pg_temp.rsvp(:hybrid, :'ev', 'declined'), 'declined');
select pg_temp.expect('a released accept with a rejection staged on top can still answer', pg_temp.rsvp(:staged, :'ev', 'confirmed'), 'confirmed');

-- No deadline: they can change their mind either way, any time, even past hackers' deadline.
create or replace function public.attendance_change_deadline() returns timestamptz language sql immutable set search_path to ''
as $f$ select now() - interval '1 day' $f$;
select pg_temp.expect('past hackers'' deadline, a decline can still become coming', pg_temp.rsvp(:hybrid, :'ev', 'confirmed'), 'confirmed');
select pg_temp.expect('and back again', pg_temp.rsvp(:hybrid, :'ev', 'declined'), 'declined');
select pg_temp.expect('the time is the new answer''s', (select (attendance_at > now() - interval '1 minute')::text from applications where id = pg_temp.app(:hybrid, :'ev')), 'true');
select pg_temp.expect('a judge who confirmed can say they can''t make it', pg_temp.rsvp(:judge, :'ev', 'declined'), 'declined');

-- Nothing else changes on a decline: decision, status, role, roster row.
select pg_temp.expect('a decline leaves the decision, role and check-in roster alone',
  (select a.status || '/' || (select count(*) from event_roles r where r.user_id = :judge and r.event_id = :'ev' and r.role = 'judge')
          || '/' || (select count(*) from attendees t where t.application_id = a.id)
     from applications a where a.id = pg_temp.app(:judge, :'ev')), 'accepted/1/1');


-- 3. Who can read and change the answers -------------------------------------------

select pg_temp.expect('the judge reads their own answer',
  pg_temp.val_as(:judge, 'authenticated', format($q$select attendance from applications where user_id = %L and event_id = %L$q$, :judge, :'ev')), 'declined');
select pg_temp.expect('another applicant can''t see it (row-level security: no rows)',
  pg_temp.val_as(:waiting, 'authenticated', $q$select count(*)::text from applications where attendance is not null$q$), '0');
select pg_temp.expect('the event''s organizer reads every answer',
  pg_temp.val_as(:org, 'authenticated', format($q$select string_agg(attendance, ',' order by attendance) from applications where event_id = %L$q$, :'ev')),
  'confirmed,confirmed,declined,declined');
select pg_temp.expect('an organizer''s update',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set attendance = 'confirmed', attendance_at = now() where id = %L$q$, pg_temp.app(:judge, :'ev'))), 'ok');
select pg_temp.expect('keeps the judge''s answer', pg_temp.answer(:judge, :'ev'), 'declined/true');
