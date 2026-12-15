-- Accepted hackers saying whether they're coming: who can read and set
-- applications.attendance, and set_attendance (migration *_hacker_rsvp.sql).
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
-- The user's answer through set_attendance, as they'd call it from the portal.
create function pg_temp.rsvp(p_user uuid, p_event uuid, p_answer text) returns text language sql as $$
  select pg_temp.val_as(p_user, 'authenticated', format($q$select set_attendance(%L, %L) ->> 'attendance'$q$, p_event, p_answer)) $$;

\set ev '00000000-0000-0000-0000-00000000f001'
\set other '00000000-0000-0000-0000-00000000f002'
\set org '''66666666-0000-0000-0000-000000000001'''
\set yes '''66666666-0000-0000-0000-000000000002'''
\set no '''66666666-0000-0000-0000-000000000003'''
\set waiting '''66666666-0000-0000-0000-000000000004'''
\set pending '''66666666-0000-0000-0000-000000000005'''
\set rejected '''66666666-0000-0000-0000-000000000006'''
\set mentor '''66666666-0000-0000-0000-000000000007'''
\set orgother '''66666666-0000-0000-0000-000000000008'''
\set sneaky '''66666666-0000-0000-0000-000000000009'''

insert into public.events (id, name, code, applications_open) values
  (:'ev', 'RSVP Test', 'RSVPT', true),
  (:'other', 'Other', 'RSVPO', true);
insert into auth.users (id, email, email_confirmed_at) values
  (:org, 'org@example.com', now()), (:yes, 'yes@example.com', now()), (:no, 'no@example.com', now()),
  (:waiting, 'waiting@example.com', now()), (:pending, 'pending@example.com', now()),
  (:rejected, 'rejected@example.com', now()), (:mentor, 'mentor@example.com', now()),
  (:orgother, 'orgother@example.com', now()), (:sneaky, 'sneaky@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.event_roles (event_id, user_id, role) values (:'ev', :org, 'organizer'), (:'other', :orgother, 'organizer');

-- Hacker applications, each as an API insert by its owner (and :yes at the other event too).
select pg_temp.expect('hackers apply',
  (select string_agg(pg_temp.as_req(u, 'authenticated', format(
     $q$insert into applications (user_id, event_id, applicant_type, status, first_name) values (%L, %L, 'hacker', 'submitted', 'Hal')$q$, u, e)), ',')
     from (values (:yes::uuid, :'ev'::uuid), (:no, :'ev'), (:waiting, :'ev'), (:pending, :'ev'), (:rejected, :'ev'), (:yes, :'other')) v(u, e)),
  'ok,ok,ok,ok,ok,ok');
select pg_temp.expect('a mentor applies',
  pg_temp.as_req(:mentor, 'authenticated', format($q$insert into applications (user_id, event_id, applicant_type, status, first_name, organization, role_title, linkedin_url, ucsd_affiliation, acknowledged_onsite_mentoring)
    values (%L, %L, 'mentor', 'submitted', 'Mo', 'Org', 'Eng', 'https://linkedin.com/in/x', 'none', true)$q$, :mentor, :'ev')), 'ok');

create function pg_temp.app(p_user uuid, p_event uuid) returns uuid language sql as $$
  select id from public.applications where user_id = p_user and event_id = p_event $$;


-- 1. Columns and privileges ---------------------------------------------------

select pg_temp.expect('applicants and organizers can read the columns (rows are still row-level security''s)',
  (select string_agg(c, ',' order by c) from unnest(array['attendance', 'attendance_at']) c
    where has_column_privilege('authenticated', 'public.applications', c, 'SELECT')),
  'attendance,attendance_at');
select pg_temp.expect('anon can''t read them',
  (select coalesce(string_agg(c, ',' order by c), 'neither') from unnest(array['attendance', 'attendance_at']) c
    where has_column_privilege('anon', 'public.applications', c, 'SELECT')), 'neither');
select pg_temp.expect('anon''s query is refused',
  pg_temp.as_req(null, 'anon', $q$select attendance from applications$q$), '42501: %');
select pg_temp.expect('the review columns are still the only ones applicants can''t read',
  (select string_agg(attname, ',' order by attname) from pg_attribute
    where attrelid = 'public.applications'::regclass and attnum > 0 and not attisdropped
      and not has_column_privilege('authenticated', 'public.applications', attname, 'SELECT')),
  'decided_at,decided_by,decision,decision_version,edited_by,withdraw_reason,withdrawn_by,withdrawn_from_status');
select pg_temp.expect('anon can''t call set_attendance',
  pg_temp.as_req(null, 'anon', format($q$select set_attendance(%L, 'confirmed')$q$, :'ev')), '42501: %');
select pg_temp.expect('nobody has answered yet', pg_temp.answer(:yes, :'ev'), 'none');


-- 2. Not through the API ------------------------------------------------------

select pg_temp.expect('an applicant inserting an answer',
  pg_temp.as_req(:sneaky, 'authenticated', format($q$insert into applications (user_id, event_id, applicant_type, status, first_name, attendance, attendance_at)
    values (%L, %L, 'hacker', 'draft', 'Sy', 'confirmed', '2000-01-01')$q$, :sneaky, :'ev')), 'ok');
select pg_temp.expect('gets no answer saved', pg_temp.answer(:sneaky, :'ev'), 'none');
select pg_temp.expect('setting it on their own draft',
  pg_temp.as_req(:sneaky, 'authenticated', format($q$update applications set attendance = 'confirmed', attendance_at = now() where user_id = %L$q$, :sneaky)), 'ok');
select pg_temp.expect('leaves it unset', pg_temp.answer(:sneaky, :'ev'), 'none');
select pg_temp.expect('an applicant can''t update their submitted row at all (row-level security: no rows)',
  pg_temp.val_as(:yes, 'authenticated', format($q$with u as (update applications set attendance = 'confirmed' where user_id = %L returning 1) select count(*)::text from u$q$, :yes)), '0');


-- 3. Only once accepted and released ------------------------------------------

select pg_temp.expect('a hacker under review can''t answer',
  pg_temp.rsvp(:yes, :'ev', 'confirmed'), 'P0001: Only accepted hackers can tell us if they''re coming.');

-- Accepted, but not released yet: they can't answer (and can't learn it from trying).
create function pg_temp.stage(p_org uuid, p_event uuid, p_users uuid[], p_decision text) returns text language sql as $$
  select pg_temp.as_req(p_org, 'authenticated', format($q$select stage_decisions(%L, %L::uuid[], %L)$q$, p_event,
    (select array_agg(pg_temp.app(u, p_event)) from unnest(p_users) u), p_decision)) $$;
