-- Travel reimbursement amounts (migration *_travel_reimbursement.sql): the suggestion for each
-- distance, who can get one, organizer overrides, and that applicants, anon and other events'
-- organizers can't read or set any of it. Run with supabase/tests/run.sh.
\set ON_ERROR_STOP on

-- Runs one statement as a request with this user and API role. Returns 'ok' or 'SQLSTATE: message'.
create function pg_temp.as_req(p_sub uuid, p_role text, p_sql text) returns text language plpgsql as $$
declare v text := 'ok';
begin
  perform set_config('request.jwt.claims',
    (case when p_sub is null then '{}'::jsonb else jsonb_build_object('sub', p_sub) end || jsonb_build_object('role', p_role))::text, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- Same, returning the statement's single value as text.
create function pg_temp.val_as(p_sub uuid, p_role text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims',
    (case when p_sub is null then '{}'::jsonb else jsonb_build_object('sub', p_sub) end || jsonb_build_object('role', p_role))::text, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql into v;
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

\set ev '00000000-0000-0000-0000-00000000f001'
\set other '00000000-0000-0000-0000-00000000f002'
\set org '''66666666-0000-0000-0000-000000000001'''
\set orgother '''66666666-0000-0000-0000-000000000002'''
\set east '''66666666-0000-0000-0000-000000000003'''
\set ucsd '''66666666-0000-0000-0000-000000000004'''
\set noask '''66666666-0000-0000-0000-000000000005'''
\set far '''66666666-0000-0000-0000-000000000006'''

insert into public.events (id, name, code, applications_open) values
  (:'ev', 'Travel Test', 'TRT', true),
  (:'other', 'Other', 'TRO', true);
insert into auth.users (id, email, email_confirmed_at) values
  (:org, 'org@example.edu', now()),
  (:orgother, 'orgother@example.edu', now()),
  (:east, 'east@example.edu', now()),
  (:ucsd, 'ucsd@example.edu', now()),
  (:noask, 'noask@example.edu', now()),
  (:far, 'far@example.edu', now());
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.event_roles (event_id, user_id, role) values
  (:'ev', :org, 'organizer'), (:'other', :orgother, 'organizer');

insert into public.applications (user_id, event_id, applicant_type, status, email, first_name, school, wants_travel_stipend, travel_distance, travel_region, city_of_residence) values
  (:east,  :'ev',    'hacker', 'submitted', 'east@example.edu',  'Eas', 'Example University', true,  'Over 500 miles', 'Boston, MA', 'Boston'),
  (:ucsd,  :'ev',    'hacker', 'submitted', 'ucsd@example.edu',  'Uma', 'UC San Diego',       true,  'Over 500 miles', 'New York',   'New York'),
  (:noask, :'ev',    'hacker', 'submitted', 'noask@example.edu', 'Noa', 'Example University', false, null,             null,         'Boston'),
  (:far,   :'other', 'hacker', 'submitted', 'far@example.edu',   'Far', 'Example University', true,  'From outside the US', 'Toronto', 'Toronto');

create function pg_temp.app(p_user uuid) returns uuid language sql as $$
  select id from public.applications where user_id = p_user $$;
create function pg_temp.suggest(p_school text, p_wants boolean, p_distance text, p_region text, p_city text default null) returns text language sql as $$
  select public.travel_reimbursement_suggestion('hacker', p_school, p_wants, p_distance, p_region, p_city)::text $$;


-- 1. The suggestion ------------------------------------------------------------

select pg_temp.expect('under 50 miles: $0', pg_temp.suggest('SDSU', true, 'Under 50 miles', 'San Diego'), '0');
select pg_temp.expect('50–200 miles (Southern California): $0', pg_temp.suggest('UC Irvine', true, '50–200 miles', 'Irvine, CA'), '0');
select pg_temp.expect('200–500 miles (Bay Area): $50', pg_temp.suggest('UC Berkeley', true, '200–500 miles', 'Berkeley, CA'), '50');
select pg_temp.expect('200-500 miles with a plain hyphen: $50', pg_temp.suggest('UC Berkeley', true, '200-500 miles', 'Berkeley'), '50');
select pg_temp.expect('200–500 miles but they name the East Coast: $150', pg_temp.suggest('Example University', true, '200–500 miles', 'Pittsburgh, Pennsylvania', 'Pittsburgh'), '150');
select pg_temp.expect('200–500 miles, a Bay Area city with an East Coast namesake: $50', pg_temp.suggest('Example University', true, '200–500 miles', 'Richmond, CA'), '50');
select pg_temp.expect('traveling from Indiana with a home on the East Coast: $100', pg_temp.suggest('Purdue University', true, 'Over 500 miles', 'West Lafayette, IN', 'West Windsor, NJ'), '100');
select pg_temp.expect('the same with the state spelled out: $100', pg_temp.suggest('Purdue University', true, 'Over 500 miles', 'West Lafayette, Indiana', 'Boston'), '100');
select pg_temp.expect('traveling from the East Coast with a home in California: $150', pg_temp.suggest('Example University', true, 'Over 500 miles', 'Boston, MA', 'San Jose'), '150');
select pg_temp.expect('over 500 miles, Midwest: $100', pg_temp.suggest('University of Michigan', true, 'Over 500 miles', 'Ann Arbor, Michigan'), '100');
select pg_temp.expect('over 500 miles, nothing recognisable: $100', pg_temp.suggest('Example University', true, 'Over 500 miles', 'home'), '100');
select pg_temp.expect('over 500 miles but still California (Bay Area): $50', pg_temp.suggest('Example University', true, 'Over 500 miles', 'Berkeley, CA'), '50');
select pg_temp.expect('a Bay Area city that shares an East Coast name: $50', pg_temp.suggest('Example University', true, 'Over 500 miles', 'Richmond, California'), '50');
select pg_temp.expect('and by the city alone: $50', pg_temp.suggest('Example University', true, 'Over 500 miles', 'flying', 'San Jose'), '50');
select pg_temp.expect('over 500 miles, East Coast state: $150', pg_temp.suggest('Example University', true, 'Over 500 miles', 'somewhere in north carolina'), '150');
select pg_temp.expect('over 500 miles, East Coast city: $150', pg_temp.suggest('Example University', true, 'Over 500 miles', 'Atlanta'), '150');
select pg_temp.expect('over 500 miles, East Coast from their city of residence: $150', pg_temp.suggest('Example University', true, 'Over 500 miles', 'my parents'' house', 'Philadelphia'), '150');
select pg_temp.expect('from outside the US: $150', pg_temp.suggest('University of Toronto', true, 'From outside the US', 'Toronto, Canada'), '150');
select pg_temp.expect('asked but no distance: $0', pg_temp.suggest('Example University', true, null, 'Boston'), '0');
select pg_temp.expect('UCSD: $0 whatever the distance', pg_temp.suggest('UC San Diego', true, 'From outside the US', 'Boston'), '0');
select pg_temp.expect('UCSD by its nickname: $0', pg_temp.suggest('ucsd', true, 'Over 500 miles', 'Boston'), '0');
select pg_temp.expect('UCSD spelled out: $0', pg_temp.suggest('University of California, San Diego', true, 'Over 500 miles', 'Boston'), '0');
select pg_temp.expect('University of San Diego is not UCSD', pg_temp.suggest('University of San Diego', true, '200–500 miles', 'x'), '50');
select pg_temp.expect('didn''t ask: $0', pg_temp.suggest('Example University', false, 'Over 500 miles', 'Boston'), '0');
select pg_temp.expect('didn''t answer: $0', pg_temp.suggest('Example University', null, 'Over 500 miles', 'Boston'), '0');
select pg_temp.expect('mentors: $0',
  public.travel_reimbursement_suggestion('mentor', 'Example University', true, 'Over 500 miles', 'Boston', null)::text, '0');

-- The East Coast matcher.
select pg_temp.expect('East Coast: every one of these',
  (select coalesce(string_agg(t, ' | ') filter (where not public.travel_is_east_coast(t)), 'all')
     from unnest(array['Boston, MA', 'NYC', 'new york city', 'Washington, D.C.', 'Washington DC', 'East Coast', 'New England',
       'Newark, NJ', 'Pittsburgh', 'West Virginia', 'Miami, Florida', 'Chapel Hill', 'Durham NC', 'flying from PA', 'Georgia Tech, Atlanta']) t),
  'all');
select pg_temp.expect('not East Coast: none of these',
  (select coalesce(string_agg(t, ' | ') filter (where public.travel_is_east_coast(t)), 'none')
     from unnest(array['Seattle, Washington', 'Chicago, IL', 'Austin, Texas', 'Ann Arbor', 'Portland', 'Columbia, Missouri', 'Denver, CO',
       'pa and ma''s house', 'come pick me up', 'Indianapolis', 'New Mexico', 'Yorkshire', '', 'Madison, Wisconsin']) t),
  'none');
select pg_temp.expect('East Coast: null is no', public.travel_is_east_coast(null)::text, 'false');


-- 2. Organizers read and set ---------------------------------------------------

-- Nothing saved is $0: the suggestion is a hint, never what they're promised (*_travel_only_set_amounts.sql).
select pg_temp.expect('organizer reads the event: only the hacker who can be reimbursed, at $0 until an amount is saved',
  pg_temp.val_as(:org, 'authenticated', format('select travel_reimbursements(%L)::text', :'ev')),
  format('[{"id": "%s", "override": null, "effective": 0, "suggested": 150}]', pg_temp.app(:east)));
select pg_temp.expect('organizer sets $100',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 100)::text', :'ev', pg_temp.app(:east))),
  '%"override": 100, "effective": 100, "suggested": 150%');
select pg_temp.expect('it is recorded with who set it',
  (select amount || ' by ' || set_by from public.travel_reimbursement_overrides where application_id = pg_temp.app(:east)),
  '100 by 66666666-0000-0000-0000-000000000001');
select pg_temp.expect('organizer sets a custom amount',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 75)::text', :'ev', pg_temp.app(:east))),
  '%"override": 75, "effective": 75,%');
