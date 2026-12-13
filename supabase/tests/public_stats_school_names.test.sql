-- Each school counted once on the public live stats, however it's typed (migration *_public_stats_school_names.sql).
-- Run with supabase/tests/run.sh. Each check prints PASS or raises FAIL.
\set ON_ERROR_STOP on

create function pg_temp.expect(label text, got text, want text) returns void language plpgsql as $$
begin
  if got is not distinct from want then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %: got [%], want [%]', label, got, want; end if;
end $$;

-- 1. Keys, as the organizer page's schoolKey.
select pg_temp.expect('UCSD spellings share a key',
  (select string_agg(distinct public.public_stats_school_key(s), ' | ')
     from unnest(array['UCSD', 'ucsd', ' UC San Diego ', 'UC  San-Diego', 'University of California, San Diego',
                       'University of California at San Diego', 'university of california san diego']) as s),
  'university of california san diego');
select pg_temp.expect('nicknames: SDSU, Berkeley, Cal, Georgia Tech',
  (select string_agg(public.public_stats_school_key(s), ' | ' order by s)
     from unnest(array['SDSU', 'Berkeley', 'Cal', 'Georgia Tech']) as s),
  'university of california berkeley | university of california berkeley | georgia institute of technology | san diego state university');
select pg_temp.expect('"&" reads as "and"; an unknown school keeps its own key',
  public.public_stats_school_key('Texas A&M University'), 'texas a and m university');
select pg_temp.expect('a nickname that names two schools is left alone (Cal Poly)',
  public.public_stats_school_key('Cal Poly'), 'cal poly');
select pg_temp.expect('the list''s name for a known school', public.public_stats_school_name('university of california san diego'),
  'University of California, San Diego');
select pg_temp.expect('no list name for an unknown school', public.public_stats_school_name('texas a and m university'), null);

-- 2. public_event_stats: top_schools and the schools count.
insert into public.events (id, name, code, stats_public, applications_open, applications_open_at) values
  ('00000000-0000-0000-0000-0000000000d7', 'DataHacks 2027', 'DH27', true, true, now() - interval '10 days');
insert into auth.users (id, email, email_confirmed_at)
select ('33333333-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, 'h' || i || '@ucsd.edu', now() from generate_series(1, 14) as i;
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.applications (event_id, user_id, status, applicant_type, submitted_at, school)
select '00000000-0000-0000-0000-0000000000d7', ('33333333-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, 'submitted', 'hacker', now(), s
  from unnest(array['UCSD', 'UC San Diego', 'ucsd', 'University of California, San Diego', 'UC San Diego',
                    'SDSU', 'San Diego State University', 'San Diego State University', 'san diego state university', 'SDSU',
                    'Mesa College', 'mesa college', 'Mesa  College', 'Rice University']) with ordinality as t(s, i);

select pg_temp.expect('one bar per school, under the list''s name or the most common spelling',
  (public.public_event_stats('DH27') -> 'top_schools')::text,
  '[{"count": 5, "label": "San Diego State University"}, {"count": 5, "label": "University of California, San Diego"}]');
select pg_temp.expect('schools counts each school once (UCSD, SDSU, Mesa, Rice)',
  public.public_event_stats('DH27') ->> 'schools', '4');
select pg_temp.expect('the helpers aren''t callable by the API roles',
  (select (has_function_privilege('anon', 'public.public_stats_school_key(text)', 'execute')
        or has_function_privilege('anon', 'public.public_stats_school_name(text)', 'execute'))::text), 'false');