select pg_temp.expect('organizer stages two accepts', pg_temp.stage(:org, :'ev', array[:yes, :no]::uuid[], 'accepted'), 'ok');
select pg_temp.expect('a waitlist', pg_temp.stage(:org, :'ev', array[:waiting]::uuid[], 'waitlisted'), 'ok');
select pg_temp.expect('and a rejection', pg_temp.stage(:org, :'ev', array[:rejected]::uuid[], 'rejected'), 'ok');
select pg_temp.expect('staged as accepted, not released: still refused, same words',
  pg_temp.rsvp(:yes, :'ev', 'confirmed'), 'P0001: Only accepted hackers can tell us if they''re coming.');
select pg_temp.expect('and the mentor''s accept too', pg_temp.stage(:org, :'ev', array[:mentor]::uuid[], 'accepted'), 'ok');
select pg_temp.expect('organizer releases',
  pg_temp.as_req(:org, 'authenticated', format($q$select release_decisions(%L)$q$, :'ev')), 'ok');

select pg_temp.expect('a waitlisted hacker can''t answer',
  pg_temp.rsvp(:waiting, :'ev', 'confirmed'), 'P0001: Only accepted hackers%');
select pg_temp.expect('a rejected hacker can''t',
  pg_temp.rsvp(:rejected, :'ev', 'declined'), 'P0001: Only accepted hackers%');
select pg_temp.expect('a hacker still under review can''t',
  pg_temp.rsvp(:pending, :'ev', 'confirmed'), 'P0001: Only accepted hackers%');
select pg_temp.expect('an accepted mentor can''t (hackers only)',
  pg_temp.rsvp(:mentor, :'ev', 'confirmed'), 'P0001: You don''t have a hacker application for this event.');
select pg_temp.expect('someone without an application can''t',
  pg_temp.rsvp(:orgother, :'ev', 'confirmed'), 'P0001: You don''t have a hacker application for this event.');
