-- my_travel_reimbursement (migration *_my_travel_reimbursement.sql): a hacker reads their own travel
-- reimbursement amount, only once their acceptance is released and only when an organizer saved an
-- amount above $0. Nobody can read anyone else's. Run with supabase/tests/run.sh.
\set ON_ERROR_STOP on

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
  return coalesce(v, 'null');
end $$;
create function pg_temp.expect(label text, got text, want text) returns void language plpgsql as $$
begin
  if got like want then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %: got [%], want [%]', label, got, want; end if;
end $$;

\set ev '00000000-0000-0000-0000-00000000a001'
\set other '00000000-0000-0000-0000-00000000a002'
\set org '''99999999-0000-0000-0000-000000000001'''
\set amy '''99999999-0000-0000-0000-000000000011'''
\set ben '''99999999-0000-0000-0000-000000000012'''
\set cat '''99999999-0000-0000-0000-000000000013'''
\set dan '''99999999-0000-0000-0000-000000000014'''
\set eve '''99999999-0000-0000-0000-000000000015'''
\set fay '''99999999-0000-0000-0000-000000000016'''
\set gus '''99999999-0000-0000-0000-000000000017'''
\set hal '''99999999-0000-0000-0000-000000000018'''
\set ivy '''99999999-0000-0000-0000-000000000019'''

insert into public.events (id, name, code, applications_open) values (:'ev', 'My Travel Test', 'MTT', true), (:'other', 'Other', 'MTO', true);
insert into auth.users (id, email, email_confirmed_at)
  select id::uuid, name || '@example.edu', now() from (values
    (:org, 'org'), (:amy, 'amy'), (:ben, 'ben'), (:cat, 'cat'), (:dan, 'dan'), (:eve, 'eve'), (:fay, 'fay'), (:gus, 'gus'), (:hal, 'hal'), (:ivy, 'ivy')) v(id, name);
insert into public.profiles (id, email) select id, email from auth.users where email like '%@example.edu';
insert into public.event_roles (event_id, user_id, role) values (:'ev', :org, 'organizer');

-- Everyone asked for travel reimbursement and is suggested $150; all start submitted and undecided.
insert into public.applications (user_id, event_id, applicant_type, status, email, first_name, school, wants_travel_stipend, travel_distance, travel_region)
select id::uuid, :'ev', 'hacker', 'submitted', name || '@example.edu', name, school, true, 'From outside the US', 'Toronto' from (values
  (:amy, 'amy', 'Example University'),   -- accepted, $100 saved
  (:ben, 'ben', 'Example University'),   -- accepted, nothing saved
  (:cat, 'cat', 'Example University'),   -- accepted, $0 saved
  (:dan, 'dan', 'Example University'),   -- waitlisted, $100 saved
  (:eve, 'eve', 'Example University'),   -- rejected, $100 saved
  (:fay, 'fay', 'Example University'),   -- accepted then withdrawn, $100 saved
  (:gus, 'gus', 'Example University'),   -- under review, $100 saved
  (:hal, 'hal', 'UC San Diego')          -- accepted, UCSD: can't be reimbursed
) v(id, name, school);
create function pg_temp.app(p_user uuid) returns uuid language sql as $$ select id from public.applications where user_id = p_user $$;
insert into public.travel_reimbursement_overrides (application_id, amount, set_by)
  select pg_temp.app(u), amount, :org from (values (:amy::uuid, 100), (:cat, 0), (:dan, 100), (:eve, 100), (:fay, 100), (:gus, 100)) v(u, amount);

create function pg_temp.mine(p_user uuid, p_event uuid) returns text language sql as $$
  select pg_temp.val_as(p_user, 'authenticated', format('select my_travel_reimbursement(%L)::text', p_event)) $$;
create function pg_temp.as_org(p_sql text) returns text language sql as $$
  select pg_temp.val_as('99999999-0000-0000-0000-000000000001', 'authenticated', p_sql) $$;


-- 1. Not before the decision is released --------------------------------------------------

select pg_temp.expect('organizer stages the decisions',
  pg_temp.as_org(format($q$select 'ok' from (select stage_decisions(%1$L, array(select id from applications where event_id = %1$L and first_name in ('amy', 'ben', 'cat', 'fay', 'hal')), 'accepted')) s$q$, :'ev')) || '/' ||
  pg_temp.as_org(format($q$select 'ok' from (select stage_decisions(%1$L, array(select id from applications where event_id = %1$L and first_name = 'dan'), 'waitlisted')) s$q$, :'ev')) || '/' ||
  pg_temp.as_org(format($q$select 'ok' from (select stage_decisions(%1$L, array(select id from applications where event_id = %1$L and first_name = 'eve'), 'rejected')) s$q$, :'ev')),
  'ok/ok/ok');
select pg_temp.expect('staged to accept with $100 saved, not released: nothing yet', pg_temp.mine(:amy, :'ev'), 'null');
select pg_temp.expect('still shows as submitted to them', (select status from public.applications where user_id = :amy), 'submitted');


-- 2. After release: their own amount, and only that -------------------------------------------