select pg_temp.expect('organizer sets none: 0 is an override, not the suggestion',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 0)::text', :'ev', pg_temp.app(:east))),
  '%"override": 0, "effective": 0, "suggested": 150%');
select pg_temp.expect('the read shows it',
  pg_temp.val_as(:org, 'authenticated', format('select travel_reimbursements(%L)::text', :'ev')), '%"override": 0, "effective": 0,%');
select pg_temp.expect('organizer sets the suggested amount: saved like any other',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 150)::text', :'ev', pg_temp.app(:east))),
  '%"override": 150, "effective": 150, "suggested": 150%');
select pg_temp.expect('null removes the saved amount, which is $0, not the suggestion',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, null)::text', :'ev', pg_temp.app(:east))),
  '%"override": null, "effective": 0, "suggested": 150%');
select pg_temp.expect('and removes the row', (select count(*)::text from public.travel_reimbursement_overrides), '0');
select pg_temp.expect('a negative amount is refused',
  pg_temp.as_req(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, -5)', :'ev', pg_temp.app(:east))), '22023: %');
select pg_temp.expect('an amount over 1000 is refused',
  pg_temp.as_req(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 1500)', :'ev', pg_temp.app(:east))), '22023: %');

-- The suggestion follows an edit to the application; a saved amount doesn't.
update public.applications set travel_region = 'Chicago', city_of_residence = 'Chicago' where user_id = :east;
select pg_temp.expect('suggestion follows the application',
  pg_temp.val_as(:org, 'authenticated', format('select travel_reimbursements(%L)::text', :'ev')), '%"override": null, "effective": 0, "suggested": 100%');
select pg_temp.expect('organizer sets $150',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 150)::text', :'ev', pg_temp.app(:east))), '%"effective": 150,%');
-- Once they stop being eligible (their school is corrected to UCSD), the override no longer counts.
update public.applications set school = 'UCSD' where user_id = :east;
select pg_temp.expect('an override on someone no longer eligible is ignored',
  pg_temp.val_as(:org, 'authenticated', format('select travel_reimbursements(%L)::text', :'ev')), '[]');
update public.applications set school = 'Example University' where user_id = :east;

-- Exceptions (*_travel_organizer_exception.sql): an organizer gives an amount to a hacker who
-- couldn't otherwise get one. It counts whatever the application says; $0 or null removes it.
select pg_temp.expect('a UCSD hacker who asked can be given one as an exception',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 50)::text', :'ev', pg_temp.app(:ucsd))),
  '%"override": 50, "effective": 50, "suggested": 0%');
select pg_temp.expect('so can a hacker who didn''t ask',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 50)::text', :'ev', pg_temp.app(:noask))),
  '%"override": 50, "effective": 50, "suggested": 0%');