select pg_temp.expect('nor an organizer for anyone else (it''s always the caller''s own)',
  pg_temp.rsvp(:org, :'ev', 'confirmed'), 'P0001: You don''t have a hacker application for this event.');
select pg_temp.expect('accepted here, but not at the other event',
  pg_temp.rsvp(:yes, :'other', 'confirmed'), 'P0001: Only accepted hackers%');
select pg_temp.expect('a signed-out request is refused',
  pg_temp.as_req(null, 'authenticated', format($q$select set_attendance(%L, 'confirmed')$q$, :'ev')), 'P0001: Sign in first.');
select pg_temp.expect('an AI app''s token (OAuth client) can''t answer for them',
  pg_temp.as_claims(jsonb_build_object('sub', :yes, 'client_id', 'some-ai-app'), 'authenticated', format($q$select set_attendance(%L, 'confirmed')$q$, :'ev')),
  'P0001: Tell us if you''re coming on the DataHacks portal.');
select pg_temp.expect('only confirmed or declined',
  pg_temp.rsvp(:yes, :'ev', 'maybe'), '22023: Answer confirmed or declined.');
select pg_temp.expect('not null either',
  pg_temp.as_req(:yes, 'authenticated', format($q$select set_attendance(%L, null)$q$, :'ev')), '22023: %');
select pg_temp.expect('nothing saved by any of that',
  (select count(*)::text from applications where attendance is not null or attendance_at is not null), '0');


-- 4. Answering ----------------------------------------------------------------

select pg_temp.expect('an accepted hacker says they''ll be there', pg_temp.rsvp(:yes, :'ev', 'confirmed'), 'confirmed');
select pg_temp.expect('saved with the server''s time', pg_temp.answer(:yes, :'ev'), 'confirmed/true');
select pg_temp.expect('the time is now', (select (attendance_at > now() - interval '1 minute')::text from applications where id = pg_temp.app(:yes, :'ev')), 'true');
select pg_temp.expect('their application at the other event is untouched', pg_temp.answer(:yes, :'other'), 'none');
update applications set attendance_at = '2027-01-02T10:00:00Z' where id = pg_temp.app(:yes, :'ev');
select pg_temp.expect('confirming again changes nothing', pg_temp.rsvp(:yes, :'ev', 'confirmed'), 'confirmed');
select pg_temp.expect('and keeps the first time', (select attendance_at::date::text from applications where id = pg_temp.app(:yes, :'ev')), '2027-01-02');

select pg_temp.expect('another accepted hacker says they can''t make it', pg_temp.rsvp(:no, :'ev', 'declined'), 'declined');
-- Until the deadline they can change their mind either way.
create or replace function public.attendance_change_deadline() returns timestamptz language sql immutable set search_path to ''
as $f$ select now() + interval '1 day' $f$;
select pg_temp.expect('before the deadline, a decline can become coming', pg_temp.rsvp(:no, :'ev', 'confirmed'), 'confirmed');
select pg_temp.expect('and back again', pg_temp.rsvp(:no, :'ev', 'declined'), 'declined');
-- After it, a decline is final from their side.
create or replace function public.attendance_change_deadline() returns timestamptz language sql immutable set search_path to ''
as $f$ select now() - interval '1 day' $f$;
select pg_temp.expect('after the deadline, a decline is final from their side',
  pg_temp.rsvp(:no, :'ev', 'confirmed'), 'P0001: You''ve already told us you can''t make it. To change it, email info@ds3.club.');
select pg_temp.expect('declining again is fine', pg_temp.rsvp(:no, :'ev', 'declined'), 'declined');
select pg_temp.expect('still declined', pg_temp.answer(:no, :'ev'), 'declined/true');

-- Nothing else changes on a decline: decision, status, role, roster row.
select pg_temp.expect('a decline leaves the decision, role and check-in roster alone',
  (select a.status || '/' || (select count(*) from event_roles r where r.user_id = :no and r.event_id = :'ev' and r.role = 'hacker')
          || '/' || (select count(*) from attendees t where t.application_id = a.id)
     from applications a where a.id = pg_temp.app(:no, :'ev')), 'accepted/1/1');

-- After confirming, they can still say they can't make it.
select pg_temp.expect('confirmed, then can''t make it after all', pg_temp.rsvp(:yes, :'ev', 'declined'), 'declined');
select pg_temp.expect('the time is the new answer''s', (select (attendance_at > now() - interval '1 minute')::text from applications where id = pg_temp.app(:yes, :'ev')), 'true');


