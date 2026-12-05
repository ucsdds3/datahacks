-- 18 by the event, not by the day they apply (migration *_age_by_event_date.sql).
-- Run with supabase/tests/run.sh. Each check prints PASS or raises FAIL.
\set ON_ERROR_STOP on

create function pg_temp.expect(label text, got text, want text) returns void language plpgsql as $$
begin
  if got like want then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %: got [%], want [%]', label, got, want; end if;
end $$;
-- Runs one statement, returning 'ok' or 'SQLSTATE: message'.
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
declare v text := 'ok';
begin
  begin
    execute p_sql;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  return v;
end $$;
-- A hacker application (no account) to an event with a birthdate: 'ok' or the error.
create function pg_temp.apply(p_event uuid, p_birthdate date) returns text language sql as $$
  select pg_temp.try(format($q$insert into public.applications (event_id, applicant_type, status, first_name, birthdate)
                               values (%L, 'hacker', 'submitted', 'Test', %L)$q$, p_event, p_birthdate)) $$;
-- Runs one statement as a signed-in applicant (as applications_open.test.sql does).
create function pg_temp.as_user(p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v := pg_temp.try(p_sql);
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;

\set dh '00000000-0000-0000-0000-00000000a901'
\set late '00000000-0000-0000-0000-00000000a902'
\set feb28 '00000000-0000-0000-0000-00000000a903'
\set feb29 '00000000-0000-0000-0000-00000000a904'
\set soon '00000000-0000-0000-0000-00000000a905'
\set nostart '00000000-0000-0000-0000-00000000a906'
\set hk '''99999999-0000-0000-0000-00000000a901'''

-- Doors open 8:00 AM Pacific on the first day, as for DataHacks 2027.
insert into public.events (id, name, code, applications_open, starts_at) values
  (:'dh',      'Age Test',          'AGE1', true, '2027-01-16 08:00-08'),
  -- 5:00 PM Pacific on January 15 is already January 16 in UTC.
  (:'late',    'Evening Start',     'AGE2', true, '2027-01-16 01:00+00'),
  (:'feb28',   'February 28 Start', 'AGE3', true, '2026-02-28 09:00-08'),
  (:'feb29',   'Leap Day Start',    'AGE4', true, '2028-02-29 09:00-08'),
  (:'soon',    'Next Month',        'AGE5', true, ((current_date + 30)::text || ' 09:00')::timestamp at time zone 'America/Los_Angeles'),
  (:'nostart', 'No Date Yet',       'AGE6', true, null);

-- 1. The day: 18 on the event's first day (Pacific) is old enough.
select pg_temp.expect('turns 18 on January 16, 2027: allowed', pg_temp.apply(:'dh', '2009-01-16'), 'ok');
select pg_temp.expect('turns 18 on January 17, 2027: refused, in words for people',
  pg_temp.apply(:'dh', '2009-01-17'), '23514: You need to be 18 or older by January 16, 2027.');
select pg_temp.expect('older is allowed', pg_temp.apply(:'dh', '2001-07-04'), 'ok');
select pg_temp.expect('the day is the Pacific date of the start, not UTC''s',
  pg_temp.apply(:'late', '2009-01-16'), '23514: You need to be 18 or older by January 15, 2027.');
select pg_temp.expect('and the day before it is fine there', pg_temp.apply(:'late', '2009-01-15'), 'ok');

-- 2. What changed: under 18 today, 18 by the event.
select pg_temp.expect('under 18 today but 18 on the first day: allowed',
  pg_temp.apply(:'soon', (current_date + 30 - interval '18 years')::date), 'ok');
select pg_temp.expect('18 the day after the first day: refused',
  pg_temp.apply(:'soon', (current_date + 31 - interval '18 years')::date), '23514: You need to be 18 or older by %.');

-- 3. Born on February 29: 18 on February 28 in a year without one, as at check-in.
select pg_temp.expect('born Feb 29, 2008, event Feb 28, 2026: allowed', pg_temp.apply(:'feb28', '2008-02-29'), 'ok');
select pg_temp.expect('born Mar 1, 2008, event Feb 28, 2026: refused',
  pg_temp.apply(:'feb28', '2008-03-01'), '23514: You need to be 18 or older by February 28, 2026.');
select pg_temp.expect('agrees with the check-in desk',
  is_18_plus_on('2008-02-29', '2026-02-28 09:00-08')::text || ',' || is_18_plus_on('2008-03-01', '2026-02-28 09:00-08')::text, 'true,false');
select pg_temp.expect('event on Feb 29, 2028: born Feb 28, 2010 allowed', pg_temp.apply(:'feb29', '2010-02-28'), 'ok');
select pg_temp.expect('event on Feb 29, 2028: born Mar 1, 2010 refused',
  pg_temp.apply(:'feb29', '2010-03-01'), '23514: You need to be 18 or older by February 29, 2028.');
select pg_temp.expect('born Feb 29, 2008 is 18 by an event on Jan 16, 2027', pg_temp.apply(:'dh', '2008-02-29'), 'ok');

-- 4. No start date yet: today, as before.
select pg_temp.expect('no start date: 18 today is allowed',
  pg_temp.apply(:'nostart', (current_date - interval '18 years')::date), 'ok');
select pg_temp.expect('no start date: 18 tomorrow is refused',
  pg_temp.apply(:'nostart', (current_date + 1 - interval '18 years')::date), '23514: You need to be 18 or older by %.');

-- 5. The lower bound and no birthdate (mentors and judges) are as before.
select pg_temp.expect('1900-01-01 is allowed', pg_temp.apply(:'dh', '1900-01-01'), 'ok');
select pg_temp.expect('before 1900 is refused by the constraint', pg_temp.apply(:'dh', '1899-12-31'), '23514: %application_birthdate_check%');
select pg_temp.expect('no birthdate is allowed', pg_temp.apply(:'dh', null), 'ok');

-- 6. Updates: a new birthdate is checked; anything else isn't, even after the start moves earlier.
insert into public.applications (id, event_id, applicant_type, status, first_name, birthdate)
  values ('00000000-0000-0000-0000-0000000aa001', :'dh', 'hacker', 'submitted', 'Kept', '2009-01-16');
select pg_temp.expect('changing the birthdate to a later one is refused',
  pg_temp.try($q$update public.applications set birthdate = '2009-01-17' where id = '00000000-0000-0000-0000-0000000aa001'$q$),
  '23514: You need to be 18 or older by January 16, 2027.');
update public.events set starts_at = starts_at - interval '1 day' where id = :'dh';
select pg_temp.expect('after the start moves a day earlier, other updates still go through',
  pg_temp.try($q$update public.applications set first_name = 'Kept Too', status = 'accepted', decision = 'accepted'
                 where id = '00000000-0000-0000-0000-0000000aa001'$q$), 'ok');
select pg_temp.expect('setting the same birthdate again goes through',
  pg_temp.try($q$update public.applications set birthdate = '2009-01-16' where id = '00000000-0000-0000-0000-0000000aa001'$q$), 'ok');
update public.events set starts_at = starts_at + interval '1 day' where id = :'dh';

-- 7. An applicant through the API gets the same words (the form and the MCP server pass them on).
insert into auth.users (id, email, email_confirmed_at) values (:hk, 'rowan@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users;
select pg_temp.expect('an applicant 18 by the event can apply',
  pg_temp.as_user(:hk, format($q$insert into public.applications (user_id, event_id, applicant_type, status, first_name, birthdate)
                                 values (%L, %L, 'hacker', 'submitted', 'Rowan', '2009-01-16')$q$, :hk, :'dh')), 'ok');
delete from public.applications where user_id = :hk;
select pg_temp.expect('an applicant who is not is refused, in words for people',
  pg_temp.as_user(:hk, format($q$insert into public.applications (user_id, event_id, applicant_type, status, first_name, birthdate)
                                 values (%L, %L, 'hacker', 'submitted', 'Rowan', '2009-01-17')$q$, :hk, :'dh')),
  '23514: You need to be 18 or older by January 16, 2027.');

-- 8. Safe to re-run.
set client_min_messages = warning;
\ir ../migrations/20261205040000_age_by_event_date.sql
set client_min_messages = notice;
select pg_temp.expect('re-run keeps the rule', pg_temp.apply(:'dh', '2009-01-17'), '23514: You need to be 18 or older by January 16, 2027.');
select pg_temp.expect('re-run keeps one trigger',
  (select count(*)::text from pg_trigger where tgname = 'applications_require_18_by_event'), '1');
