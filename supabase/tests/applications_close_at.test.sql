-- Hacker applications close by themselves (migration *_applications_close_at.sql): the stated deadline
-- in events.applications_close_at plus a 2-minute grace. Mentor and judge applications ignore it.
-- Run with supabase/tests/run.sh. Each check prints PASS or raises FAIL.
--
-- The clock: now() is the start of the transaction and this whole file is one transaction, so the
-- close time is set relative to now() to stand one second before or after the end of the grace.
\set ON_ERROR_STOP on

create function pg_temp.as_req(p_sub uuid, p_role text, p_sql text) returns text language plpgsql as $$
declare v text := 'ok';
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', p_role)::text, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function pg_temp.expect(label text, got text, want text) returns void language plpgsql as $$
begin
  if got like want then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %: got [%], want [%]', label, got, want; end if;
end $$;

\set ev '00000000-0000-0000-0000-00000000c001'
\set org '''88888888-0000-0000-0000-000000000001'''
\set h1 '''88888888-0000-0000-0000-000000000011'''
\set h2 '''88888888-0000-0000-0000-000000000012'''
\set h3 '''88888888-0000-0000-0000-000000000013'''
\set h4 '''88888888-0000-0000-0000-000000000014'''
\set h5 '''88888888-0000-0000-0000-000000000015'''
\set h6 '''88888888-0000-0000-0000-000000000016'''
\set h7 '''88888888-0000-0000-0000-000000000017'''
\set m1 '''88888888-0000-0000-0000-000000000021'''
\set m2 '''88888888-0000-0000-0000-000000000022'''