select pg_temp.expect('those two are saved as exceptions; the one who could be reimbursed isn''t',
  (select string_agg(a.first_name || '=' || o.exception, ',' order by a.first_name)
     from public.travel_reimbursement_overrides o join public.applications a on a.id = o.application_id),
  'Eas=false,Noa=true,Uma=true');
select pg_temp.expect('the read lists all three',
  pg_temp.val_as(:org, 'authenticated', format('select jsonb_array_length(travel_reimbursements(%L))::text', :'ev')), '3');
select pg_temp.expect('the email function''s read gives the exception''s amount',
  (select effective::text from public.travel_reimbursement_rows(:'ev', array[pg_temp.app(:ucsd)])), '50');
select pg_temp.expect('an exception set to $0 is removed, not kept as "none"',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 0)::text', :'ev', pg_temp.app(:noask))),
  '%"override": null, "effective": 0, "suggested": 0%');
select pg_temp.expect('so they drop off the list (never told "we weren''t able to offer you one")',
  (pg_temp.val_as(:org, 'authenticated', format('select travel_reimbursements(%L)::text', :'ev')) not like '%' || pg_temp.app(:noask) || '%')::text, 'true');
select pg_temp.expect('null removes an exception too',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, null)::text', :'ev', pg_temp.app(:ucsd))),
  '%"override": null, "effective": 0, "suggested": 0%');
