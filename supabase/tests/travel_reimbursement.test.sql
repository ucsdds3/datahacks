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

select pg_temp.expect('organizer reads the event: only the hacker who can be reimbursed',
  pg_temp.val_as(:org, 'authenticated', format('select travel_reimbursements(%L)::text', :'ev')),
  format('[{"id": "%s", "override": null, "effective": 150, "suggested": 150}]', pg_temp.app(:east)));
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
select pg_temp.expect('null goes back to the suggestion',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, null)::text', :'ev', pg_temp.app(:east))),
  '%"override": null, "effective": 150, "suggested": 150%');
select pg_temp.expect('and removes the row', (select count(*)::text from public.travel_reimbursement_overrides), '0');
select pg_temp.expect('a negative amount is refused',
  pg_temp.as_req(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, -5)', :'ev', pg_temp.app(:east))), '22023: %');
select pg_temp.expect('an amount over 1000 is refused',
  pg_temp.as_req(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 1500)', :'ev', pg_temp.app(:east))), '22023: %');
select pg_temp.expect('a UCSD hacker can''t be given one',
  pg_temp.as_req(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 50)', :'ev', pg_temp.app(:ucsd))), '23514: %');
select pg_temp.expect('nor one who didn''t ask',
  pg_temp.as_req(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 50)', :'ev', pg_temp.app(:noask))), '23514: %');

-- The suggestion follows an edit to the application; an override doesn't.
update public.applications set travel_region = 'Chicago', city_of_residence = 'Chicago' where user_id = :east;
select pg_temp.expect('suggestion follows the application',
  pg_temp.val_as(:org, 'authenticated', format('select travel_reimbursements(%L)::text', :'ev')), '%"override": null, "effective": 100, "suggested": 100%');
select pg_temp.expect('organizer sets $150',
  pg_temp.val_as(:org, 'authenticated', format('select set_travel_reimbursement(%L, %L, 150)::text', :'ev', pg_temp.app(:east))), '%"effective": 150,%');
-- Once they stop being eligible (their school is corrected to UCSD), the override no longer counts.
update public.applications set school = 'UCSD' where user_id = :east;
select pg_temp.expect('an override on someone no longer eligible is ignored',
  pg_temp.val_as(:org, 'authenticated', format('select travel_reimbursements(%L)::text', :'ev')), '[]');
update public.applications set school = 'Example University' where user_id = :east;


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
  format('[{"id": "%s", "override": null, "effective": 150, "suggested": 150}]', pg_temp.app(:far)));
select pg_temp.expect('this event''s read has no row from the other event',
  pg_temp.val_as(:org, 'authenticated', format('select travel_reimbursements(%L)::text', :'ev')),
  format('[{"id": "%s", "override": 150, "effective": 150, "suggested": 100}]', pg_temp.app(:east)));


-- 5. The service role (send-email) ---------------------------------------------

select pg_temp.expect('service role reads amounts for the ids it is sending to, in that event only',
  pg_temp.val_as(null, 'service_role', format($q$select string_agg(id || ':' || effective, ',') from travel_reimbursement_rows(%L, array[%L, %L, %L]::uuid[])$q$,
    :'ev', pg_temp.app(:east), pg_temp.app(:ucsd), pg_temp.app(:far))),
  pg_temp.app(:east) || ':150');

-- Deleting the application takes its override with it.
delete from public.applications where user_id = :east;
select pg_temp.expect('override deleted with the application', (select count(*)::text from public.travel_reimbursement_overrides), '0');
