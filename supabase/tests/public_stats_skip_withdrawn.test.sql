-- Withdrawn applications don't count on the public live stats, and a restored
-- one counts again (migration *_public_stats_skip_withdrawn.sql).
-- Run with supabase/tests/run.sh. Each check prints PASS or raises FAIL.
\set ON_ERROR_STOP on

-- Runs one statement as a request: sub = user id (null = no user), role = API role.
-- Returns the statement's single value as text, or 'SQLSTATE: message'.
create function pg_temp.val_as(p_sub uuid, p_role text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', p_role)::text, true);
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

\set ev '00000000-0000-0000-0000-00000000f301'
\set org '''66666666-0000-0000-0000-000000000001'''

-- What the page reads, as anon: the totals, then whether the 5-strong school and food groups are named.
create function pg_temp.counts() returns text language sql as $$
  select pg_temp.val_as(null, 'anon', $q$
    select concat_ws('/', s ->> 'hackers', s ->> 'mentors_judges', s ->> 'schools', s ->> 'countries',
                     s ->> 'accounts', s ->> 'accounts_submitted', s -> 'per_day' -> -1 ->> 'total',
                     (s -> 'top_schools')::text like '%Five School%', (s -> 'food')::text like '%Pizza%')
      from public_event_stats('WDS') s$q$) $$;
-- Withdraws or restores one application as the organizer, through the console's functions.
create function pg_temp.as_org(p_fn text, p_first text) returns text language sql as $$
  select pg_temp.val_as('66666666-0000-0000-0000-000000000001', 'authenticated', format(
    $q$select %s(%L, a.id)::text from applications a where a.first_name = %L$q$,
    p_fn, '00000000-0000-0000-0000-00000000f301', p_first)) $$;

insert into public.events (id, name, code, applications_open, applications_open_at, stats_public)
values (:'ev', 'Public Stats Withdraw Test', 'WDS', true, '2026-11-01 09:00-07', true);

-- Accounts made this cycle (example.org: the page leaves out @example.com test accounts).
insert into auth.users (id, email, email_confirmed_at, created_at, last_sign_in_at)
select ('66666666-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid, 'person' || n || '@example.org', now(),
       '2026-11-02 12:00-08', '2026-11-02 12:00-08'
  from generate_series(1, 8) n;
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.event_roles (event_id, user_id, role) values (:'ev', :org, 'organizer');

-- Five hackers at one school (just enough to be named), one more elsewhere, and a mentor; all like pizza.
insert into public.applications (event_id, user_id, applicant_type, status, created_at, submitted_at, first_name, school,
                                 country_of_residence, suggested_food)
select :'ev', ('66666666-0000-0000-0000-0000000000' || lpad(n::text, 2, '0'))::uuid, 'hacker', 'submitted',
       '2026-11-03 12:00-08', '2026-11-03 12:00-08', 'H' || n,
       case when n <= 6 then 'Five School' else 'Other School' end,
       case when n <= 6 then 'United States' else 'Canada' end, 'Pizza'
  from generate_series(2, 7) n;
insert into public.applications (event_id, user_id, applicant_type, status, created_at, submitted_at, first_name, email,
                                 organization, role_title, linkedin_url, ucsd_affiliation, acknowledged_onsite_mentoring)
values (:'ev', '66666666-0000-0000-0000-000000000008', 'mentor', 'submitted', '2026-11-03 12:00-08', '2026-11-03 12:00-08',
        'M8', 'person8@example.org', 'Org', 'Engineer', 'https://linkedin.com/in/example', 'none', true);

-- hackers / mentors & judges / schools / countries / accounts / submitted / running total / school named / food named
select pg_temp.expect('before: six hackers, a mentor, two schools and countries, seven accounts; the school and food are named',
  pg_temp.counts(), '6/1/2/2/7/7/6/t/t');

select pg_temp.expect('organizer withdraws one of the five at Five School', pg_temp.as_org('withdraw_application', 'H6'), '%withdrawn%');
select pg_temp.expect('the only one from Canada', pg_temp.as_org('withdraw_application', 'H7'), '%withdrawn%');
select pg_temp.expect('and the mentor', pg_temp.as_org('withdraw_application', 'M8'), '%withdrawn%');

select pg_temp.expect('withdrawn applications count nowhere: four hackers, no mentor, one school and country, four accounts; four at one school isn''t named, nor four pizzas',
  pg_temp.counts(), '4/0/1/1/4/4/4/f/f');

select pg_temp.expect('restoring them', pg_temp.as_org('restore_application', 'H6') || pg_temp.as_org('restore_application', 'H7') || pg_temp.as_org('restore_application', 'M8'),
  '%submitted%submitted%submitted%');
select pg_temp.expect('counts them again', pg_temp.counts(), '6/1/2/2/7/7/6/t/t');