select pg_temp.expect('no exceptions left', (select count(*)::text from public.travel_reimbursement_overrides where exception), '0');
\set mentor '''66666666-0000-0000-0000-000000000007'''
insert into auth.users (id, email, email_confirmed_at) values (:mentor, 'mentor@example.edu', now());
insert into public.profiles (id, email) values (:mentor, 'mentor@example.edu');
insert into public.applications (user_id, event_id, applicant_type, status, email, first_name, school, wants_travel_stipend,
                                 organization, role_title, linkedin_url, ucsd_affiliation, acknowledged_onsite_mentoring) values
  (:mentor, :'ev', 'mentor', 'submitted', 'mentor@example.edu', 'Men', 'Example University', true,
   'Example Co', 'Engineer', 'https://www.linkedin.com/in/example', 'none', true);
select pg_temp.expect('a mentor still can''t be given one',
  pg_temp.as_req(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 50)', :'ev', pg_temp.app(:mentor))), '23514: %');


-- 3. Applicants and anon -------------------------------------------------------

select pg_temp.expect('applicant can''t read the overrides table',
  pg_temp.as_req(:east, 'authenticated', 'select * from travel_reimbursement_overrides'), '42501: %');
select pg_temp.expect('applicant can''t write the overrides table',
  pg_temp.as_req(:east, 'authenticated', format('insert into travel_reimbursement_overrides (application_id, amount) values (%L, 1000)', pg_temp.app(:east))), '42501: %');
select pg_temp.expect('applicant can''t update it either',
  pg_temp.as_req(:east, 'authenticated', 'update travel_reimbursement_overrides set amount = 1000'), '42501: %');
select pg_temp.expect('applicant can''t delete from it',
  pg_temp.as_req(:east, 'authenticated', 'delete from travel_reimbursement_overrides'), '42501: %');
select pg_temp.expect('applicant can''t call travel_reimbursements',
  pg_temp.as_req(:east, 'authenticated', format('select travel_reimbursements(%L)', :'ev')), 'P0001: Not authorized');
select pg_temp.expect('applicant can''t set their own amount',
  pg_temp.as_req(:east, 'authenticated', format('select set_travel_reimbursement(%L, %L, 1000)', :'ev', pg_temp.app(:east))), 'P0001: Not authorized');
select pg_temp.expect('applicant can''t call the internal read',
  pg_temp.as_req(:east, 'authenticated', format('select * from travel_reimbursement_rows(%L)', :'ev')), '42501: %');
select pg_temp.expect('applicant can''t call the suggestion',
  pg_temp.as_req(:east, 'authenticated', $q$select travel_reimbursement_suggestion('hacker', 'x', true, 'Over 500 miles', 'Boston', null)$q$), '42501: %');
select pg_temp.expect('anon can''t read the overrides table',
  pg_temp.as_req(null, 'anon', 'select * from travel_reimbursement_overrides'), '42501: %');
select pg_temp.expect('anon can''t write the overrides table',
  pg_temp.as_req(null, 'anon', format('insert into travel_reimbursement_overrides (application_id, amount) values (%L, 1000)', pg_temp.app(:east))), '42501: %');
select pg_temp.expect('anon can''t call travel_reimbursements',
  pg_temp.as_req(null, 'anon', format('select travel_reimbursements(%L)', :'ev')), '42501: %');
select pg_temp.expect('anon can''t set an amount',
  pg_temp.as_req(null, 'anon', format('select set_travel_reimbursement(%L, %L, 1000)', :'ev', pg_temp.app(:east))), '42501: %');
select pg_temp.expect('anon can''t call the internal read',
  pg_temp.as_req(null, 'anon', format('select * from travel_reimbursement_rows(%L)', :'ev')), '42501: %');
select pg_temp.expect('nothing changed', (select amount::text from public.travel_reimbursement_overrides where application_id = pg_temp.app(:east)), '150');


-- 4. Event isolation -----------------------------------------------------------

select pg_temp.expect('another event''s organizer can''t read this event',
  pg_temp.as_req(:orgother, 'authenticated', format('select travel_reimbursements(%L)', :'ev')), 'P0001: Not authorized');
select pg_temp.expect('nor set in this event',
  pg_temp.as_req(:orgother, 'authenticated', format('select set_travel_reimbursement(%L, %L, 0)', :'ev', pg_temp.app(:east))), 'P0001: Not authorized');
select pg_temp.expect('nor reach this event''s application through their own event',
  pg_temp.as_req(:orgother, 'authenticated', format('select set_travel_reimbursement(%L, %L, 0)', :'other', pg_temp.app(:east))), 'P0002: %');
select pg_temp.expect('this event''s organizer can''t set another event''s application',
  pg_temp.as_req(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 0)', :'ev', pg_temp.app(:far))), 'P0002: %');
select pg_temp.expect('still $150', (select amount::text from public.travel_reimbursement_overrides where application_id = pg_temp.app(:east)), '150');
select pg_temp.expect('each organizer reads only their own event',
  pg_temp.val_as(:orgother, 'authenticated', format('select travel_reimbursements(%L)::text', :'other')),
  format('[{"id": "%s", "override": null, "effective": 0, "suggested": 150}]', pg_temp.app(:far)));
select pg_temp.expect('this event''s read has no row from the other event',
  pg_temp.val_as(:org, 'authenticated', format('select travel_reimbursements(%L)::text', :'ev')),
  format('[{"id": "%s", "override": 150, "effective": 150, "suggested": 100}]', pg_temp.app(:east)));


-- 5. The service role (send-email) ---------------------------------------------

select pg_temp.expect('service role reads amounts for the ids it is sending to, in that event only',
  pg_temp.val_as(null, 'service_role', format($q$select string_agg(id || ':' || effective, ',') from travel_reimbursement_rows(%L, array[%L, %L, %L]::uuid[])$q$,
    :'ev', pg_temp.app(:east), pg_temp.app(:ucsd), pg_temp.app(:far))),
  pg_temp.app(:east) || ':150');

select pg_temp.expect('service role reads $0 for someone with nothing saved',
  pg_temp.val_as(null, 'service_role', format($q$select string_agg(id || ':' || effective, ',') from travel_reimbursement_rows(%L, array[%L]::uuid[])$q$,
    :'other', pg_temp.app(:far))),
  pg_temp.app(:far) || ':0');


-- 6. The change to "only a saved amount counts" (*_travel_only_set_amounts.sql) --------------------
-- A database as it was before that migration: the old rule (the saved amount, else the suggestion) and
-- applications in every state. Then the migration's own file runs, and the amounts are compared.

\set mig '00000000-0000-0000-0000-00000000f003'
insert into public.events (id, name, code, applications_open) values (:'mig', 'Travel Migration Test', 'TRM', true);
insert into auth.users (id, email, email_confirmed_at)
  select ('77777777-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid, 'mig' || n || '@example.edu', now() from generate_series(1, 14) n;
insert into public.profiles (id, email) select id, email from auth.users where email like 'mig%';
create function pg_temp.mig(n int) returns uuid language sql as $$
  select id from public.applications where email = 'mig' || n || '@example.edu' $$;

insert into public.applications (user_id, event_id, applicant_type, status, decision, email, first_name, school, wants_travel_stipend, travel_distance, travel_region)
select ('77777777-0000-0000-0000-0000000000' || lpad(v.n::text, 2, '0'))::uuid, :'mig', v.kind, v.status, v.decision, 'mig' || v.n || '@example.edu', 'M' || v.n, v.school, true, v.distance, v.region
from (values
  ( 1, 'hacker', 'submitted',  'accepted',   'Example University', 'From outside the US', 'Toronto'),      -- staged to accept, suggested 150, nothing saved
  ( 2, 'hacker', 'accepted',   'accepted',   'Example University', 'Over 500 miles',      'Chicago'),      -- released, suggested 100, nothing saved
  ( 3, 'hacker', 'accepted',   'accepted',   'Example University', '200–500 miles',       'Berkeley, CA'), -- released, suggested 50, nothing saved
  ( 4, 'hacker', 'accepted',   'accepted',   'Example University', 'From outside the US', 'Toronto'),      -- suggested 150, organizer saved 50
  ( 5, 'hacker', 'submitted',  'accepted',   'Example University', 'Over 500 miles',      'Chicago'),      -- suggested 100, organizer saved None (0)
  ( 6, 'hacker', 'accepted',   'accepted',   'Example University', 'Under 50 miles',      'San Diego'),    -- asked, suggested 0, nothing saved
  ( 7, 'hacker', 'submitted',  'waitlisted', 'Example University', 'Over 500 miles',      'Chicago'),      -- waitlisted, suggested 100
  ( 8, 'hacker', 'submitted',  null,         'Example University', 'From outside the US', 'Toronto'),      -- undecided, suggested 150
  ( 9, 'hacker', 'submitted',  'rejected',   'Example University', 'From outside the US', 'Toronto'),      -- picked to reject
  (10, 'hacker', 'draft',      null,         'Example University', 'From outside the US', 'Toronto'),      -- never submitted
  (11, 'hacker', 'accepted',   'accepted',   'UC San Diego',       'From outside the US', 'Toronto'),      -- UCSD: can't get one
  (13, 'hacker', 'accepted',   'accepted',   'Example University', 'From outside the US', 'Toronto'),      -- suggested 150, withdrawn below
  (14, 'hacker', 'accepted',   'accepted',   'Example University', 'Over 500 miles',      'Chicago')       -- suggested 100, organizer saved a custom 75
) as v(n, kind, status, decision, school, distance, region);
-- Not a hacker.
insert into public.applications (user_id, event_id, applicant_type, status, decision, email, first_name, school, wants_travel_stipend, travel_distance, travel_region,
                                 organization, role_title, linkedin_url, ucsd_affiliation, acknowledged_onsite_mentoring)
values ('77777777-0000-0000-0000-000000000012', :'mig', 'mentor', 'accepted', 'accepted', 'mig12@example.edu', 'M12', 'Example University', true, 'From outside the US', 'Toronto',
        'O', 'R', 'https://l', 'none', true);
update public.applications set status = 'withdrawn', withdrawn_at = now(), withdrawn_from_status = 'accepted' where id = pg_temp.mig(13);
insert into public.travel_reimbursement_overrides (application_id, amount, set_by) values
  (pg_temp.mig(4), 50, :org), (pg_temp.mig(5), 0, :org), (pg_temp.mig(14), 75, :org);

-- The rule as it was (migration *_travel_reimbursement.sql, word for word).
create or replace function public.travel_reimbursement_rows(p_event_id uuid, p_ids uuid[] default null)
  returns table(id uuid, suggested integer, override integer, effective integer)
  language sql stable
  set search_path to ''
as $$
  select a.id, s.suggested, o.amount, coalesce(o.amount, s.suggested)
    from public.applications a
    cross join lateral (
      select public.travel_reimbursement_suggestion(
               a.applicant_type, a.school, a.wants_travel_stipend, a.travel_distance, a.travel_region, a.city_of_residence
             ) as suggested
    ) s
    left join public.travel_reimbursement_overrides o on o.application_id = a.id
   where a.event_id = p_event_id
     and (p_ids is null or a.id = any(p_ids))
     and public.travel_reimbursement_eligible(a.applicant_type, a.school, a.wants_travel_stipend)
$$;

-- What the console's counter shows (travelCounts in src/organizer/travel.ts): accepted hackers, staged
-- or released, by amount. "50:2,75:1,100:1,150:1" style.
create function pg_temp.counter(p_event uuid) returns text language sql as $$
  select coalesce(string_agg(amount || ':' || n, ',' order by amount), 'none') from (
    select r.effective as amount, count(*) as n
      from public.travel_reimbursement_rows(p_event) r join public.applications a on a.id = r.id
     where a.applicant_type = 'hacker' and a.status not in ('draft', 'withdrawn')
       and coalesce(a.decision, a.status) = 'accepted' and r.effective > 0
     group by r.effective) c $$;
-- Every accepted application's amount, one by one (a withdrawn application isn't accepted).
create function pg_temp.amounts(p_event uuid) returns text language sql as $$
  select string_agg(a.first_name || '=' || r.effective, ',' order by a.email)
    from public.travel_reimbursement_rows(p_event) r join public.applications a on a.id = r.id
   where a.status not in ('draft', 'withdrawn') and (a.status = 'accepted' or a.decision = 'accepted') $$;

select pg_temp.expect('before: the counter', pg_temp.counter(:'mig'), '50:2,75:1,100:1,150:1');
create temp table before_migration as
  select pg_temp.counter(:'mig') as counter, pg_temp.amounts(:'mig') as amounts,
         (select count(*) from public.travel_reimbursement_overrides) as saved;

set client_min_messages = warning;
\ir ../migrations/20261214060000_travel_only_set_amounts.sql
set client_min_messages = notice;

select pg_temp.expect('after: the counter is identical', pg_temp.counter(:'mig'), (select counter from before_migration));
select pg_temp.expect('after: every accepted hacker''s amount is identical', pg_temp.amounts(:'mig'), (select amounts from before_migration));
select pg_temp.expect('exactly the three accepted hackers on the suggestion got a saved amount',
  (select string_agg(a.first_name || '=' || o.amount || '/' || coalesce(o.set_by::text, 'nobody'), ',' order by a.email)
     from public.travel_reimbursement_overrides o join public.applications a on a.id = o.application_id
    where a.event_id = :'mig' and o.set_by is null),
  'M1=150/nobody,M2=100/nobody,M3=50/nobody');
select pg_temp.expect('three rows more, no others', (select count(*)::text from public.travel_reimbursement_overrides),
  ((select saved from before_migration) + 3)::text);
select pg_temp.expect('amounts an organizer saved are untouched',
  (select string_agg(a.first_name || '=' || o.amount, ',' order by a.email) from public.travel_reimbursement_overrides o
     join public.applications a on a.id = o.application_id where a.event_id = :'mig' and o.set_by is not null),
  'M14=75,M4=50,M5=0');
select pg_temp.expect('an explicit None stays $0',
  (select effective::text from public.travel_reimbursement_rows(:'mig', array[pg_temp.mig(5)])), '0');
select pg_temp.expect('an accepted asker with a $0 suggestion and nothing saved gets $0, and no row',
  (select effective || '/' || coalesce(override::text, 'null') from public.travel_reimbursement_rows(:'mig', array[pg_temp.mig(6)])), '0/null');
select pg_temp.expect('waitlisted, undecided, rejected, draft and withdrawn applications got no row and are $0',
  (select string_agg(a.first_name || '=' || r.effective || '/' || coalesce(r.override::text, 'null'), ',' order by a.email)
     from public.travel_reimbursement_rows(:'mig') r join public.applications a on a.id = r.id
    where a.first_name in ('M7', 'M8', 'M9', 'M10', 'M13')),
  'M10=0/null,M13=0/null,M7=0/null,M8=0/null,M9=0/null');
select pg_temp.expect('the other events'' undecided hacker is $0 too',
  (select effective::text from public.travel_reimbursement_rows(:'other', array[pg_temp.app(:far)])), '0');

-- Accepted later: still $0 until an organizer saves an amount.
update public.applications set decision = 'accepted' where id = pg_temp.mig(7);
select pg_temp.expect('a waitlisted asker (suggested $100) accepted afterwards gets $0',
  (select effective || '/' || suggested from public.travel_reimbursement_rows(:'mig', array[pg_temp.mig(7)])), '0/100');

-- Running the migration again, even with someone newly accepted and unset, saves nothing more.
create temp table after_migration as
  select pg_temp.amounts(:'mig') as amounts, (select count(*) from public.travel_reimbursement_overrides) as saved;
set client_min_messages = warning;
\ir ../migrations/20261214060000_travel_only_set_amounts.sql
\ir ../migrations/20261214060000_travel_only_set_amounts.sql
set client_min_messages = notice;
select pg_temp.expect('re-running: no new rows', (select count(*)::text from public.travel_reimbursement_overrides), (select saved::text from after_migration));
select pg_temp.expect('re-running: amounts unchanged, the later accept still $0', pg_temp.amounts(:'mig'), (select amounts from after_migration));
insert into public.event_roles (event_id, user_id, role) values (:'mig', :org, 'organizer');
select pg_temp.expect('an organizer saving $100 for them makes it $100',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 100)::text', :'mig', pg_temp.mig(7))),
  '%"override": 100, "effective": 100, "suggested": 100%');
select pg_temp.expect('the function is still closed to applicants and anon',
  pg_temp.as_req(:east, 'authenticated', format('select * from travel_reimbursement_rows(%L)', :'mig')) || ' | ' ||
  pg_temp.as_req(null, 'anon', format('select * from travel_reimbursement_rows(%L)', :'mig')), '42501: % | 42501: %');


-- Deleting the application takes its override with it.
create temp table east_app as select pg_temp.app(:east) as id;
delete from public.applications where user_id = :east;
select pg_temp.expect('override deleted with the application',
  (select count(*)::text from public.travel_reimbursement_overrides where application_id = (select id from east_app)), '0');
