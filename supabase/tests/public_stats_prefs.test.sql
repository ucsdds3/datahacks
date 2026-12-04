-- The live stats page's food/activity groups and accounts count (migration *_public_stats_prefs.sql).
-- Run with supabase/tests/run.sh. Each check prints PASS or raises FAIL.
\set ON_ERROR_STOP on

create function pg_temp.expect(label text, got text, want text) returns void language plpgsql as $$
begin
  if got is not distinct from want then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %: got [%], want [%]', label, got, want; end if;
end $$;

create function pg_temp.tags(p_values text[], p_top integer default 15) returns text language sql as $$
  select public.public_stats_tags(p_values, '{"Boba": "boba|milk ?tea", "Pizza": "pizza", "Sushi": "sushi", "Run": "[[:<:]][0-9]+ ?k[[:>:]]"}'::jsonb, p_top)::text
$$;

-- 1. Groups: case-blind, one answer can count twice, "n/a"-style answers skipped,
--    small groups and unmatched answers folded into "Other".
select pg_temp.expect('groups, overlap, skips and Other',
  pg_temp.tags(array['Boba', 'BOBA!', 'boba', 'milk tea', 'Boba tea', 'boba and pizza', 'Pizza, boba', 'pizza', 'pizza!', 'PIZZA',
                     'sushi', 'Sushi', 'sushi', 'tacos', 'steak', null, '', '  ', 'n/a', 'NA', 'idk', 'None.', 'no clue']),
  '[{"count": 7, "label": "Boba"}, {"count": 5, "label": "Pizza"}, {"count": 5, "label": "Other"}]');

select pg_temp.expect('Other left out under 5',
  pg_temp.tags(array['boba', 'boba', 'boba', 'boba', 'boba', 'sushi']),
  '[{"count": 5, "label": "Boba"}]');

select pg_temp.expect('top N, the rest in Other',
  pg_temp.tags(array['boba', 'boba', 'boba', 'boba', 'boba', 'boba', 'pizza', 'pizza', 'pizza', 'pizza', 'pizza'], 1),
  -- Since *_public_stats_other_more.sql, Other names the group of 5+ it holds.
  '[{"count": 6, "label": "Boba"}, {"more": [{"count": 5, "label": "Pizza"}], "rest": 0, "count": 5, "label": "Other"}]');

select pg_temp.expect('word edges: 5k but not 5kg',
  pg_temp.tags(array['5k', '5K run', 'a 10k', '3 k', '10 K', '5kg of rice']),
  '[{"count": 5, "label": "Run"}]');

select pg_temp.expect('nothing to count', pg_temp.tags(array[]::text[]), '[]');
select pg_temp.expect('null array', pg_temp.tags(null), '[]');

-- 2. public_event_stats: food and activities, and organizers with an application count as accounts.
insert into public.events (id, name, code, stats_public, applications_open, applications_open_at) values
  ('00000000-0000-0000-0000-0000000000d7', 'DataHacks 2027', 'DH27', true, true, now() - interval '10 days');
insert into auth.users (id, email, email_confirmed_at, created_at) values
  ('22222222-0000-0000-0000-000000000001', 'h1@ucsd.edu', now(), now()),
  ('22222222-0000-0000-0000-000000000002', 'h2@ucsd.edu', now(), now()),
  ('22222222-0000-0000-0000-000000000003', 'h3@ucsd.edu', now(), now()),
  ('22222222-0000-0000-0000-000000000004', 'h4@ucsd.edu', now(), now()),
  ('22222222-0000-0000-0000-000000000005', 'h5@ucsd.edu', now(), now()),
  ('22222222-0000-0000-0000-000000000006', 'judge@ucsd.edu', now(), now()),
  ('22222222-0000-0000-0000-000000000007', 'org-applied@ucsd.edu', now(), now()),
  ('22222222-0000-0000-0000-000000000008', 'org-only@ucsd.edu', now(), now()),
  ('22222222-0000-0000-0000-000000000009', 'browsing@ucsd.edu', now(), now()),
  ('22222222-0000-0000-0000-00000000000a', 'test@example.com', now(), now());
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.event_roles (event_id, user_id, role) values
  ('00000000-0000-0000-0000-0000000000d7', '22222222-0000-0000-0000-000000000007', 'organizer'),
  ('00000000-0000-0000-0000-0000000000d7', '22222222-0000-0000-0000-000000000008', 'organizer');
insert into public.applications (event_id, user_id, status, applicant_type, submitted_at, suggested_food, suggested_activity)
select '00000000-0000-0000-0000-0000000000d7', u.id, 'submitted', t, now(), f, a
  from (values
    ('22222222-0000-0000-0000-000000000001'::uuid, 'hacker', 'Boba', 'Smash tournament'),
    ('22222222-0000-0000-0000-000000000002'::uuid, 'hacker', 'boba!', 'smash'),
    ('22222222-0000-0000-0000-000000000003'::uuid, 'hacker', 'Boba, pizza', 'Smash Bros'),
    ('22222222-0000-0000-0000-000000000004'::uuid, 'hacker', 'boba tea', 'smash or poker'),
    ('22222222-0000-0000-0000-000000000005'::uuid, 'hacker', 'BOBA', 'SMASH'),
    ('22222222-0000-0000-0000-000000000007'::uuid, 'hacker', 'n/a', 'n/a')
  ) as v(id, t, f, a)
  join auth.users u on u.id = v.id;
insert into public.applications (event_id, user_id, applicant_type, status, submitted_at, email, first_name, organization,
                                 role_title, linkedin_url, ucsd_affiliation, acknowledged_onsite_mentoring, judging_track,
                                 acknowledged_in_person_judging)
values ('00000000-0000-0000-0000-0000000000d7', '22222222-0000-0000-0000-000000000006', 'judge', 'submitted', now(),
        'judge@ucsd.edu', 'Judgename', 'Org', 'Eng', 'https://l.example.com/c', 'none', false, 'entertainment', true);

select pg_temp.expect('food', (public.public_event_stats('DH27') -> 'food')::text, '[{"count": 5, "label": "Boba"}]');
select pg_temp.expect('activities', (public.public_event_stats('DH27') -> 'activities')::text, '[{"count": 5, "label": "Smash Bros"}]');
select pg_temp.expect('hackers counts the organizer who applied', (public.public_event_stats('DH27') ->> 'hackers'), '6');
select pg_temp.expect('mentors_judges', (public.public_event_stats('DH27') ->> 'mentors_judges'), '1');
-- 6 hackers + 1 judge + 1 browsing; not the organizer without an application, not the test account.
select pg_temp.expect('accounts', (public.public_event_stats('DH27') ->> 'accounts'), '8');
select pg_temp.expect('accounts_submitted', (public.public_event_stats('DH27') ->> 'accounts_submitted'), '7');
select pg_temp.expect('anon can call it',
  (select has_function_privilege('anon', 'public.public_event_stats(text)', 'execute'))::text, 'true');
select pg_temp.expect('anon cannot call the tags helper',
  (select has_function_privilege('anon', 'public.public_stats_tags(text[], jsonb, integer)', 'execute'))::text, 'false');