select pg_temp.expect('organizer releases', pg_temp.as_org(format($q$select 'ok' from (select count(*) from release_decisions(%L)) r$q$, :'ev')), 'ok');
select pg_temp.expect('statuses after the release',
  (select string_agg(first_name || '=' || status, ',' order by first_name) from public.applications where event_id = :'ev'),
  'amy=accepted,ben=accepted,cat=accepted,dan=waitlisted,eve=rejected,fay=accepted,gus=submitted,hal=accepted');

select pg_temp.expect('accepted with $100 saved: sees 100', pg_temp.mine(:amy, :'ev'), '100');
select pg_temp.expect('accepted with nothing saved: null (the $150 suggestion is never shown)', pg_temp.mine(:ben, :'ev'), 'null');
select pg_temp.expect('accepted with $0 saved: null', pg_temp.mine(:cat, :'ev'), 'null');
select pg_temp.expect('waitlisted with $100 saved: null', pg_temp.mine(:dan, :'ev'), 'null');
select pg_temp.expect('rejected with $100 saved: null', pg_temp.mine(:eve, :'ev'), 'null');
select pg_temp.expect('under review with $100 saved: null', pg_temp.mine(:gus, :'ev'), 'null');
select pg_temp.expect('accepted UCSD hacker: null', pg_temp.mine(:hal, :'ev'), 'null');

select pg_temp.expect('organizer withdraws an accepted hacker',
  pg_temp.as_org(format($q$select 'ok' from (select withdraw_application(%L, %L)) w$q$, :'ev', pg_temp.app(:fay))), 'ok');
select pg_temp.expect('withdrawn with $100 saved: null', pg_temp.mine(:fay, :'ev'), 'null');


-- 3. Nobody else's ----------------------------------------------------------------------

select pg_temp.expect('someone with no application: null', pg_temp.mine(:ivy, :'ev'), 'null');
select pg_temp.expect('the organizer (no application of their own): null', pg_temp.mine(:org, :'ev'), 'null');
select pg_temp.expect('their amount at another event: null', pg_temp.mine(:amy, :'other'), 'null');
select pg_temp.expect('there is no way to name another application or user',
  pg_temp.val_as(:ben, 'authenticated', format('select my_travel_reimbursement(%L, %L)::text', :'ev', pg_temp.app(:amy))), '42883: %');
select pg_temp.expect('another hacker still can''t read the amounts any other way',
  pg_temp.val_as(:ben, 'authenticated', 'select count(*)::text from travel_reimbursement_overrides') || ' | ' ||
  pg_temp.val_as(:ben, 'authenticated', format('select count(*)::text from travel_reimbursement_rows(%L)', :'ev')) || ' | ' ||
  pg_temp.val_as(:ben, 'authenticated', format('select travel_reimbursements(%L)::text', :'ev')),
  '42501: % | 42501: % | P0001: Not authorized');
select pg_temp.expect('anon can''t call it', pg_temp.val_as(null, 'anon', format('select my_travel_reimbursement(%L)::text', :'ev')), '42501: %');
select pg_temp.expect('signed in with no user id: null',
  pg_temp.val_as(null, 'authenticated', format('select my_travel_reimbursement(%L)::text', :'ev')), 'null');
select pg_temp.expect('a null event: null', pg_temp.val_as(:amy, 'authenticated', 'select my_travel_reimbursement(null)::text'), 'null');


-- 4. It follows what organizers save -------------------------------------------------------

select pg_temp.expect('organizer changes amy to $150 and saves $50 for ben',
  pg_temp.as_org(format($q$select 'ok' from (select set_travel_reimbursement(%1$L, %2$L, 150), set_travel_reimbursement(%1$L, %3$L, 50)) s$q$, :'ev', pg_temp.app(:amy), pg_temp.app(:ben))), 'ok');
select pg_temp.expect('amy sees 150', pg_temp.mine(:amy, :'ev'), '150');
select pg_temp.expect('ben sees 50', pg_temp.mine(:ben, :'ev'), '50');
select pg_temp.expect('organizer sets amy to None',
  pg_temp.as_org(format($q$select 'ok' from (select set_travel_reimbursement(%L, %L, 0)) s$q$, :'ev', pg_temp.app(:amy))), 'ok');
select pg_temp.expect('amy sees nothing again', pg_temp.mine(:amy, :'ev'), 'null');
-- No longer able to be reimbursed (their school is corrected to UCSD): the saved amount stops counting.
update public.applications set school = 'UCSD' where user_id = :ben;
select pg_temp.expect('a saved amount on someone who can no longer be reimbursed: null', pg_temp.mine(:ben, :'ev'), 'null');
-- An exception (*_travel_organizer_exception.sql): an organizer gives the accepted UCSD hacker $50.
select pg_temp.expect('organizer gives hal (UCSD) $50 as an exception',
  pg_temp.as_org(format($q$select 'ok' from (select set_travel_reimbursement(%L, %L, 50)) s$q$, :'ev', pg_temp.app(:hal))), 'ok');
select pg_temp.expect('hal sees 50', pg_temp.mine(:hal, :'ev'), '50');
select pg_temp.expect('organizer sets hal back to None',
  pg_temp.as_org(format($q$select 'ok' from (select set_travel_reimbursement(%L, %L, 0)) s$q$, :'ev', pg_temp.app(:hal))), 'ok');
select pg_temp.expect('hal sees nothing again', pg_temp.mine(:hal, :'ev'), 'null');