insert into public.events (id, name, code, applications_open) values (:'ev', 'Close Test', 'CLT', true);
insert into auth.users (id, email, email_confirmed_at) values
  (:org, 'org@example.com', now()),
  (:h1, 'h1@example.com', now()), (:h2, 'h2@example.com', now()), (:h3, 'h3@example.com', now()),
  (:h4, 'h4@example.com', now()), (:h5, 'h5@example.com', now()), (:h6, 'h6@example.com', now()),
  (:h7, 'h7@example.com', now()),
  (:m1, 'm1@example.com', now()), (:m2, 'm2@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users where email like '%@example.com';
insert into public.event_roles (event_id, user_id, role) values (:'ev', :org, 'organizer');

-- An applicant's own requests, as the portal makes them.
create function pg_temp.hacker_submit(p_user uuid, p_event uuid) returns text language sql as $$
  select pg_temp.as_req(p_user, 'authenticated', format(
    $q$insert into applications (user_id, event_id, applicant_type, status, first_name) values (%L, %L, 'hacker', 'submitted', 'H')$q$, p_user, p_event)) $$;
create function pg_temp.hacker_draft(p_user uuid, p_event uuid) returns text language sql as $$
  select pg_temp.as_req(p_user, 'authenticated', format(
    $q$insert into applications (user_id, event_id, applicant_type, status, first_name) values (%L, %L, 'hacker', 'draft', 'H')$q$, p_user, p_event)) $$;
create function pg_temp.mentor_insert(p_user uuid, p_event uuid, p_status text) returns text language sql as $$
  select pg_temp.as_req(p_user, 'authenticated', format(
    $q$insert into applications (user_id, event_id, applicant_type, status, first_name, organization, role_title, linkedin_url, ucsd_affiliation, acknowledged_onsite_mentoring)
       values (%L, %L, 'mentor', %L, 'M', 'O', 'R', 'https://l', 'none', true)$q$, p_user, p_event, p_status)) $$;
create function pg_temp.status_of(p_user uuid) returns text language sql as $$
  select applicant_type || '/' || status from public.applications where user_id = p_user $$;


-- 1. The grace, in one place ------------------------------------------------------

select pg_temp.expect('the grace is 2 minutes', public.applications_close_grace()::text, '00:02:00');
select pg_temp.expect('no close time: never closed', public.hacker_applications_closed(null)::text, 'false');
select pg_temp.expect('one second before the grace ends: open',
  public.hacker_applications_closed(now() - interval '2 minutes' + interval '1 second')::text, 'false');
select pg_temp.expect('the moment the grace ends: closed', public.hacker_applications_closed(now() - interval '2 minutes')::text, 'true');
select pg_temp.expect('one second after: closed',
  public.hacker_applications_closed(now() - interval '2 minutes' - interval '1 second')::text, 'true');
select pg_temp.expect('the stated deadline itself is inside the grace', public.hacker_applications_closed(now())::text, 'false');
select pg_temp.expect('a new event has no close time', (select coalesce(applications_close_at::text, 'null') from events where id = :'ev'), 'null');


-- 2. A null close time changes nothing -----------------------------------------------

select pg_temp.expect('no close time: a hacker submits', pg_temp.hacker_submit(:h1, :'ev'), 'ok');


-- 3. One second either side of the end of the grace -------------------------------------

-- A draft saved while applications were open, to be submitted late further down.
update events set applications_close_at = now() + interval '1 day' where id = :'ev';
select pg_temp.expect('before the deadline: a hacker saves a draft', pg_temp.hacker_draft(:h4, :'ev'), 'ok');

update events set applications_close_at = now() - interval '2 minutes' + interval '1 second' where id = :'ev';
select pg_temp.expect('one second before the grace ends: a hacker submit succeeds', pg_temp.hacker_submit(:h2, :'ev'), 'ok');
select pg_temp.expect('it is submitted', pg_temp.status_of(:h2), 'hacker/submitted');

update events set applications_close_at = now() - interval '2 minutes' - interval '1 second' where id = :'ev';
select pg_temp.expect('one second after the grace ends: a hacker submit is refused',
  pg_temp.hacker_submit(:h3, :'ev'), '23514: Applications for Close Test closed on %');
select pg_temp.expect('nothing was saved', (select count(*)::text from applications where user_id = :h3), '0');
select pg_temp.expect('a new hacker draft is refused too', pg_temp.hacker_draft(:h3, :'ev'), '23514: Applications for Close Test closed on %');

update events set applications_close_at = now() - interval '2 minutes' where id = :'ev';
select pg_temp.expect('the very moment the grace ends: refused', pg_temp.hacker_submit(:h3, :'ev'), '23514: %closed on %');
update events set applications_close_at = now() - interval '2 minutes' - interval '1 second' where id = :'ev';


-- 4. Mentor and judge applications are unaffected ---------------------------------------

select pg_temp.expect('after the hacker close: a mentor submits', pg_temp.mentor_insert(:m1, :'ev', 'submitted'), 'ok');
select pg_temp.expect('it is submitted', pg_temp.status_of(:m1), 'mentor/submitted');
select pg_temp.expect('a judge submits',
  pg_temp.as_req(:h7, 'authenticated', format(
    $q$insert into applications (user_id, event_id, applicant_type, status, first_name, organization, role_title, linkedin_url, ucsd_affiliation, judging_track, acknowledged_in_person_judging)
       values (%L, %L, 'judge', 'submitted', 'J', 'O', 'R', 'https://l', 'none', 'finance', true)$q$, :h7, :'ev')), 'ok');


-- 5. A draft saved earlier can't be submitted late ---------------------------------------

select pg_temp.expect('the hacker still edits their draft',
  pg_temp.as_req(:h4, 'authenticated', format($q$update applications set first_name = 'Edited' where user_id = %L$q$, :h4)), 'ok');
select pg_temp.expect('submitting it late is refused',
  pg_temp.as_req(:h4, 'authenticated', format($q$update applications set status = 'submitted', submitted_at = now() where user_id = %L$q$, :h4)),
  '23514: Applications for Close Test closed on %');
select pg_temp.expect('backdating submitted_at doesn''t help',
  pg_temp.as_req(:h4, 'authenticated', format($q$update applications set status = 'submitted', submitted_at = now() - interval '1 day' where user_id = %L$q$, :h4)),
  '23514: %closed on %');
select pg_temp.expect('it is still a draft, with the edit', (select status || '/' || first_name from applications where user_id = :h4), 'draft/Edited');


-- 6. Other ways in -----------------------------------------------------------------

-- Through a mentor draft (allowed late), then turned into a hacker application.
select pg_temp.expect('a mentor draft is allowed late', pg_temp.mentor_insert(:h5, :'ev', 'draft'), 'ok');
select pg_temp.expect('changing its type to hacker and submitting in one go is refused',
  pg_temp.as_req(:h5, 'authenticated', format($q$update applications set applicant_type = 'hacker', status = 'submitted' where user_id = %L$q$, :h5)),
  '23514: %closed on %');
select pg_temp.expect('changing only the draft''s type is just an edit',
  pg_temp.as_req(:h5, 'authenticated', format($q$update applications set applicant_type = 'hacker' where user_id = %L$q$, :h5)), 'ok');
select pg_temp.expect('but submitting it afterwards is refused',
  pg_temp.as_req(:h5, 'authenticated', format($q$update applications set status = 'submitted' where user_id = %L$q$, :h5)), '23514: %closed on %');
select pg_temp.expect('still a draft', pg_temp.status_of(:h5), 'hacker/draft');
-- A submitted mentor application can't be turned into a hacker one (applicants can only update drafts).
select pg_temp.expect('a submitted mentor tries to become a hacker',
  pg_temp.as_req(:m1, 'authenticated', format($q$update applications set applicant_type = 'hacker' where user_id = %L$q$, :m1)), 'ok');
select pg_temp.expect('nothing changed (row-level security)', pg_temp.status_of(:m1), 'mentor/submitted');
-- An upsert, as a client library sends it.
select pg_temp.expect('an upsert over the draft is refused',
  pg_temp.as_req(:h4, 'authenticated', format(
    $q$insert into applications (user_id, event_id, applicant_type, status) values (%L, %L, 'hacker', 'submitted') on conflict (id) do update set status = 'submitted'$q$, :h4, :'ev')),
  '23514: %closed on %');
-- Applicants can't move the close time or the grace.
select pg_temp.expect('an applicant updates the close time',
  pg_temp.as_req(:h4, 'authenticated', format($q$update events set applications_close_at = null where id = %L$q$, :'ev')), 'ok');
select pg_temp.expect('it is unchanged (no update policy on events)',
  (select (applications_close_at = now() - interval '2 minutes' - interval '1 second')::text from events where id = :'ev'), 'true');
select pg_temp.expect('anon can''t either',
  pg_temp.as_req(null, 'anon', format($q$update events set applications_close_at = null where id = %L$q$, :'ev')) || '/' ||
  (select (applications_close_at is not null)::text from events where id = :'ev'), '%/true');
select pg_temp.expect('an applicant can''t replace the grace',
  pg_temp.as_req(:h4, 'authenticated', $q$create or replace function public.applications_close_grace() returns interval language sql as 'select interval ''1 year'''$q$), '42501: %');
select pg_temp.expect('anon and applicants can read the close time (the apply page shows it)',
  pg_temp.as_req(null, 'anon', format($q$do $d$ begin perform applications_close_at from events where id = %L; end $d$$q$, :'ev')), 'ok');


-- 7. What's already in, and who is exempt ------------------------------------------------

select pg_temp.expect('applications submitted in time are untouched',
  (select string_agg(pg_temp.status_of(u), ',') from unnest(array[:h1, :h2]::uuid[]) u), 'hacker/submitted,hacker/submitted');
select pg_temp.expect('an organizer still decides and releases after the close',
  pg_temp.as_req(:org, 'authenticated', format($q$select stage_decisions(%L, array(select id from applications where user_id = %L), 'accepted')$q$, :'ev', :h2)) || '/' ||
  pg_temp.as_req(:org, 'authenticated', format($q$select * from release_decisions(%L)$q$, :'ev')), 'ok/ok');
select pg_temp.expect('released', pg_temp.status_of(:h2), 'hacker/accepted');
select pg_temp.expect('an organizer of the event can add a hacker application after the close',
  pg_temp.as_req(:org, 'authenticated', format($q$insert into applications (user_id, event_id, applicant_type, status) values (%L, %L, 'hacker', 'submitted')$q$, :org, :'ev')), 'ok');
select pg_temp.expect('the service role too',
  pg_temp.as_req(null, 'service_role', format($q$insert into applications (event_id, applicant_type, status, email) values (%L, 'hacker', 'submitted', 'late@example.com')$q$, :'ev')), 'ok');


-- 8. The switch still closes everything; the message names the stated deadline --------------

update events set applications_close_at = timestamptz '2025-12-21 23:59:59-08' where id = :'ev';
select pg_temp.expect('the refusal names the stated deadline in Pacific time',
  pg_temp.hacker_submit(:h3, :'ev'), '23514: Applications for Close Test closed on December 21 at 11:59 PM Pacific.');
update events set applications_open = false where id = :'ev';
select pg_temp.expect('switch off: hackers get the switch''s message', pg_temp.hacker_submit(:h3, :'ev'), '23514: Applications for Close Test aren''t open right now.');
select pg_temp.expect('switch off: mentors are refused, as before', pg_temp.mentor_insert(:m2, :'ev', 'submitted'), '23514: %aren''t open right now.');
update events set applications_open = true, applications_close_at = null where id = :'ev';
select pg_temp.expect('switch on and the close time removed: hackers submit again', pg_temp.hacker_submit(:h3, :'ev'), 'ok');
select pg_temp.expect('and the late draft goes in',
  pg_temp.as_req(:h4, 'authenticated', format($q$update applications set status = 'submitted' where user_id = %L$q$, :h4)) || '/' || pg_temp.status_of(:h4), 'ok/hacker/submitted');


-- 9. The migration sets DH27 only, and running it again changes nothing -------------------

insert into public.events (name, code) values ('DataHacks 2027', 'DH27'), ('DataHacks 2027 Beta', 'DH27BETA');
set client_min_messages = warning;
\ir ../migrations/20261214061000_applications_close_at.sql
set client_min_messages = notice;
select pg_temp.expect('DH27 closes Monday December 21, 2026, 11:59 PM Pacific; every other event has no close time',
  (select string_agg(code || '=' || coalesce(to_char(applications_close_at at time zone 'America/Los_Angeles', 'Dy YYYY-MM-DD HH24:MI:SS'), 'null'), ',' order by code) from events),
  'CLT=null,DH26=null,DH27=Mon 2026-12-21 23:59:59,DH27BETA=null');
select pg_temp.expect('so the server stops taking hacker applications at Tuesday December 22, 12:01:59 AM Pacific',
  (select to_char((applications_close_at + public.applications_close_grace()) at time zone 'America/Los_Angeles', 'Dy YYYY-MM-DD HH12:MI:SS AM') from events where code = 'DH27'),
  'Tue 2026-12-22 12:01:59 AM');
update events set applications_close_at = timestamptz '2026-12-23 12:00-08' where code = 'DH27';
set client_min_messages = warning;
\ir ../migrations/20261214061000_applications_close_at.sql
set client_min_messages = notice;
select pg_temp.expect('running it again keeps a close time an organizer moved',
  (select (applications_close_at = timestamptz '2026-12-23 12:00-08')::text from events where code = 'DH27'), 'true');
select pg_temp.expect('the trigger still isn''t callable by applicants',
  pg_temp.as_req(:h1, 'authenticated', 'select applications_require_open_event()'), '42501: %');


-- 10. Late applications (migration *_late_applications.sql): DH27 stops closing, nothing else changes

update events set applications_close_at = timestamptz '2026-12-21 23:59:59-08' where code = 'DH27';
update events set applications_close_at = timestamptz '2026-12-30 12:00-08' where code = 'DH27BETA';
set client_min_messages = warning;
\ir ../migrations/20261223060000_late_applications.sql
set client_min_messages = notice;
select pg_temp.expect('DH27 has no close time any more; another event keeps its own',
  (select string_agg(code || '=' || coalesce(to_char(applications_close_at at time zone 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI'), 'null'), ',' order by code)
     from events where code in ('DH27', 'DH27BETA')),
  'DH27=null,DH27BETA=2026-12-30 12:00');
select pg_temp.expect('DH27 hacker applications are not closed',
  (select public.hacker_applications_closed(applications_close_at)::text from events where code = 'DH27'), 'false');