-- 5. Who can read the answers --------------------------------------------------

select pg_temp.expect('the hacker reads their own answer',
  pg_temp.val_as(:no, 'authenticated', format($q$select attendance from applications where user_id = %L and event_id = %L$q$, :no, :'ev')), 'declined');
select pg_temp.expect('another applicant can''t see it (row-level security: no rows)',
  pg_temp.val_as(:waiting, 'authenticated', $q$select count(*)::text from applications where attendance is not null$q$), '0');
select pg_temp.expect('the event''s organizer reads every answer',
  pg_temp.val_as(:org, 'authenticated', format($q$select string_agg(attendance, ',' order by attendance) from applications where event_id = %L$q$, :'ev')), 'declined,declined');
select pg_temp.expect('an organizer of another event sees none of them',
  pg_temp.val_as(:orgother, 'authenticated', format($q$select count(*)::text from applications where event_id = %L$q$, :'ev')), '0');
select pg_temp.expect('nor does an organizer''s AI app (OAuth client)',
  pg_temp.val_claims(jsonb_build_object('sub', :org, 'client_id', 'some-ai-app'), 'authenticated', format($q$select count(*)::text from applications where event_id = %L$q$, :'ev')), '0');


-- 6. Organizers can't change an answer through the API --------------------------

select pg_temp.expect('an organizer''s update',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set attendance = 'confirmed', attendance_at = now() where id = %L$q$, pg_temp.app(:no, :'ev'))), 'ok');
select pg_temp.expect('keeps the hacker''s answer', pg_temp.answer(:no, :'ev'), 'declined/true');
select pg_temp.expect('an organizer''s update clearing it',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set attendance = null, attendance_at = null where id = %L$q$, pg_temp.app(:no, :'ev'))), 'ok');
select pg_temp.expect('keeps it too', pg_temp.answer(:no, :'ev'), 'declined/true');
select pg_temp.expect('the organizer''s other edits still go through',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set first_name = 'Nora' where id = %L$q$, pg_temp.app(:no, :'ev'))), 'ok');
select pg_temp.expect('edited', (select first_name from applications where id = pg_temp.app(:no, :'ev')), 'Nora');


-- 7. Staged changes and the SQL editor -------------------------------------------

-- Released as accepted, then a different decision staged but not released:
-- the hacker still sees accepted, so they can still answer (the RPC never
-- reads the staged decision, so it can't give it away).
select pg_temp.expect('the other event accepts :yes',
  pg_temp.stage(:orgother, :'other', array[:yes]::uuid[], 'accepted'), 'ok');
select pg_temp.expect('and releases it',
  pg_temp.as_req(:orgother, 'authenticated', format($q$select release_decisions(%L)$q$, :'other')), 'ok');
select pg_temp.expect('then stages a rejection, not released',
  pg_temp.stage(:orgother, :'other', array[:yes]::uuid[], 'rejected'), 'ok');
select pg_temp.expect('the hacker still answers as accepted there', pg_temp.rsvp(:yes, :'other', 'confirmed'), 'confirmed');
select pg_temp.expect('each event keeps its own answer', pg_temp.answer(:yes, :'ev') || ' ' || pg_temp.answer(:yes, :'other'), 'declined/true confirmed/true');

-- By hand: undo a decline, and the check keeps the pair consistent.
update applications set attendance = null, attendance_at = null where id = pg_temp.app(:no, :'ev');
select pg_temp.expect('the SQL editor can undo a decline', pg_temp.answer(:no, :'ev'), 'none');
select pg_temp.expect('then the hacker can answer again', pg_temp.rsvp(:no, :'ev', 'confirmed'), 'confirmed');
select pg_temp.expect('an answer without a time is refused',
  pg_temp.as_req(null, 'service_role', format($q$update applications set attendance_at = null where id = %L$q$, pg_temp.app(:no, :'ev'))), '23514: %application_attendance_check%');
select pg_temp.expect('an answer that isn''t one of the two is refused',
  pg_temp.as_req(null, 'service_role', format($q$update applications set attendance = 'maybe' where id = %L$q$, pg_temp.app(:no, :'ev'))), '23514: %application_attendance_check%');
