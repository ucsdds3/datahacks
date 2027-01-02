-- Judging (migration *_judging.sql): the judging_* tables are locked, judges
-- and organizers only get in through the functions, and those follow the
-- contract in the judging app's docs/plans/2026-12-30-judging-on-supabase-plan.md.
-- Run with supabase/tests/run.sh. Each check prints PASS or raises FAIL.
\set ON_ERROR_STOP on

-- Runs p_sql as a signed-in (or anon, or service role) request and returns its
-- single value as text, or 'SQLSTATE: message'.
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
-- A function's answer as jsonb; an error string fails loudly instead of as a cast error.
create function pg_temp.j(p text) returns jsonb language plpgsql as $$
begin
  if p is null or left(p, 1) not in ('{', '[', '"') then
    raise exception 'FAIL  expected json, got [%]', p;
  end if;
  return p::jsonb;
end $$;

\set ev '00000000-0000-0000-0000-00000000e001'
\set ev2 '00000000-0000-0000-0000-00000000e002'
select set_config('t.ev', :'ev', false), set_config('t.ev2', :'ev2', false);

\set org '''11111111-0000-0000-0000-000000000001'''
\set outsider '''11111111-0000-0000-0000-000000000002'''
\set uU '''11111111-0000-0000-0000-000000000003'''
\set uE '''11111111-0000-0000-0000-000000000004'''
\set uX '''11111111-0000-0000-0000-000000000005'''
\set uA '''11111111-0000-0000-0000-000000000006'''
\set uH '''11111111-0000-0000-0000-000000000007'''
\set uB '''11111111-0000-0000-0000-000000000008'''
\set org2 '''11111111-0000-0000-0000-000000000009'''

-- Attendees: a* at the main event, k* at the import event.
\set aU '''aaaaaaaa-0000-0000-0000-000000000001'''
\set aE '''aaaaaaaa-0000-0000-0000-000000000002'''
\set aX '''aaaaaaaa-0000-0000-0000-000000000003'''
\set aA '''aaaaaaaa-0000-0000-0000-000000000004'''
\set aB '''aaaaaaaa-0000-0000-0000-000000000005'''
\set aS '''aaaaaaaa-0000-0000-0000-000000000006'''
\set aO '''aaaaaaaa-0000-0000-0000-000000000007'''
\set aH '''aaaaaaaa-0000-0000-0000-000000000008'''
\set aM '''aaaaaaaa-0000-0000-0000-000000000009'''
\set k1 '''cccccccc-0000-0000-0000-000000000001'''
\set k2 '''cccccccc-0000-0000-0000-000000000002'''
\set k3 '''cccccccc-0000-0000-0000-000000000003'''

-- Projects at the main event.
\set P1 '''bbbbbbbb-0000-0000-0000-000000000001'''
\set P2 '''bbbbbbbb-0000-0000-0000-000000000002'''
\set P3 '''bbbbbbbb-0000-0000-0000-000000000003'''
\set P4 '''bbbbbbbb-0000-0000-0000-000000000004'''
\set PF '''bbbbbbbb-0000-0000-0000-000000000005'''

insert into public.events (id, name, code, applications_open) values
  (:'ev', 'Judging Test', 'JDG', true), (:'ev2', 'Import Test', 'JDG2', true);
insert into auth.users (id, email, email_confirmed_at) values
  (:org, 'org@example.com', now()), (:outsider, 'outsider@example.com', now()),
  (:uU, 'uu@example.com', now()), (:uE, 'JE@Example.com', now()), (:uX, 'jx@example.com', null),
  (:uA, 'alt@example.com', now()), (:uH, 'hacker@example.com', now()), (:uB, 'jb@example.com', now()),
  (:org2, 'org2@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.event_roles (event_id, user_id, role) values
  (:'ev', :org, 'organizer'), (:'ev2', :org, 'organizer'), (:'ev2', :org2, 'organizer');

-- Judge applications carry the track (sponsor_challenge = not a track judge).
create function pg_temp.judge_app(p_event uuid, p_email text, p_track text) returns uuid language sql as $$
  insert into public.applications (event_id, applicant_type, status, email, first_name, last_name, organization, role_title,
                                   linkedin_url, ucsd_affiliation, judging_track, acknowledged_in_person_judging)
  values (p_event, 'judge', 'submitted', p_email, 'Test', 'Judge', 'Example Org', 'Engineer',
          'https://example.com/in/judge', 'none', p_track, true)
  returning id $$;

insert into public.attendees (id, event_id, application_id, user_id, code, name, email, roles, checked_in_at) values
  -- found by user id (the roster email is different on purpose)
  (:aU, :'ev', pg_temp.judge_app(:'ev', 'uma@example.com', 'social_good'), :uU, 'JDG-J801', 'Uma Judge', 'uma-roster@example.com', '{judge}', now()),
  -- found by confirmed email (case differs); not checked in
  (:aE, :'ev', pg_temp.judge_app(:'ev', 'je@example.com', 'social_good'), null, 'JDG-J802', 'Eve Judge', 'je@example.com', '{judge}', null),
  -- the signed-in account with this email never confirmed it
  (:aX, :'ev', pg_temp.judge_app(:'ev', 'jx@example.com', 'social_good'), null, 'JDG-J803', 'Xan Judge', 'jx@example.com', '{judge}', now()),
  -- signs in with an organizer-set alt email
  (:aA, :'ev', pg_temp.judge_app(:'ev', 'ann-old@example.com', 'finance'), null, 'JDG-J804', 'Ann Judge', 'ann-old@example.com', '{judge}', now()),
  (:aB, :'ev', pg_temp.judge_app(:'ev', 'jb@example.com', 'social_good'), :uB, 'JDG-J805', 'Bo Judge', 'jb@example.com', '{judge}', now()),
  (:aS, :'ev', pg_temp.judge_app(:'ev', 'js@example.com', 'sponsor_challenge'), null, 'JDG-J806', 'Sam Sponsor', 'js@example.com', '{judge}', now()),
  (:aO, :'ev', pg_temp.judge_app(:'ev', 'jo@example.com', 'finance'), null, 'JDG-J807', 'Oli Judge', 'jo@example.com', '{judge}', now()),
  (:aH, :'ev', null, :uH, 'JDG-H001', 'Hal Hacker', 'hacker@example.com', '{hacker}', now()),
  (:aM, :'ev', null, null, 'JDG-J808', 'Max Mentor', 'mm@example.com', '{mentor,judge}', now()),
  (:k1, :'ev2', null, null, 'JDG2-J1', 'Kai One', 'k1@example.com', '{judge}', now()),
  (:k2, :'ev2', null, null, 'JDG2-J2', 'Kim Two', 'k2@example.com', '{judge}', now()),
  (:k3, :'ev2', null, null, 'JDG2-J3', 'Kit Three', 'k3@example.com', '{judge}', now());
-- Judges score only once they've signed the waiver (section 4 takes one away).
update public.attendees set waiver_signed_at = now() where event_id in (:'ev', :'ev2');


-- 1. Lockdown ------------------------------------------------------------------
select pg_temp.expect('an organizer can''t read scores directly',
  pg_temp.val_as(:org, 'authenticated', $q$ select count(*)::text from public.judging_scores $q$), '42501: %');
select pg_temp.expect('anon can''t read projects directly',
  pg_temp.val_as(null, 'anon', $q$ select count(*)::text from public.judging_projects $q$), '42501: %');
select pg_temp.expect('a judge can''t write a score directly',
  pg_temp.val_as(:uU, 'authenticated', format($q$ insert into public.judging_scores (event_id, attendee_id, project_id, track, scores, total)
    values (%L, %L, gen_random_uuid(), 'finance', '{}', 0) returning 'inserted' $q$, :'ev', :aU)), '42501: %');
select pg_temp.expect('every judging table: row-level security on, no policies, nothing for anon or authenticated, all for service_role',
  (select string_agg(c.relname, ',' order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'judging\_%'
      and c.relrowsecurity
      and not exists (select 1 from pg_policy pol where pol.polrelid = c.oid)
      and not has_table_privilege('anon', c.oid, 'select,insert,update,delete')
      and not has_table_privilege('authenticated', c.oid, 'select,insert,update,delete')
      and has_table_privilege('service_role', c.oid, 'select,insert,update,delete')),
  'judging_assignments,judging_judge_overrides,judging_projects,judging_runs,judging_score_edits,judging_scores,judging_sessions,judging_settings');
select pg_temp.expect('the edit history is append-only, even for service_role',
  has_table_privilege('service_role', 'public.judging_score_edits', 'insert')::text || '/'
  || has_table_privilege('service_role', 'public.judging_score_edits', 'update,delete,truncate')::text, 'true/false');

create temp table rpcs (name text primary key);
insert into rpcs values
  ('judging_me'), ('judging_submit_score'), ('judging_start_timer'), ('judging_end_timer'), ('judging_defer'),
  ('judging_console'), ('judging_save_settings'), ('judging_set_judge_override'), ('judging_set_judge_left'), ('judging_import_projects'),
  ('judging_solver_input'), ('judging_save_run'), ('judging_publish_run'), ('judging_discard_run'), ('judging_results'),
  ('judging_projects_needing_summary'), ('judging_set_summaries'), ('judging_my_events'), ('judging_set_tables'),
  ('judging_me_as'), ('judging_submit_score_as');
grant select on rpcs to public;
select pg_temp.expect('every RPC exists once, is security definer with a search path, and returns jsonb (save_run: the uuid)',
  (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (select name from rpcs)
      and p.prosecdef and p.proconfig @> array['search_path=public']
      and p.prorettype = case p.proname when 'judging_save_run' then 'uuid'::regtype else 'jsonb'::regtype end),
  (select count(*)::text from rpcs));
select pg_temp.expect('every RPC: authenticated and service_role can call it, anon can''t',
  (select count(*)::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (select name from rpcs)
      and has_function_privilege('authenticated', p.oid, 'execute')
      and has_function_privilege('service_role', p.oid, 'execute')
      and not has_function_privilege('anon', p.oid, 'execute')),
  (select count(*)::text from rpcs));
select pg_temp.expect('the helpers are callable by neither anon nor authenticated',
  (select coalesce(string_agg(p.proname, ','), 'none') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'judging\_%' and p.proname not in (select name from rpcs)
      and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
  'none');
select pg_temp.expect('there are helpers (judging_current_judge among them)',
  (select count(*) > 3 and bool_or(p.proname = 'judging_current_judge') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'judging\_%' and p.proname not in (select name from rpcs))::text, 'true');
select pg_temp.expect('anon can''t call a judge function',
  pg_temp.val_as(null, 'anon', format($q$ select public.judging_me(%L)::text $q$, :'ev')), '42501: %');
select pg_temp.expect('a signed-in user can''t call the identity helper',
  pg_temp.val_as(:uU, 'authenticated', format($q$ select (public.judging_current_judge(%L)).id::text $q$, :'ev')), '42501: %');


-- 2. Fixtures for the judge side -----------------------------------------------
insert into public.judging_settings (event_id, starts_at, ends_at, rubrics) values
  (:'ev', now() - interval '1 hour', now() + interval '1 hour',
   '{"social_good": {"criteria": [{"key": "impact", "name": "Impact", "max": 10}, {"key": "build", "name": "Build", "max": 5}]},
     "finance": {"criteria": [{"key": "value", "name": "Value", "max": 10}]}}');
insert into public.judging_projects (id, event_id, devpost_url, slug, title, track, table_number, challenges) values
  (:P1, :'ev', 'https://devpost.example.com/software/p1', 'solar-sharing', 'Solar Sharing', 'social_good', '1', '{Best Hardware}'),
  (:P2, :'ev', 'https://devpost.example.com/software/p2', 'food-map', 'Food Map', 'social_good', '2', '{}'),
  (:P3, :'ev', 'https://devpost.example.com/software/p3', 'clean-air', 'Clean Air', 'social_good', '3', '{}'),
  (:P4, :'ev', 'https://devpost.example.com/software/p4', 'unassigned-one', 'Unassigned One', 'social_good', '4', '{}'),
  (:PF, :'ev', 'https://devpost.example.com/software/p5', 'budget-bot', 'Budget Bot', 'finance', '5', '{}');
insert into public.judging_assignments (event_id, attendee_id, project_id, is_anchor, position) values
  (:'ev', :aU, :P1, true, 1), (:'ev', :aU, :P2, false, 2), (:'ev', :aU, :P3, false, 3),
  (:'ev', :aB, :P1, true, 1), (:'ev', :aE, :P1, true, 1), (:'ev', :aX, :P1, true, 1), (:'ev', :aA, :PF, false, 1);

create function pg_temp.me(p_sub uuid) returns jsonb language sql as $$
  select pg_temp.j(pg_temp.val_as(p_sub, 'authenticated', format('select public.judging_me(%L)::text', current_setting('t.ev')))) $$;
create function pg_temp.titles(p_sub uuid) returns text language sql as $$
  select string_agg(x.v -> 'project' ->> 'title', ',' order by x.ord)
    from jsonb_array_elements(pg_temp.me(p_sub) -> 'assignments') with ordinality as x(v, ord) $$;
create function pg_temp.submit(p_sub uuid, p_project uuid, p_scores text, p_client timestamptz default null) returns jsonb language sql as $$
  select pg_temp.j(pg_temp.val_as(p_sub, 'authenticated', format('select public.judging_submit_score(%L, %L, %L, %L, %L)::text',
    current_setting('t.ev'), p_project, p_scores, 'Nice work', p_client))) $$;
create function pg_temp.timer(p_sub uuid, p_fn text, p_project uuid, p_force boolean default null) returns jsonb language sql as $$
  select pg_temp.j(pg_temp.val_as(p_sub, 'authenticated', case
    when p_force is null then format('select public.%I(%L, %L)::text', p_fn, current_setting('t.ev'), p_project)
    else format('select public.%I(%L, %L, %L)::text', p_fn, current_setting('t.ev'), p_project, p_force) end)) $$;

-- The alt email goes in through the organizer function.
select pg_temp.expect('an organizer sets an alt email (stored in lower case)',
  pg_temp.j(pg_temp.val_as(:org, 'authenticated', format($q$ select public.judging_set_judge_override(%L, %L, null, ' ALT@example.com ')::text $q$, :'ev', :aA))) ->> 'alt_email',
  'alt@example.com');


-- 3. Who is a judge --------------------------------------------------------------
select pg_temp.expect('found by user id', pg_temp.me(:uU) ->> 'status' || '/' || (pg_temp.me(:uU) -> 'judge' ->> 'id'),
  'ok/aaaaaaaa-0000-0000-0000-000000000001');
select pg_temp.expect('found by confirmed email, whatever its case',
  (pg_temp.me(:uE) ->> 'status') || '/' || (pg_temp.me(:uE) -> 'judge' ->> 'name'), 'ok/Eve Judge');
select pg_temp.expect('an unconfirmed email doesn''t match',
  (pg_temp.me(:uX) ->> 'status') || '/' || (pg_temp.me(:uX) ->> 'signed_in_as'), 'not_judge/jx@example.com');
select pg_temp.expect('found by alt email', (pg_temp.me(:uA) -> 'judge' ->> 'name'), 'Ann Judge');
select pg_temp.expect('a hacker on the roster is not a judge, and is told who they are signed in as',
  pg_temp.me(:uH)::text, '{"status": "not_judge", "signed_in_as": "hacker@example.com"}');
select pg_temp.expect('someone not on the roster is not a judge', pg_temp.me(:outsider) ->> 'status', 'not_judge');
select pg_temp.expect('a judge at one event is not a judge at another',
  pg_temp.j(pg_temp.val_as(:uU, 'authenticated', format('select public.judging_me(%L)::text', :'ev2'))) ->> 'status', 'not_judge');
select pg_temp.expect('the judge: code, track, track name, checked in',
  (select (m -> 'judge' ->> 'code') || '/' || (m -> 'judge' ->> 'track') || '/' || (m -> 'judge' ->> 'track_name') || '/' || (m -> 'judge' ->> 'checked_in')
     from pg_temp.me(:uU) m), 'JDG-J801/social_good/Social Good/true');
select pg_temp.expect('a judge who isn''t checked in says so', pg_temp.me(:uE) -> 'judge' ->> 'checked_in', 'false');
create function pg_temp.my_events(p_sub uuid) returns text language sql as $$
  select coalesce(string_agg((e ->> 'code') || ':' || (e ->> 'is_staff') || ':' || (e ->> 'is_judge'), ',' order by e ->> 'code'), 'none')
    from jsonb_array_elements(pg_temp.j(pg_temp.val_as(p_sub, 'authenticated', 'select public.judging_my_events()::text'))) e $$;
select pg_temp.expect('a judge''s event list: the events they judge', pg_temp.my_events(:uU), 'JDG:false:true');
select pg_temp.expect('an organizer''s event list: the events they run', pg_temp.my_events(:org), 'JDG:true:false,JDG2:true:false');
select pg_temp.expect('a hacker has no events here', pg_temp.my_events(:uH), 'none');
select pg_temp.expect('anon can''t list events', pg_temp.val_as(null, 'anon', 'select public.judging_my_events()::text'), '42501: %');
select pg_temp.expect('settings, rubric and server time come along',
  (select (m -> 'settings' ->> 'timer_seconds') || '/' || (m -> 'settings' ->> 'grace_seconds') || '/'
          || jsonb_array_length(m -> 'rubric' -> 'criteria') || '/' || (m ? 'now')::text || '/' || (m -> 'settings' ? 'ends_at')::text
     from pg_temp.me(:uU) m), '300/600/2/true/true');
select pg_temp.expect('the pitch part of the timer comes along (default 2 minutes)', pg_temp.me(:uU) -> 'settings' ->> 'pitch_seconds', '120');
select pg_temp.expect('a signed waiver says so', pg_temp.me(:uU) -> 'judge' ->> 'waiver_signed', 'true');
select pg_temp.expect('the list is in position order', pg_temp.titles(:uU), 'Solar Sharing,Food Map,Clean Air');
select pg_temp.expect('each assignment has the project, anchor flag and no score yet',
  (select (a -> 'project' ->> 'table_number') || '/' || (a -> 'project' -> 'challenges' ->> 0) || '/' || (a ->> 'is_anchor') || '/'
          || jsonb_typeof(a -> 'my_score') || '/' || (a -> 'project' ? 'summary')::text || '/' || (a -> 'project' ? 'devpost_url')::text
     from (select pg_temp.me(:uU) -> 'assignments' -> 0 a) s), '1/Best Hardware/true/null/true/true');


-- 4. Submitting a score -------------------------------------------------------------
update public.attendees set waiver_signed_at = null where id = :aU;
select pg_temp.expect('without a waiver, a judge still sees their list',
  (select (m -> 'judge' ->> 'waiver_signed') || '/' || jsonb_array_length(m -> 'assignments') from pg_temp.me(:uU) m), 'false/3');
select pg_temp.expect('without a waiver, no score',
  pg_temp.submit(:uU, :P1, '{"impact": 7, "build": 3}') ->> 'status', 'waiver_required');
select pg_temp.expect('without a waiver, no timer',
  pg_temp.timer(:uU, 'judging_start_timer', :P1) ->> 'status', 'waiver_required');
select pg_temp.expect('the refused score and timer left nothing behind',
  (select count(*) from public.judging_scores) || '/' || (select count(*) from public.judging_sessions), '0/0');
update public.attendees set waiver_signed_at = now() where id = :aU;
select pg_temp.expect('a judge who isn''t checked in gets not_checked_in',
  pg_temp.submit(:uE, :P1, '{"impact": 7, "build": 3}') ->> 'status', 'not_checked_in');
select pg_temp.expect('an unassigned project gets not_assigned',
  pg_temp.submit(:uU, :P4, '{"impact": 7, "build": 3}') ->> 'status', 'not_assigned');
select pg_temp.expect('a non-judge gets not_judge',
  pg_temp.submit(:uH, :P1, '{"impact": 7, "build": 3}')::text, '{"status": "not_judge", "signed_in_as": "hacker@example.com"}');
select pg_temp.expect('an unknown criterion gets bad_scores',
  pg_temp.submit(:uU, :P1, '{"impact": 7, "build": 3, "vibes": 1}') ->> 'status', 'bad_scores');
select pg_temp.expect('a missing criterion gets bad_scores, with a detail',
  (select (r ->> 'status') || '/' || (r ->> 'detail' is not null)::text from pg_temp.submit(:uU, :P1, '{"impact": 7}') r), 'bad_scores/true');
select pg_temp.expect('a value above max gets bad_scores', pg_temp.submit(:uU, :P1, '{"impact": 11, "build": 3}') ->> 'status', 'bad_scores');
select pg_temp.expect('a 0 gets bad_scores: scores run from 1',
  (select (r ->> 'status') || '/' || (r ->> 'detail') from pg_temp.submit(:uU, :P1, '{"impact": 0, "build": 3}') r),
  'bad_scores/impact must be a whole number from 1 to 10');
select pg_temp.expect('a negative value gets bad_scores', pg_temp.submit(:uU, :P1, '{"impact": -1, "build": 3}') ->> 'status', 'bad_scores');
select pg_temp.expect('a fraction gets bad_scores', pg_temp.submit(:uU, :P1, '{"impact": 7.5, "build": 3}') ->> 'status', 'bad_scores');
select pg_temp.expect('a string gets bad_scores', pg_temp.submit(:uU, :P1, '{"impact": "7", "build": 3}') ->> 'status', 'bad_scores');
select pg_temp.expect('a list gets bad_scores', pg_temp.submit(:uU, :P1, '[7, 3]') ->> 'status', 'bad_scores');
select pg_temp.expect('nothing was saved', (select count(*)::text from public.judging_scores), '0');
select pg_temp.expect('a good score is saved, with the total',
  (select (r ->> 'status') || '/' || (r ->> 'total') || '/' || (r ->> 'received_at' is not null)::text
     from pg_temp.submit(:uU, :P1, '{"impact": 7, "build": 3}', now() - interval '1 minute') r), 'ok/10/true');
-- After the first submit only an organizer changes a score (section 4b).
select pg_temp.expect('the same score again (a retry, a double tap) is ok, whatever its number format or tap time',
  (select (r ->> 'status') || '/' || (r ->> 'total') from pg_temp.submit(:uU, :P1, '{"build": 3.0, "impact": 7}', now()) r), 'ok/10');
select pg_temp.expect('a different score is locked, and says who can change it',
  pg_temp.submit(:uU, :P1, '{"impact": 9, "build": 4}')::text,
  '{"detail": "Already submitted. Ask an organizer to change it.", "status": "locked"}');
select pg_temp.expect('so are the same scores with another comment',
  pg_temp.j(pg_temp.val_as(:uU, 'authenticated', format($q$ select public.judging_submit_score(%L, %L, '{"impact": 7, "build": 3}', 'Changed my mind', null)::text $q$,
    :'ev', :P1))) ->> 'status', 'locked');
select pg_temp.expect('and broken scores on a scored project', pg_temp.submit(:uU, :P1, '[7, 3]') ->> 'status', 'locked');
select pg_temp.expect('one row, as first sent: submit_count 1, the project''s track, whole-number scores, the comment, no edit',
  (select count(*)::text || '/' || max(submit_count) || '/' || max(track) || '/' || max(scores::text) || '/' || max(comment) || '/' || count(edited_by)
     from public.judging_scores where attendee_id = :aU and project_id = :P1),
  '1/1/social_good/{"build": 3, "impact": 7}/Nice work/0');
select pg_temp.expect('1 on every criterion is a score', pg_temp.submit(:uB, :P1, '{"impact": 1, "build": 1}') ->> 'total', '2');
delete from public.judging_scores where attendee_id = :aB;
select pg_temp.expect('judging_me shows my score',
  (select (a -> 'my_score' ->> 'total') || '/' || (a -> 'my_score' -> 'scores' ->> 'impact')
     from (select pg_temp.me(:uU) -> 'assignments' -> 0 a) s), '10/7');
select pg_temp.expect('a judge signed in by alt email scores with their track''s rubric',
  pg_temp.submit(:uA, :PF, '{"value": 8}')::text, '{"total": 8, "status": "ok", "received_at": "%"}');
update public.judging_settings set rubrics = rubrics - 'finance' where event_id = :'ev';
delete from public.judging_scores where attendee_id = :aA;
select pg_temp.expect('no rubric for the track: bad_scores, saying so',
  pg_temp.submit(:uA, :PF, '{"value": 9}') ->> 'detail', '%no rubric%');
update public.judging_settings set rubrics = rubrics || '{"finance": {"criteria": [{"key": "value", "name": "Value", "max": 10}]}}' where event_id = :'ev';
select pg_temp.expect('with the rubric back, it scores', pg_temp.submit(:uA, :PF, '{"value": 8}') ->> 'status', 'ok');


-- 4b. Organizers see a judge's app and correct a score ------------------------------------
create function pg_temp.me_as(p_sub uuid, p_attendee uuid) returns text language sql as $$
  select pg_temp.val_as(p_sub, 'authenticated', format('select public.judging_me_as(%L, %L)::text', current_setting('t.ev'), p_attendee)) $$;
create function pg_temp.submit_as(p_sub uuid, p_attendee uuid, p_project uuid, p_scores text, p_comment text default 'Fixed') returns text language sql as $$
  select pg_temp.val_as(p_sub, 'authenticated', format('select public.judging_submit_score_as(%L, %L, %L, %L, %L)::text',
    current_setting('t.ev'), p_attendee, p_project, p_scores, p_comment)) $$;
create function pg_temp.edits() returns text language sql as $$ select count(*)::text from public.judging_score_edits $$;
create function pg_temp.score_of(p_attendee uuid, p_project uuid) returns text language sql as $$
  select total || '/' || submit_count || '/' || coalesce(comment, '-') || '/' || coalesce(edited_by::text, 'judge') || '/' || (edited_at is not null)::text
    from public.judging_scores where attendee_id = p_attendee and project_id = p_project $$;

select pg_temp.expect('an organizer sees exactly what the judge sees, apart from who is signed in',
  ((pg_temp.j(pg_temp.me_as(:org, :aU)) - 'signed_in_as') = (pg_temp.me(:uU) - 'signed_in_as'))::text
  || '/' || (pg_temp.j(pg_temp.me_as(:org, :aU)) -> 'judge' ->> 'name'), 'true/Uma Judge');
select pg_temp.expect('a judge who isn''t checked in looks it', pg_temp.j(pg_temp.me_as(:org, :aE)) -> 'judge' ->> 'checked_in', 'false');

select pg_temp.expect('both are refused to ' || who || ': ' || fn, got, want)
  from (values
    ('a judge, for themselves', 'me_as', pg_temp.me_as(:uU, :aU), 'P0001: Not authorized'),
    ('a judge, for another judge', 'me_as', pg_temp.me_as(:uU, :aB), 'P0001: Not authorized'),
    ('a hacker', 'me_as', pg_temp.me_as(:uH, :aU), 'P0001: Not authorized'),
    ('someone with no role', 'me_as', pg_temp.me_as(:outsider, :aU), 'P0001: Not authorized'),
    ('an organizer of another event', 'me_as', pg_temp.me_as(:org2, :aU), 'P0001: Not authorized'),
    ('an organizer, for a hacker', 'me_as', pg_temp.me_as(:org, :aH), 'P0001: That person isn''t a judge at this event.'),
    ('an organizer, for another event''s judge', 'me_as', pg_temp.me_as(:org, :k1), 'P0001: That person isn''t a judge at this event.'),
    ('a judge, for themselves', 'submit_score_as', pg_temp.submit_as(:uU, :aU, :P1, '{"impact": 10, "build": 5}'), 'P0001: Not authorized'),
    ('a judge, for another judge', 'submit_score_as', pg_temp.submit_as(:uU, :aB, :P1, '{"impact": 1, "build": 1}'), 'P0001: Not authorized'),
    ('a hacker', 'submit_score_as', pg_temp.submit_as(:uH, :aU, :P1, '{"impact": 10, "build": 5}'), 'P0001: Not authorized'),
    ('someone with no role', 'submit_score_as', pg_temp.submit_as(:outsider, :aU, :P1, '{"impact": 10, "build": 5}'), 'P0001: Not authorized'),
    ('an organizer of another event', 'submit_score_as', pg_temp.submit_as(:org2, :aU, :P1, '{"impact": 10, "build": 5}'), 'P0001: Not authorized'),
    ('an organizer, for a hacker', 'submit_score_as', pg_temp.submit_as(:org, :aH, :P1, '{"impact": 10, "build": 5}'), 'P0001: That person isn''t a judge at this event.'),
    ('an organizer, for another event''s judge', 'submit_score_as', pg_temp.submit_as(:org, :k1, :P1, '{"impact": 10, "build": 5}'), 'P0001: That person isn''t a judge at this event.')
  ) as x(who, fn, got, want);
select pg_temp.expect('anon can''t call me_as',
  pg_temp.val_as(null, 'anon', format('select public.judging_me_as(%L, %L)::text', :'ev', :aU)), '42501: %');
select pg_temp.expect('or submit_score_as',
  pg_temp.val_as(null, 'anon', format($q$ select public.judging_submit_score_as(%L, %L, %L, '{"impact": 10, "build": 5}', null)::text $q$, :'ev', :aU, :P1)), '42501: %');
select pg_temp.expect('an organizer''s token issued to another app (the MCP server) is refused too',
  (select set_config('request.jwt.claims', json_build_object('sub', :org, 'role', 'authenticated', 'client_id', 'x')::text, true) is not null)::text
  || '/' || public.is_event_staff(:'ev')::text, 'true/false');
select set_config('request.jwt.claims', '', true);
select pg_temp.expect('the refused calls changed nothing', pg_temp.score_of(:aU, :P1) || '|' || pg_temp.edits(), '10/1/Nice work/judge/false|0');

select pg_temp.expect('an organizer corrects a score', 
  (select (r ->> 'status') || '/' || (r ->> 'total') || '/' || (r ->> 'received_at' is not null)::text
     from pg_temp.j(pg_temp.submit_as(:org, :aU, :P1, '{"impact": 9, "build": 4}')) r), 'ok/13/true');
select pg_temp.expect('the row says who and when', pg_temp.score_of(:aU, :P1), '13/2/Fixed/11111111-0000-0000-0000-000000000001/true');
select pg_temp.expect('and the version it replaced is kept',
  (select count(*) || '/' || max(total) || '/' || max(scores::text) || '/' || max(comment) || '/' || count(edited_by) || '/' || max(replaced_by::text)
     from public.judging_score_edits where attendee_id = :aU and project_id = :P1),
  '1/10/{"build": 3, "impact": 7}/Nice work/0/11111111-0000-0000-0000-000000000001');
select pg_temp.expect('saving the same correction again is ok',
  pg_temp.j(pg_temp.submit_as(:org, :aU, :P1, '{"impact": 9, "build": 4}')) ->> 'status', 'ok');
select pg_temp.expect('and adds no edit', pg_temp.score_of(:aU, :P1) || '|' || pg_temp.edits(), '13/2/Fixed/11111111-0000-0000-0000-000000000001/true|1');
select pg_temp.expect('the judge''s late retry of their first version doesn''t undo it',
  pg_temp.submit(:uU, :P1, '{"impact": 7, "build": 3}', now() - interval '2 minutes') ->> 'status', 'locked');
select pg_temp.expect('the correction stands', pg_temp.score_of(:aU, :P1), '13/2/Fixed/%');
select pg_temp.expect('the judge sees it, marked edited',
  (select (a -> 'my_score' ->> 'total') || '/' || (a -> 'my_score' ->> 'edited_at' is not null)::text
     from (select pg_temp.me(:uU) -> 'assignments' -> 0 a) s), '13/true');
select pg_temp.expect('an organizer''s scores follow the rubric: 0 is refused',
  pg_temp.j(pg_temp.submit_as(:org, :aU, :P1, '{"impact": 0, "build": 4}')) ->> 'detail', 'impact must be a whole number from 1 to 10');
select pg_temp.expect('and so is a missing criterion', pg_temp.j(pg_temp.submit_as(:org, :aU, :P1, '{"impact": 5}')) ->> 'status', 'bad_scores');
select pg_temp.expect('only projects on the judge''s list', pg_temp.j(pg_temp.submit_as(:org, :aU, :P4, '{"impact": 5, "build": 4}')) ->> 'status', 'not_assigned');

-- Not checked in, no waiver, before the start: still fine for an organizer.
update public.attendees set waiver_signed_at = null where id = :aE;
update public.judging_settings set starts_at = now() + interval '30 minutes' where event_id = :'ev';
select pg_temp.expect('an organizer can enter a first score for a judge who isn''t checked in or signed, before the start',
  pg_temp.j(pg_temp.submit_as(:org, :aE, :P1, '{"impact": 1, "build": 1}', null)) ->> 'total', '2');
select pg_temp.expect('it''s marked as the organizer''s, with no earlier version', pg_temp.score_of(:aE, :P1) || '|' || pg_temp.edits(),
  '2/1/-/11111111-0000-0000-0000-000000000001/true|1');
select pg_temp.expect('the judge can''t overwrite it', pg_temp.submit(:uE, :P1, '{"impact": 9, "build": 5}') ->> 'status', 'locked');
update public.judging_settings set starts_at = now() - interval '5 hours', ends_at = now() - interval '4 hours' where event_id = :'ev';
select pg_temp.expect('and long after the close', pg_temp.j(pg_temp.submit_as(:org, :aE, :P1, '{"impact": 2, "build": 1}', null)) ->> 'total', '3');
select pg_temp.expect('an edit of an organizer''s entry keeps who entered it',
  (select edited_by::text from public.judging_score_edits where attendee_id = :aE), '11111111-0000-0000-0000-000000000001');
select pg_temp.expect('the score still counts as an organizer''s after that edit, and a corrected one as the judge''s',
  (select string_agg(t.name || ':' || public.judging_entered_by_organizer(s)::text, ',' order by t.name)
     from public.judging_scores s join public.attendees t on t.id = s.attendee_id
    where s.project_id = :P1 and s.attendee_id in (:aE, :aU)), 'Eve Judge:true,Uma Judge:false');
select pg_temp.expect('so it puts the judge at no table, and isn''t their last score',
  (select (j ->> 'scored') || '/' || coalesce(j ->> 'last_project_id', '-') || '/' || coalesce(j ->> 'last_scored_at', '-')
     from jsonb_array_elements(pg_temp.j(pg_temp.val_as(:org, 'authenticated', format('select public.judging_console(%L)::text', :'ev'))) -> 'judges') j
    where j ->> 'attendee_id' = :aE::text), '1/-/-');
delete from public.judging_scores where attendee_id = :aE;
delete from public.judging_score_edits where attendee_id = :aE;
update public.attendees set waiver_signed_at = now() where id = :aE;
update public.judging_settings set starts_at = now() - interval '1 hour', ends_at = now() + interval '1 hour' where event_id = :'ev';


-- 5. The judging window -----------------------------------------------------------------
-- The end time is a warning: scores are taken until ends_at + grace_seconds (10
-- minutes by default). After that only an offline phone catching up gets in: a
-- score tapped before the late window closed that arrives within 30 minutes.
select pg_temp.expect('the late window is 10 minutes by default (column and settings)',
  (select grace_seconds::text from public.judging_settings where event_id = :'ev') || '/'
  || (select column_default from information_schema.columns
       where table_schema = 'public' and table_name = 'judging_settings' and column_name = 'grace_seconds'), '600/600');
-- A score is final once it's in, so each check starts from none.
create function pg_temp.fresh() returns void language sql as $$
  delete from public.judging_scores where attendee_id = 'aaaaaaaa-0000-0000-0000-000000000001' and project_id = 'bbbbbbbb-0000-0000-0000-000000000003' $$;
update public.judging_settings set starts_at = now() + interval '30 minutes' where event_id = :'ev';
select pg_temp.expect('before starts_at gets not_open', pg_temp.submit(:uU, :P3, '{"impact": 5, "build": 5}') ->> 'status', 'not_open');
update public.judging_settings set starts_at = now() - interval '1 hour', ends_at = now() + interval '5 minutes' where event_id = :'ev';
select pg_temp.expect('before the end: ok', pg_temp.submit(:uU, :P3, '{"impact": 5, "build": 5}') ->> 'status', 'ok');
update public.judging_settings set ends_at = now() - interval '1 minute' where event_id = :'ev';
select pg_temp.fresh();
select pg_temp.expect('in the late window, a score tapped after the end is taken',
  pg_temp.submit(:uU, :P3, '{"impact": 4, "build": 4}', now() - interval '30 seconds') ->> 'status', 'ok');
select pg_temp.fresh();
select pg_temp.expect('in the late window, a score with no tap time is taken too',
  pg_temp.submit(:uU, :P3, '{"impact": 5, "build": 4}') ->> 'status', 'ok');
update public.judging_settings set ends_at = now() - interval '9 minutes 30 seconds' where event_id = :'ev';
select pg_temp.fresh();
select pg_temp.expect('near the end of the late window, a score still counts',
  (select (r ->> 'status') || '/' || (r ->> 'total') from pg_temp.submit(:uU, :P3, '{"impact": 6, "build": 4}') r), 'ok/10');
select pg_temp.expect('but it can''t be changed', pg_temp.submit(:uU, :P3, '{"impact": 7, "build": 4}') ->> 'status', 'locked');
select pg_temp.expect('in the late window, no new timer: closed, saying scores still count',
  (select (r ->> 'status') || '/' || (r ->> 'detail' like '%can still be submitted%')::text || '/' || (r ? 'scores_until')::text
     from pg_temp.timer(:uU, 'judging_start_timer', :P1) r), 'closed/true/true');
select pg_temp.expect('not even with Start anyway', pg_temp.timer(:uB, 'judging_start_timer', :P1, true) ->> 'status', 'closed');
select pg_temp.expect('the refused timers left nothing behind', (select count(*)::text from public.judging_sessions), '0');
update public.judging_settings set ends_at = now() - interval '11 minutes' where event_id = :'ev';
select pg_temp.fresh();
select pg_temp.expect('after the late window, a live score is closed',
  pg_temp.submit(:uU, :P3, '{"impact": 1, "build": 1}') ->> 'status', 'closed');
select pg_temp.expect('after the late window, a score tapped after it closed is closed',
  pg_temp.submit(:uU, :P3, '{"impact": 1, "build": 1}', now() - interval '30 seconds') ->> 'status', 'closed');
select pg_temp.expect('after the late window, no timer either', pg_temp.timer(:uU, 'judging_start_timer', :P1) ->> 'detail', 'Judging is closed.');
select pg_temp.expect('offline catch-up: tapped before the late window closed, arriving within 30 minutes: ok',
  (select (r ->> 'status') || '/' || (r ->> 'total') from pg_temp.submit(:uU, :P3, '{"impact": 5, "build": 5}', now() - interval '2 minutes') r), 'ok/10');
update public.judging_settings set ends_at = now() - interval '41 minutes' where event_id = :'ev';
select pg_temp.fresh();
select pg_temp.expect('offline catch-up ends 30 minutes after the late window closed',
  pg_temp.submit(:uU, :P3, '{"impact": 1, "build": 1}', now() - interval '40 minutes') ->> 'status', 'closed');
update public.judging_settings set grace_seconds = 0, ends_at = now() - interval '1 minute' where event_id = :'ev';
select pg_temp.expect('with no late window, a live score after the end is closed',
  pg_temp.submit(:uU, :P3, '{"impact": 1, "build": 1}') ->> 'status', 'closed');
select pg_temp.expect('and a score tapped before the end still catches up',
  pg_temp.submit(:uU, :P3, '{"impact": 5, "build": 5}', now() - interval '2 minutes') ->> 'status', 'ok');
update public.judging_settings set starts_at = now() - interval '6 hours', ends_at = now() - interval '5 hours' where event_id = :'ev';
select pg_temp.expect('a retry of a score that got in is ok even long after the close',
  pg_temp.submit(:uU, :P3, '{"impact": 5, "build": 5}') ->> 'status', 'ok');
select pg_temp.expect('the refused scores changed nothing',
  (select total || '/' || submit_count from public.judging_scores where attendee_id = :aU and project_id = :P3), '10/1');
update public.judging_settings set grace_seconds = 600, ends_at = null where event_id = :'ev';
select pg_temp.fresh();
select pg_temp.expect('no end time: open', pg_temp.submit(:uU, :P3, '{"impact": 5, "build": 5}') ->> 'status', 'ok');
update public.judging_settings set starts_at = now() - interval '1 hour', ends_at = now() + interval '1 hour' where event_id = :'ev';


-- 6. Pitch timers -------------------------------------------------------------------------
select pg_temp.expect('a judge starts the timer',
  (select (r ->> 'status') || '/' || (r ->> 'duration_seconds') || '/' || (r ->> 'started_at' is not null)::text
     from pg_temp.timer(:uU, 'judging_start_timer', :P1) r), 'ok/300/true');
select pg_temp.expect('another judge''s live timer: busy, how long, by whom',
  pg_temp.timer(:uB, 'judging_start_timer', :P1)::text, '{"status": "busy", "by_name": "Uma Judge", "remaining_seconds": 300}');
select pg_temp.expect('with force it''s ok', pg_temp.timer(:uB, 'judging_start_timer', :P1, true) ->> 'status', 'ok');
select pg_temp.expect('the first judge now sees the other''s timer',
  (select (s ->> 'project_id') || '/' || (s ->> 'mine') || '/' || (s ->> 'by_name') || '/' || (s ->> 'duration_seconds')
     from (select pg_temp.me(:uU) -> 'sessions' -> 0 s) x), 'bbbbbbbb-0000-0000-0000-000000000001/false/Bo Judge/300');
select pg_temp.expect('and it''s mine for its owner', pg_temp.me(:uB) -> 'sessions' -> 0 ->> 'mine', 'true');
-- (A check of the table goes in its own statement: one statement can't see what a call inside it wrote.)
select pg_temp.expect('ending someone else''s timer is ok', pg_temp.timer(:uU, 'judging_end_timer', :P1) ->> 'status', 'ok');
select pg_temp.expect('but does nothing', (select coalesce(ended_at::text, 'live') from public.judging_sessions where project_id = :P1), 'live');
select pg_temp.expect('the owner ends it', pg_temp.timer(:uB, 'judging_end_timer', :P1) ->> 'status', 'ok');
select pg_temp.expect('and it''s ended', (select (ended_at is not null)::text from public.judging_sessions where project_id = :P1), 'true');
select pg_temp.expect('an ended timer is not listed', jsonb_array_length(pg_temp.me(:uU) -> 'sessions')::text, '0');
select pg_temp.expect('an ended timer is free', pg_temp.timer(:uU, 'judging_start_timer', :P1) ->> 'status', 'ok');
update public.judging_sessions set started_at = now() - interval '6 minutes' where project_id = :P1;
select pg_temp.expect('an expired timer is free', pg_temp.timer(:uB, 'judging_start_timer', :P1) ->> 'status', 'ok');
select pg_temp.expect('the timer needs an assignment', pg_temp.timer(:uU, 'judging_start_timer', :P4) ->> 'status', 'not_assigned');
select pg_temp.expect('a non-judge can''t start one', pg_temp.timer(:uH, 'judging_start_timer', :P1) ->> 'status', 'not_judge');
select pg_temp.expect('or end one', pg_temp.timer(:uH, 'judging_end_timer', :P1) ->> 'status', 'not_judge');


-- 7. Not here, come back later --------------------------------------------------------------
select pg_temp.expect('defer counts', pg_temp.timer(:uU, 'judging_defer', :P2)::text, '{"status": "ok", "deferred_count": 1}');
select pg_temp.expect('a deferred project moves to the end of the list', pg_temp.titles(:uU), 'Solar Sharing,Clean Air,Food Map');
select pg_temp.expect('and shows when it was deferred', (pg_temp.me(:uU) -> 'assignments' -> 2 ->> 'deferred_at' is not null)::text, 'true');
select pg_temp.expect('scoring it clears the defer', pg_temp.submit(:uU, :P2, '{"impact": 6, "build": 2}') ->> 'status', 'ok');
select pg_temp.expect('so it goes back to its place', pg_temp.titles(:uU), 'Solar Sharing,Food Map,Clean Air');
select pg_temp.expect('the count stays, the time is cleared',
  (select deferred_count || '/' || coalesce(deferred_at::text, 'none') from public.judging_assignments where attendee_id = :aU and project_id = :P2), '1/none');
select pg_temp.expect('deferring an unassigned project: not_assigned', pg_temp.timer(:uU, 'judging_defer', :P4) ->> 'status', 'not_assigned');
select pg_temp.expect('a non-judge can''t defer', pg_temp.timer(:uX, 'judging_defer', :P1) ->> 'status', 'not_judge');


-- 8. Organizers only -----------------------------------------------------------------------
create temp table org_calls (label text, stmt text);
insert into org_calls values
  ('console', format('select public.judging_console(%L)::text', :'ev')),
  ('save_settings', format($q$ select public.judging_save_settings(%L, '{"timer_seconds": 60}')::text $q$, :'ev')),
  ('set_judge_override', format($q$ select public.judging_set_judge_override(%L, %L, 'finance', null)::text $q$, :'ev', :aO)),
  ('set_judge_left', format('select public.judging_set_judge_left(%L, %L, true)::text', :'ev', :aU)),
  ('import_projects', format($q$ select public.judging_import_projects(%L, '[]')::text $q$, :'ev')),
  ('solver_input', format('select public.judging_solver_input(%L)::text', :'ev')),
  ('save_run', format($q$ select public.judging_save_run(%L, 'fill', '{}', '{}', '{}')::text $q$, :'ev')),
  ('publish_run', format('select public.judging_publish_run(%L, gen_random_uuid())::text', :'ev')),
  ('discard_run', format('select public.judging_discard_run(%L, gen_random_uuid())::text', :'ev')),
  ('results', format('select public.judging_results(%L)::text', :'ev')),
  ('projects_needing_summary', format('select public.judging_projects_needing_summary(%L)::text', :'ev')),
  ('set_summaries', format($q$ select public.judging_set_summaries(%L, jsonb_build_array(jsonb_build_object('id', %L, 'summary', 'x')))::text $q$, :'ev', :P1)),
  ('set_tables', format($q$ select public.judging_set_tables(%L, jsonb_build_array(jsonb_build_object('project_id', %L, 'table_number', '9Z')))::text $q$, :'ev', :P1)),
  ('me_as', format('select public.judging_me_as(%L, %L)::text', :'ev', :aB)),
  ('submit_score_as', format($q$ select public.judging_submit_score_as(%L, %L, %L, '{"impact": 1, "build": 1}', null)::text $q$, :'ev', :aB, :P1));
grant select on org_calls to public;
select pg_temp.expect('someone signed in but not an organizer is refused: ' || label, pg_temp.val_as(:outsider, 'authenticated', stmt), 'P0001: Not authorized')
  from org_calls order by label;
select pg_temp.expect('a judge is refused: ' || label, pg_temp.val_as(:uU, 'authenticated', stmt), 'P0001: Not authorized')
  from org_calls order by label;
select pg_temp.expect('an organizer of another event is refused: ' || label, pg_temp.val_as(:org2, 'authenticated', stmt), 'P0001: Not authorized')
  from org_calls order by label;
select pg_temp.expect('anon can''t call: ' || label, pg_temp.val_as(null, 'anon', stmt), '42501: %')
  from org_calls order by label;
select pg_temp.expect('the refused calls changed nothing',
  (select count(*)::text from public.judging_runs) || '/' || (select coalesce(summary, 'none') from public.judging_projects where id = :P1)
  || (select coalesce(string_agg(attendee_id::text, ','), '') from public.judging_judge_overrides where attendee_id in (:aO, :aU))
  || '/' || (select timer_seconds::text from public.judging_settings where event_id = :'ev'), '0/none/300');


-- 9. Import ----------------------------------------------------------------------------------
create function pg_temp.import(p_rows jsonb) returns text language sql as $$
  select pg_temp.val_as('11111111-0000-0000-0000-000000000001', 'authenticated',
    format('select public.judging_import_projects(%L, %L)::text', current_setting('t.ev2'), p_rows)) $$;
create function pg_temp.row(p_slug text, p_title text, p_track text, p_extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('devpost_url', 'https://devpost.example.com/software/' || p_slug, 'title', p_title, 'track', p_track,
                            'description', null, 'video_url', null, 'repo_url', null, 'try_it_url', null,
                            'challenges', '[]'::jsonb, 'team_size', 2, 'submitted_at', '2027-01-11T10:00:00-05:00') || p_extra $$;
create function pg_temp.placed(p_result text) returns text language sql as $$
  select string_agg((x.v ->> 'title') || ':' || (x.v ->> 'table_number'), ',' order by x.ord)
    from jsonb_array_elements(pg_temp.j(p_result) -> 'inserted') with ordinality as x(v, ord) $$;

create temp table batch1 as select jsonb_build_array(
  pg_temp.row('zeta', 'Zeta', 'entertainment'),
  pg_temp.row('beta', 'Beta', 'social_good'),
  pg_temp.row('alpha', 'Alpha', 'social_good',
    '{"challenges": ["Best Use of Data", " Sponsor X ", ""], "team_size": 3, "description": "Alpha desc", "repo_url": "https://github.example.com/a"}'),
  pg_temp.row('alpha-two', 'Alpha', 'social_good'),
  pg_temp.row('gamma', 'Gamma', 'finance'),
  pg_temp.row('delta', 'Delta', 'biotech_life_sciences'),
  pg_temp.row('ward', 'Ward', 'defense_cybersecurity', '{"table_number": "X9"}'),
  pg_temp.row('beta', 'Beta Again', 'social_good')) as body;
create temp table imported (n int primary key, result text);
insert into imported select 1, pg_temp.import((select body from batch1));
select pg_temp.expect('first import: zones in track order, titles in order, numbered from 1; a given table number is kept',
  pg_temp.placed((select result from imported where n = 1)), 'Alpha:1,Alpha:2,Beta:3,Delta:4,Ward:X9,Gamma:5,Zeta:6');
select pg_temp.expect('a URL repeated in the batch counts as existing',
  pg_temp.j((select result from imported where n = 1)) ->> 'skipped_existing', '1');
select pg_temp.expect('slugs are unique per event',
  (select string_agg(slug, ',' order by slug) from public.judging_projects where event_id = :'ev2'), 'alpha,alpha-2,beta,delta,gamma,ward,zeta');
select pg_temp.expect('the first row for a URL wins', (select title from public.judging_projects where slug = 'beta'), 'Beta');
select pg_temp.expect('fields are kept; challenges trimmed, empties dropped',
  (select array_to_string(challenges, '|') || '/' || team_size || '/' || description || '/' || repo_url || '/' || status || '/'
          || (submitted_at = '2027-01-11T15:00:00Z')::text
     from public.judging_projects where event_id = :'ev2' and slug = 'alpha'),
  'Best Use of Data|Sponsor X/3/Alpha desc/https://github.example.com/a/active/true');

insert into imported select 2, pg_temp.import((select body from batch1)
  || jsonb_build_array(pg_temp.row('omega', 'Omega', 'entertainment'), pg_temp.row('aardvark', 'Aardvark', 'social_good')));
select pg_temp.expect('re-import: only new URLs, numbered after the max',
  pg_temp.placed((select result from imported where n = 2)) || '/' || (pg_temp.j((select result from imported where n = 2)) ->> 'skipped_existing'),
  'Aardvark:7,Omega:8/8');
insert into imported select 3, pg_temp.import(jsonb_build_array(
  pg_temp.row('tenth', 'Tenth', 'finance', '{"table_number": 10}'), pg_temp.row('next', 'Next', 'social_good')));
select pg_temp.expect('table numbers compare as numbers (10 > 8), including ones given in the batch',
  pg_temp.placed((select result from imported where n = 3)), 'Next:11,Tenth:10');
select pg_temp.expect('a row whose track isn''t a key (a-z, 0-9, _) stops the whole import',
  pg_temp.import(jsonb_build_array(pg_temp.row('fine', 'Fine', 'finance'), pg_temp.row('bad', 'Bad', 'Machine Learning'))), 'P0001: Row 2%');
select pg_temp.expect('a row without a title stops the whole import',
  pg_temp.import(jsonb_build_array(pg_temp.row('untitled', '  ', 'finance'))), 'P0001: Row 1%');
select pg_temp.expect('rows must be a list', pg_temp.import('{"title": "x"}'), 'P0001: %');
select pg_temp.expect('nothing from the refused imports', (select count(*)::text from public.judging_projects where event_id = :'ev2'), '11');
select pg_temp.expect('a title with no letters imports',
  pg_temp.j(pg_temp.import(jsonb_build_array(pg_temp.row('hangul', 'ㄖ', 'finance')))) -> 'inserted' -> 0 ->> 'title', 'ㄖ');
select pg_temp.expect('with slug project', (select slug from public.judging_projects where devpost_url like '%/hangul'), 'project');


-- 10. Runs and publishing --------------------------------------------------------------------
create function pg_temp.pid(p_slug text) returns uuid language sql as $$
  select id from public.judging_projects where event_id = current_setting('t.ev2')::uuid and slug = p_slug $$;
create function pg_temp.add(p_attendee uuid, p_slug text, p_position int, p_anchor boolean default false) returns jsonb language sql as $$
  select jsonb_build_object('attendee_id', p_attendee, 'project_id', pg_temp.pid(p_slug), 'is_anchor', p_anchor, 'position', p_position) $$;
create function pg_temp.aid(p_attendee uuid, p_slug text) returns uuid language sql as $$
  select id from public.judging_assignments where attendee_id = p_attendee and project_id = pg_temp.pid(p_slug) and active $$;
create function pg_temp.org(p_sql text) returns text language sql as $$
  select pg_temp.val_as('11111111-0000-0000-0000-000000000001', 'authenticated', p_sql) $$;
create function pg_temp.save_run(p_kind text, p_proposal jsonb, p_config jsonb default '{"judges_per_project": 2}') returns text language sql as $$
  select pg_temp.org(format($q$ select public.judging_save_run(%L, %L, %L, '{"tracks": [], "warnings": []}', %L)::text $q$,
    current_setting('t.ev2'), p_kind, p_config, p_proposal)) $$;
create function pg_temp.solver_judges(p_event text) returns text language sql as $$
  select coalesce(string_agg(x ->> 'name', ',' order by x ->> 'name'), 'none')
    from jsonb_array_elements(pg_temp.j(pg_temp.org(format('select public.judging_solver_input(%L)::text', p_event))) -> 'judges') x $$;
create function pg_temp.left_at(p_event text, p_attendee uuid) returns text language sql as $$
  select coalesce((select coalesce(o.left_at::text, 'here') from public.judging_judge_overrides o
                    where o.event_id = p_event::uuid and o.attendee_id = p_attendee), 'no row') $$;
-- The import event's judges judge Social Good.
select pg_temp.org(format('select public.judging_set_judge_override(%L, %L, %L, null)::text', :'ev2', k, 'social_good'))
  from unnest(array[:k1, :k2, :k3]::uuid[]) k;
select pg_temp.expect('the solver sees the import event''s judges', pg_temp.solver_judges(:'ev2'), 'Kai One,Kim Two,Kit Three');
create function pg_temp.publish(p_run text) returns text language sql as $$
  select pg_temp.org(format('select public.judging_publish_run(%L, %L)::text', current_setting('t.ev2'), p_run)) $$;
create function pg_temp.live() returns text language sql as $$
  select string_agg(t.name || '>' || p.slug || '@' || a.position, ',' order by t.name, a.position)
    from public.judging_assignments a join public.attendees t on t.id = a.attendee_id join public.judging_projects p on p.id = a.project_id
   where a.event_id = current_setting('t.ev2')::uuid and a.active $$;

create temp table runs (name text primary key, id text);
insert into runs select 'first', pg_temp.save_run('initial', jsonb_build_object(
  'add', jsonb_build_array(pg_temp.add(:k1, 'alpha', 1, true), pg_temp.add(:k1, 'beta', 2), pg_temp.add(:k2, 'alpha', 1, true), pg_temp.add(:k2, 'beta', 2)),
  'deactivate', '[]'::jsonb));
select pg_temp.expect('save_run returns the new run''s id, a bare uuid', (select id from runs where name = 'first'), '________-____-____-____-____________');
select pg_temp.expect('a saved run is a draft with its config, report and proposal',
  (select r.status || '/' || r.kind || '/' || (r.config ->> 'judges_per_project') || '/' || jsonb_array_length(r.proposal -> 'add') || '/' || (r.created_by is not null)::text
     from public.judging_runs r where r.id = (select id from runs where name = 'first')::uuid), 'draft/initial/2/4/true');
select pg_temp.expect('a draft gives nobody anything yet', coalesce(pg_temp.live(), 'none'), 'none');
select pg_temp.expect('publishing the initial run',
  pg_temp.publish((select id from runs where name = 'first')), '{"added": 4, "deactivated": 0}');
select pg_temp.expect('the rows are live, in order', pg_temp.live(), 'Kai One>alpha@1,Kai One>beta@2,Kim Two>alpha@1,Kim Two>beta@2');
select pg_temp.expect('anchors and the run are recorded',
  (select count(*)::text from public.judging_assignments where is_anchor and run_id = (select id from runs where name = 'first')::uuid), '2');
select pg_temp.expect('the run is published',
  (select status || '/' || (published_at is not null)::text || '/' || (published_by is not null)::text from public.judging_runs
    where id = (select id from runs where name = 'first')::uuid), 'published/true/true');
select pg_temp.expect('a published run can''t be published again', pg_temp.publish((select id from runs where name = 'first')), 'P0001: %draft%');

insert into runs select 'second', pg_temp.save_run('initial', jsonb_build_object(
  'add', jsonb_build_array(pg_temp.add(:k1, 'alpha', 1, true), pg_temp.add(:k3, 'beta', 1))));
select pg_temp.expect('an initial re-publish before any scores replaces the old rows',
  pg_temp.publish((select id from runs where name = 'second')), '{"added": 2, "deactivated": 4}');
select pg_temp.expect('only the new rows are live', pg_temp.live(), 'Kai One>alpha@1,Kit Three>beta@1');
select pg_temp.expect('the old initial run is discarded',
  (select status from public.judging_runs where id = (select id from runs where name = 'first')::uuid), 'discarded');

create temp table kept as select pg_temp.aid(:k1, 'alpha') as k1_alpha, pg_temp.aid(:k3, 'beta') as k3_beta;
insert into runs select 'fill', pg_temp.save_run('fill', jsonb_build_object(
  'add', jsonb_build_array(pg_temp.add(:k1, 'alpha', 1), pg_temp.add(:k2, 'delta', 1), pg_temp.add(:k1, 'gamma', 1))));
select pg_temp.expect('fill adds what''s new, skipping live pairs',
  pg_temp.publish((select id from runs where name = 'fill')), '{"added": 2, "deactivated": 0}');
select pg_temp.expect('fill appends after each judge''s list', pg_temp.live(), 'Kai One>alpha@1,Kai One>gamma@2,Kim Two>delta@1,Kit Three>beta@1');
select pg_temp.expect('fill leaves the existing rows alone',
  (select (k1_alpha = pg_temp.aid(:k1, 'alpha') and k3_beta = pg_temp.aid(:k3, 'beta'))::text from kept)
  || '/' || (select is_anchor::text from public.judging_assignments where id = (select k1_alpha from kept)), 'true/true');
select pg_temp.expect('fill doesn''t discard the initial run',
  (select status from public.judging_runs where id = (select id from runs where name = 'second')::uuid), 'published');

-- Judging starts: k1 scores alpha.
insert into public.judging_scores (event_id, attendee_id, project_id, track, scores, total)
values (:'ev2', :k1, pg_temp.pid('alpha'), 'social_good', '{"impact": 6, "build": 6}', 12);
insert into runs select 'third', pg_temp.save_run('initial', jsonb_build_object(
  'add', jsonb_build_array(pg_temp.add(:k2, 'alpha', 1))));
select pg_temp.expect('the initial publish refuses once scores exist', pg_temp.publish((select id from runs where name = 'third')), 'P0001: Judging has started');
select pg_temp.expect('and nothing moved', pg_temp.live(), 'Kai One>alpha@1,Kai One>gamma@2,Kim Two>delta@1,Kit Three>beta@1');
select pg_temp.expect('the refused run is still a draft',
  (select status from public.judging_runs where id = (select id from runs where name = 'third')::uuid), 'draft');

insert into runs select 'reassign', pg_temp.save_run('reassign', jsonb_build_object(
  'add', jsonb_build_array(pg_temp.add(:k3, 'gamma', 1)),
  'deactivate', jsonb_build_array(pg_temp.aid(:k1, 'alpha'), pg_temp.aid(:k1, 'gamma'))), jsonb_build_object('attendee_id', :k1));
select pg_temp.expect('not left before the reassign is published', pg_temp.left_at(:'ev2', :k1), 'here');
select pg_temp.expect('reassign deactivates only unscored rows',
  pg_temp.publish((select id from runs where name = 'reassign')), '{"added": 1, "deactivated": 1}');
select pg_temp.expect('the scored row stays, the unscored one moved', pg_temp.live(), 'Kai One>alpha@1,Kim Two>delta@1,Kit Three>beta@1,Kit Three>gamma@2');
select pg_temp.expect('publishing a reassign marks the judge as left', (pg_temp.left_at(:'ev2', :k1) <> 'here')::text, 'true');
select pg_temp.expect('their track override stays', (select track from public.judging_judge_overrides where attendee_id = :k1), 'social_good');
select pg_temp.expect('the solver drops a judge who left', pg_temp.solver_judges(:'ev2'), 'Kim Two,Kit Three');
select pg_temp.expect('Back brings them back',
  pg_temp.org(format('select public.judging_set_judge_left(%L, %L, false)::text', :'ev2', :k1)), '{"status": "ok"}');
select pg_temp.expect('and the solver sees them again', pg_temp.solver_judges(:'ev2') || '/' || pg_temp.left_at(:'ev2', :k1), 'Kai One,Kim Two,Kit Three/here');
select pg_temp.expect('a reassign without an attendee in its config publishes',
  pg_temp.publish(pg_temp.save_run('reassign', '{}')), '{"added": 0, "deactivated": 0}');
select pg_temp.expect('and marks nobody', (select count(*)::text from public.judging_judge_overrides where left_at is not null), '0');
select pg_temp.expect('a reassign whose attendee_id isn''t an id still publishes',
  pg_temp.publish(pg_temp.save_run('reassign', '{}', '{"attendee_id": "kai"}')), '{"added": 0, "deactivated": 0}');

select pg_temp.expect('discarding a draft',
  pg_temp.j(pg_temp.org(format('select public.judging_discard_run(%L, %L)::text', :'ev2', (select id from runs where name = 'third')))) ->> 'status', 'discarded');
select pg_temp.expect('only a draft can be discarded',
  pg_temp.org(format('select public.judging_discard_run(%L, %L)::text', :'ev2', (select id from runs where name = 'third'))), 'P0001: %draft%');
select pg_temp.expect('a discarded run can''t be published', pg_temp.publish((select id from runs where name = 'third')), 'P0001: %draft%');
select pg_temp.expect('a run of another event is not found',
  pg_temp.org(format('select public.judging_publish_run(%L, %L)::text', :'ev', (select id from runs where name = 'reassign'))), 'P0001: Run not found');
select pg_temp.expect('an unknown kind is refused', pg_temp.save_run('shuffle', '{}'), 'P0001: %');
select pg_temp.expect('a proposal row without a project is refused',
  pg_temp.save_run('fill', jsonb_build_object('add', jsonb_build_array(jsonb_build_object('attendee_id', :k1)))), 'P0001: %');
select pg_temp.expect('a deactivate entry that isn''t an id is refused',
  pg_temp.save_run('fill', '{"deactivate": ["nope"]}'), 'P0001: %');
insert into runs select 'foreign', pg_temp.save_run('fill', jsonb_build_object(
  'add', jsonb_build_array(jsonb_build_object('attendee_id', :k2, 'project_id', :P1))));
select pg_temp.expect('publishing a project from another event is refused', pg_temp.publish((select id from runs where name = 'foreign')), 'P0001: %event%');
select pg_temp.expect('an empty proposal saves', pg_temp.save_run('fill', null), '________-____-____-____-____________');


-- 11. Judge overrides and the solver's input --------------------------------------------------
create function pg_temp.override(p_attendee uuid, p_track text, p_email text) returns text language sql as $$
  select pg_temp.org(format('select public.judging_set_judge_override(%L, %L, %L, %L)::text', current_setting('t.ev'), p_attendee, p_track, p_email)) $$;
create function pg_temp.solver() returns jsonb language sql as $$
  select pg_temp.j(pg_temp.org(format('select public.judging_solver_input(%L)::text', current_setting('t.ev')))) $$;
select pg_temp.expect('an override track',
  pg_temp.override(:aO, 'social_good', null), '{"track": "social_good", "alt_email": null, "attendee_id": "aaaaaaaa-0000-0000-0000-000000000007", "track_source": "override"}');
select pg_temp.expect('solver judges: checked in, with a track key (override wins; no sponsor, no unchecked, no trackless)',
  (select string_agg((x ->> 'name') || ':' || (x ->> 'track'), ',' order by x ->> 'name') from jsonb_array_elements(pg_temp.solver() -> 'judges') x),
  'Ann Judge:finance,Bo Judge:social_good,Oli Judge:social_good,Uma Judge:social_good,Xan Judge:social_good');
select pg_temp.expect('solver projects: active ones, in table order',
  (select string_agg(x ->> 'table_number', ',') from jsonb_array_elements(pg_temp.solver() -> 'projects') x), '1,2,3,4,5');
select pg_temp.expect('solver live rows say which are scored, with positions',
  (select count(*) || '/' || count(*) filter (where (x ->> 'scored')::boolean) || '/' || max((x ->> 'position')::int)
     from jsonb_array_elements(pg_temp.solver() -> 'live') x), '7/4/3');
select pg_temp.expect('a live row has its keys',
  (pg_temp.solver() -> 'live' -> 0 ?& array['assignment_id', 'attendee_id', 'project_id', 'is_anchor', 'scored', 'position'])::text, 'true');
select pg_temp.expect('solver settings come along', pg_temp.solver() -> 'settings' ->> 'judges_per_project', '3');
select pg_temp.expect('an alt email is unique per event',
  pg_temp.override(:aO, 'social_good', 'Alt@Example.com'), 'P0001: %already%');
select pg_temp.expect('the unique index backs it up',
  (select pg_temp.val_as(null, 'service_role', format($q$ insert into public.judging_judge_overrides (event_id, attendee_id, alt_email)
     values (%L, %L, 'alt@example.com') returning 'inserted' $q$, :'ev', :aB))), '23505: %');
select pg_temp.expect('the track must be on the event''s list (here the DH27 five)', pg_temp.override(:aO, 'sponsor_challenge', null), 'P0001: %track%');
select pg_temp.expect('the email must look like one', pg_temp.override(:aO, null, 'not an email'), 'P0001: %email%');
select pg_temp.expect('only judges of this event', pg_temp.override(:aH, 'finance', null), 'P0001: %judge%');
select pg_temp.expect('not a judge from another event', pg_temp.override(:k1, 'finance', null), 'P0001: %judge%');
select pg_temp.expect('null clears the override',
  (select (o ->> 'track_source') || '/' || (o ->> 'track') from pg_temp.j(pg_temp.override(:aO, null, null)) o), 'application/finance');
select pg_temp.expect('the override row is gone', (select count(*)::text from public.judging_judge_overrides where attendee_id = :aO), '0');
select pg_temp.expect('Left by hand', pg_temp.org(format('select public.judging_set_judge_left(%L, %L, true)::text', :'ev', :aB)), '{"status": "ok"}');
select pg_temp.expect('makes an override row with left_at', (pg_temp.left_at(:'ev', :aB) not in ('here', 'no row'))::text, 'true');
select pg_temp.expect('the solver skips them', (pg_temp.solver_judges(:'ev') like '%Bo Judge%')::text, 'false');
select pg_temp.override(:aB, null, null);
select pg_temp.expect('clearing their track and email keeps left_at', (pg_temp.left_at(:'ev', :aB) not in ('here', 'no row'))::text, 'true');
select pg_temp.expect('Back', pg_temp.org(format('select public.judging_set_judge_left(%L, %L, false)::text', :'ev', :aB)), '{"status": "ok"}');
select pg_temp.expect('with nothing else set removes the row', pg_temp.left_at(:'ev', :aB), 'no row');
select pg_temp.expect('Left only for judges of the event',
  pg_temp.org(format('select public.judging_set_judge_left(%L, %L, true)::text', :'ev', :aH)), 'P0001: %judge%');
select pg_temp.override(:aO, 'social_good', null);


-- 12. Settings ---------------------------------------------------------------------------------
create function pg_temp.settings(p_event text, p jsonb) returns text language sql as $$
  select pg_temp.org(format('select public.judging_save_settings(%L, %L)::text', p_event, p)) $$;
select pg_temp.expect('known keys are saved, unknown ones ignored, the rest kept',
  (select (s ->> 'timer_seconds') || '/' || (s ->> 'grace_seconds') || '/' || (s ->> 'starts_at' is not null)::text || '/' || (s ? 'vibes')::text
     from pg_temp.j(pg_temp.settings(:'ev', '{"timer_seconds": 240, "grace_seconds": "90", "vibes": 1}')) s), '240/90/true/false');
select pg_temp.expect('who saved it', (select (updated_by = :org)::text from public.judging_settings where event_id = :'ev'), 'true');
select pg_temp.expect('the end must be after the start',
  pg_temp.settings(:'ev', jsonb_build_object('starts_at', now(), 'ends_at', now() - interval '1 hour')), 'P0001: %');
select pg_temp.expect('timer must be positive', pg_temp.settings(:'ev', '{"timer_seconds": 0}'), 'P0001: %');
select pg_temp.expect('judges per project must be a whole number', pg_temp.settings(:'ev', '{"judges_per_project": "three"}'), 'P0001: %');
select pg_temp.expect('grace must be whole', pg_temp.settings(:'ev', '{"grace_seconds": 2.5}'), 'P0001: %');
select pg_temp.expect('grace can''t be negative', pg_temp.settings(:'ev', '{"grace_seconds": -1}'), 'P0001: grace_seconds must be a whole number from 0 to 3600.');
select pg_temp.expect('grace is at most an hour', pg_temp.settings(:'ev', '{"grace_seconds": 3601}'), 'P0001: grace_seconds must be a whole number from 0 to 3600.');
select pg_temp.expect('an hour of grace is fine', pg_temp.j(pg_temp.settings(:'ev', '{"grace_seconds": 3600}')) ->> 'grace_seconds', '3600');
select pg_temp.expect('and so is none', pg_temp.j(pg_temp.settings(:'ev', '{"grace_seconds": 0}')) ->> 'grace_seconds', '0');
select pg_temp.expect('grace can''t be cleared', pg_temp.settings(:'ev', '{"grace_seconds": null}'), 'P0001: grace_seconds is required.');
select pg_temp.settings(:'ev', '{"grace_seconds": 90}');
select pg_temp.expect('timer can''t be cleared', pg_temp.settings(:'ev', '{"timer_seconds": null}'), 'P0001: timer_seconds is required.');
select pg_temp.expect('settings must be an object', pg_temp.settings(:'ev', '[1]'), 'P0001: %');
select pg_temp.expect('rubric criteria must be a list', pg_temp.settings(:'ev', '{"rubrics": {"finance": {"criteria": {}}}}'), 'P0001: %');
select pg_temp.expect('rubric criterion keys must be unique',
  pg_temp.settings(:'ev', '{"rubrics": {"finance": {"criteria": [{"key": "a", "max": 5}, {"key": "a", "max": 5}]}}}'), 'P0001: %');
select pg_temp.expect('max projects per judge can be set',
  pg_temp.j(pg_temp.settings(:'ev', '{"max_projects_per_judge": 8}')) ->> 'max_projects_per_judge', '8');
select pg_temp.expect('and cleared',
  coalesce(pg_temp.j(pg_temp.settings(:'ev', '{"max_projects_per_judge": null}')) ->> 'max_projects_per_judge', 'null'), 'null');
select pg_temp.expect('rubrics must use the event''s track keys (here the DH27 five)',
  pg_temp.settings(:'ev', '{"rubrics": {"ml": {"criteria": [{"key": "a", "name": "A", "max": 10}]}}}'), 'P0001: %');
select pg_temp.expect('rubric criteria need a positive max',
  pg_temp.settings(:'ev', '{"rubrics": {"finance": {"criteria": [{"key": "a", "name": "A", "max": 0}]}}}'), 'P0001: %');
select pg_temp.expect('the refused saves changed nothing',
  (select timer_seconds || '/' || judges_per_project || '/' || grace_seconds || '/' || (rubrics ? 'social_good')::text
     from public.judging_settings where event_id = :'ev'), '240/3/90/true');
select pg_temp.expect('judges see the new timer', pg_temp.me(:uU) -> 'settings' ->> 'timer_seconds', '240');
select pg_temp.expect('the pitch part is saved', pg_temp.j(pg_temp.settings(:'ev', '{"pitch_seconds": 90}')) ->> 'pitch_seconds', '90');
select pg_temp.expect('and judges see it', pg_temp.me(:uU) -> 'settings' ->> 'pitch_seconds', '90');
select pg_temp.expect('the pitch part can''t be longer than the timer',
  pg_temp.settings(:'ev', '{"pitch_seconds": 300}'), 'P0001: The pitch part (300 s) can''t be longer than the pitch timer (240 s).');
select pg_temp.expect('a shorter timer takes the pitch part down with it',
  (select (s ->> 'timer_seconds') || '/' || (s ->> 'pitch_seconds') from pg_temp.j(pg_temp.settings(:'ev', '{"timer_seconds": 60}')) s), '60/60');
select pg_temp.expect('timer and pitch together',
  (select (s ->> 'timer_seconds') || '/' || (s ->> 'pitch_seconds')
     from pg_temp.j(pg_temp.settings(:'ev', '{"timer_seconds": 240, "pitch_seconds": 120}')) s), '240/120');
select pg_temp.expect('a scored track''s criteria keys can''t change',
  pg_temp.settings(:'ev', '{"rubrics": {"social_good": {"criteria": [{"key": "impact", "name": "Impact", "max": 10}, {"key": "craft", "name": "Build", "max": 5}]},
                                          "finance": {"criteria": [{"key": "value", "name": "Value", "max": 10}]}}}'),
  'P0001: Already scored, so criteria keys and max points can''t change: Social Good%');
select pg_temp.expect('nor its max points',
  pg_temp.settings(:'ev', '{"rubrics": {"social_good": {"criteria": [{"key": "impact", "name": "Impact", "max": 20}, {"key": "build", "name": "Build", "max": 5}]},
                                          "finance": {"criteria": [{"key": "value", "name": "Value", "max": 10}]}}}'), 'P0001: Already scored%');
select pg_temp.expect('nor can a scored track''s rubric be dropped',
  pg_temp.settings(:'ev', '{"rubrics": {"finance": {"criteria": [{"key": "value", "name": "Value", "max": 10}]}}}'), 'P0001: Already scored%');
select pg_temp.expect('but its names, descriptions and order can',
  (select s -> 'rubrics' -> 'social_good' -> 'criteria' -> 0 ->> 'name'
     from pg_temp.j(pg_temp.settings(:'ev', '{"rubrics": {"social_good": {"criteria": [{"key": "build", "name": "Build quality", "max": "5"}, {"key": "impact", "name": "Real impact", "description": "Who it helps", "max": 10}]},
                                                             "finance": {"criteria": [{"key": "value", "name": "Value", "max": 10}]}}}')) s), 'Build quality');
select pg_temp.expect('and an unscored track can change freely',
  (select jsonb_array_length(s -> 'rubrics' -> 'biotech_life_sciences' -> 'criteria')::text
     from pg_temp.j(pg_temp.settings(:'ev', '{"rubrics": {"social_good": {"criteria": [{"key": "build", "name": "Build quality", "max": 5}, {"key": "impact", "name": "Real impact", "max": 10}]},
                                                             "finance": {"criteria": [{"key": "value", "name": "Value", "max": 10}]},
                                                             "biotech_life_sciences": {"criteria": [{"key": "a", "name": "A", "max": 4}, {"key": "b", "name": "B", "max": 6}]}}}')) s), '2');
select pg_temp.expect('the first save for an event fills in the defaults',
  (select (s ->> 'judges_per_project') || '/' || (s ->> 'anchors_per_track') || '/' || (s ->> 'timer_seconds') || '/' || coalesce(s ->> 'ends_at', 'open')
     from pg_temp.j(pg_temp.settings(:'ev2', '{}')) s), '3/0/300/open');
select pg_temp.expect('with a 10-minute late window',
  (select grace_seconds::text from public.judging_settings where event_id = :'ev2'), '600');


-- 13. The console ----------------------------------------------------------------------------
create temp table console as select pg_temp.j(pg_temp.org(format('select public.judging_console(%L)::text', :'ev'))) as c;
select pg_temp.expect('the five tracks, in order',
  (select string_agg(t ->> 'key', ',') from console, jsonb_array_elements(c -> 'tracks') t), 'social_good,biotech_life_sciences,defense_cybersecurity,finance,entertainment');
select pg_temp.expect('every judge attendee is listed, hackers aren''t',
  (select count(*)::text from console, jsonb_array_elements(c -> 'judges') j), '8');
select pg_temp.expect('a judge row: assigned, scored, deferred, code, email',
  (select (j ->> 'assigned') || '/' || (j ->> 'scored') || '/' || (j ->> 'deferred') || '/' || (j ->> 'code') || '/' || (j ->> 'email') || '/' || (j ->> 'checked_in_at' is not null)::text
     from console, jsonb_array_elements(c -> 'judges') j where j ->> 'name' = 'Uma Judge'), '3/3/0/JDG-J801/uma-roster@example.com/true');
select pg_temp.expect('track sources: override, application, none for a sponsor judge',
  (select string_agg((j ->> 'name') || ':' || coalesce(j ->> 'track', '-') || ':' || coalesce(j ->> 'track_source', '-'), ',' order by j ->> 'name')
     from console, jsonb_array_elements(c -> 'judges') j where j ->> 'name' in ('Oli Judge', 'Ann Judge', 'Sam Sponsor', 'Max Mentor')),
  'Ann Judge:finance:application,Max Mentor:-:-,Oli Judge:social_good:override,Sam Sponsor:-:-');
select pg_temp.expect('the alt email shows', (select j ->> 'alt_email' from console, jsonb_array_elements(c -> 'judges') j where j ->> 'name' = 'Ann Judge'), 'alt@example.com');
select pg_temp.expect('last scored, and left (here: not)',
  (select string_agg((j ->> 'name') || ':' || (j ->> 'last_scored_at' is not null)::text || ':' || (j ? 'left_at' and j ->> 'left_at' is null)::text, ',' order by j ->> 'name')
     from console, jsonb_array_elements(c -> 'judges') j where j ->> 'name' in ('Uma Judge', 'Eve Judge')), 'Eve Judge:false:true,Uma Judge:true:true');
select pg_temp.expect('a project row: assigned, scored, mean, summary key',
  (select (p ->> 'assigned') || '/' || (p ->> 'scored') || '/' || (p ->> 'mean_total') || '/' || (p ->> 'status') || '/' || (p ? 'summary')::text
     from console, jsonb_array_elements(c -> 'projects') p where p ->> 'title' = 'Solar Sharing'), '4/1/13.00/active/true');
select pg_temp.expect('projects in table order', (select string_agg(p ->> 'table_number', ',') from console, jsonb_array_elements(c -> 'projects') p), '1,2,3,4,5');
select pg_temp.expect('tally for Social Good',
  (select (t ->> 'projects') || '/' || (t ->> 'judges') || '/' || (t ->> 'judges_checked_in') || '/' || (t ->> 'assigned_judges') || '/'
          || (t ->> 'needed_slots') || '/' || (t ->> 'capacity_note')
     from console, jsonb_array_elements(c -> 'tally') t where t ->> 'track' = 'social_good'), '4/5/4/4/12/About 3 projects per judge');
select pg_temp.expect('tally warns when a track is short of judges',
  (select t ->> 'capacity_note' from console, jsonb_array_elements(c -> 'tally') t where t ->> 'track' = 'finance'), 'Only 1 checked-in judge%');
select pg_temp.expect('the note says when the load is over the max',
  public.judging_capacity_note(4, 4, 3, 1, 3), 'About 4 projects per judge, more than the max of 3');
select pg_temp.expect('tally has every track, empty ones without a note',
  (select count(*) || '/' || count(*) filter (where t ->> 'capacity_note' is null) from console, jsonb_array_elements(c -> 'tally') t), '5/3');
select pg_temp.expect('live timers', (select string_agg((s ->> 'attendee_id') || '/' || (s ->> 'duration_seconds'), ',') from console, jsonb_array_elements(c -> 'sessions') s),
  'aaaaaaaa-0000-0000-0000-000000000005/300');
-- Where each judge was last: a timer or a score, whichever is later.
savepoint seen;
delete from public.judging_sessions where event_id = :'ev';
update public.judging_scores set received_at = now() - interval '30 minutes' where event_id = :'ev';
update public.judging_scores set received_at = now() - interval '9 minutes' where attendee_id = :aU and project_id = :P1;
create function pg_temp.seen(p_attendee uuid) returns text language sql as $$
  select coalesce(p.title, '-') || '/' || coalesce(round(extract(epoch from now() - (j ->> 'last_seen_at')::timestamptz) / 60)::text, '-')
    from jsonb_array_elements(pg_temp.j(pg_temp.org(format('select public.judging_console(%L)::text', current_setting('t.ev')))) -> 'judges') j
    left join public.judging_projects p on p.id = (j ->> 'last_project_id')::uuid
   where j ->> 'attendee_id' = p_attendee::text $$;
select pg_temp.expect('last seen at the table they scored last',
  (select pg_temp.seen(:aU) = title || '/9' from public.judging_projects where id = :P1)::text, 'true');
insert into public.judging_sessions (event_id, project_id, attendee_id, started_at, duration_seconds, ended_at)
  values (:'ev', :P4, :aU, now() - interval '8 minutes', 300, now() - interval '6 minutes');
select pg_temp.expect('or timed, when that''s later',
  (select pg_temp.seen(:aU) = title || '/6' from public.judging_projects where id = :P4)::text, 'true');
update public.judging_sessions set started_at = now() - interval '1 minute', ended_at = null where attendee_id = :aU;
select pg_temp.expect('a running timer is now', split_part(pg_temp.seen(:aU), '/', 2), '0');
select pg_temp.expect('nowhere before they start', pg_temp.seen(:aE), '-/-');
rollback to savepoint seen;
select pg_temp.expect('recent scores, newest first',
  (select count(*)::text || '/' || bool_and(s ? 'received_at' and s ? 'total')::text from console, jsonb_array_elements(c -> 'recent_scores') s), '4/true');
select pg_temp.expect('settings and runs come along',
  (select (c -> 'settings' ->> 'timer_seconds') || '/' || jsonb_array_length(c -> 'runs') || '/' || (c ? 'now')::text from console), '240/0/true');
select pg_temp.expect('runs on the import event, with status and report',
  (select string_agg(r ->> 'status', ',' order by r ->> 'status') || '/' || bool_and(r -> 'report' ? 'tracks')::text
     from (select pg_temp.j(pg_temp.org(format('select public.judging_console(%L)::text', :'ev2'))) c2) x, jsonb_array_elements(c2 -> 'runs') r),
  'discarded,discarded,draft,draft,published,published,published,published,published/true');
select pg_temp.expect('drafts carry their proposal, the rest don''t',
  (select string_agg(r ->> 'status', ',' order by r ->> 'status')
     from (select pg_temp.j(pg_temp.org(format('select public.judging_console(%L)::text', :'ev2'))) c2) x, jsonb_array_elements(c2 -> 'runs') r
    where r ? 'proposal'), 'draft,draft');


-- 14. Results ----------------------------------------------------------------------------------
insert into public.judging_scores (event_id, attendee_id, project_id, track, scores, total) values
  (:'ev2', :k2, pg_temp.pid('alpha'), 'social_good', '{}', 15),
  (:'ev2', :k3, pg_temp.pid('alpha'), 'social_good', '{}', 14),
  (:'ev2', :k3, pg_temp.pid('beta'), 'social_good', '{}', 9);
create temp table results as select pg_temp.j(pg_temp.org(format('select public.judging_results(%L)::text', :'ev2'))) as r;
select pg_temp.expect('a project''s raw mean, n, min and max',
  (select (p ->> 'n') || '/' || (p ->> 'mean_total') || '/' || (p ->> 'min_total') || '/' || (p ->> 'max_total') || '/' || (p ? 'summary')::text
     from results, jsonb_array_elements(r -> 'projects') p where p ->> 'id' = pg_temp.pid('alpha')::text), '3/13.67/12/15/true');
select pg_temp.expect('an unscored project has n 0', (select p ->> 'n' from results, jsonb_array_elements(r -> 'projects') p where p ->> 'title' = 'Zeta'), '0');
select pg_temp.expect('a judge''s raw mean',
  (select string_agg((j ->> 'name') || ':' || (j ->> 'n') || ':' || (j ->> 'mean_total'), ',' order by j ->> 'name') from results, jsonb_array_elements(r -> 'judges') j),
  'Kai One:1:12.00,Kim Two:1:15.00,Kit Three:2:11.50');


-- 15. One-line summaries --------------------------------------------------------------------------
create function pg_temp.needing(p_event text) returns jsonb language sql as $$
  select pg_temp.j(pg_temp.org(format('select public.judging_projects_needing_summary(%L)::text', p_event))) $$;
select pg_temp.expect('every active project without a summary needs one',
  (select jsonb_array_length(pg_temp.needing(:'ev2')) || '/' || (pg_temp.needing(:'ev2') -> 0 ?& array['id', 'title', 'track', 'description'])::text), '12/true');
select pg_temp.expect('set_summaries trims, caps at 120, skips blanks and other events',
  pg_temp.org(format('select public.judging_set_summaries(%L, %L)::text', :'ev2', jsonb_build_array(
    jsonb_build_object('id', pg_temp.pid('alpha'), 'summary', '  ' || repeat('x', 150) || '  '),
    jsonb_build_object('id', :P1, 'summary', 'From the wrong event'),
    jsonb_build_object('id', pg_temp.pid('beta'), 'summary', '   '),
    jsonb_build_object('id', pg_temp.pid('gamma'), 'summary', null),
    jsonb_build_object('id', 'not-an-id', 'summary', 'x')))), '{"updated": 1}');
select pg_temp.expect('the summary is capped', (select char_length(summary) || '/' || left(summary, 1) from public.judging_projects where id = pg_temp.pid('alpha')), '120/x');
select pg_temp.expect('the other event''s project is untouched', (select coalesce(summary, 'none') from public.judging_projects where id = :P1), 'none');
select pg_temp.expect('one fewer needs a summary', jsonb_array_length(pg_temp.needing(:'ev2'))::text, '11');
select pg_temp.expect('an organizer of the event sets one',
  pg_temp.org(format('select public.judging_set_summaries(%L, %L)::text', :'ev',
    jsonb_build_array(jsonb_build_object('id', :P1, 'summary', E'Shares rooftop\nsolar between neighbors.')))), '{"updated": 1}');
select pg_temp.expect('a judge sees it, on one line',
  pg_temp.me(:uU) -> 'assignments' -> 0 -> 'project' ->> 'summary', 'Shares rooftop solar between neighbors.');
select pg_temp.expect('rows must be a list', pg_temp.org(format($q$ select public.judging_set_summaries(%L, '{}')::text $q$, :'ev')), 'P0001: %');


-- 16. Each event's own tracks --------------------------------------------------------------------
-- ev3 starts with no settings (the DH27 five) and gains tracks by importing;
-- ev4 is set to [] (no tracks) and gets only its file's tracks.
\set ev3 '00000000-0000-0000-0000-00000000e003'
\set ev4 '00000000-0000-0000-0000-00000000e004'
\set uK '''11111111-0000-0000-0000-00000000000a'''
\set m1 '''dddddddd-0000-0000-0000-000000000001'''
\set m2 '''dddddddd-0000-0000-0000-000000000002'''
\set m3 '''dddddddd-0000-0000-0000-000000000003'''
insert into public.events (id, name, code, applications_open) values
  (:'ev3', 'Tracks Test', 'JDG3', true), (:'ev4', 'Empty Tracks Test', 'JDG4', true);
insert into auth.users (id, email, email_confirmed_at) values (:uK, 'ai-judge@example.com', now());
insert into public.profiles (id, email) values (:uK, 'ai-judge@example.com');
insert into public.event_roles (event_id, user_id, role) values (:'ev3', :org, 'organizer'), (:'ev4', :org, 'organizer');
insert into public.attendees (id, event_id, application_id, user_id, code, name, email, roles, checked_in_at) values
  -- will judge the new ai_ml track (an override); signs in as uK
  (:m1, :'ev3', null, :uK, 'JDG3-J1', 'Ada Judge', 'ai-judge@example.com', '{judge}', now()),
  (:m2, :'ev3', pg_temp.judge_app(:'ev3', 'ent@example.com', 'entertainment'), null, 'JDG3-J2', 'Eli Judge', 'ent@example.com', '{judge}', now()),
  (:m3, :'ev4', pg_temp.judge_app(:'ev4', 'fin@example.com', 'finance'), null, 'JDG4-J1', 'Fay Judge', 'fin@example.com', '{judge}', now());
update public.attendees set waiver_signed_at = now() where event_id in (:'ev3', :'ev4');

create function pg_temp.import_to(p_event text, p_rows jsonb) returns text language sql as $$
  select pg_temp.org(format('select public.judging_import_projects(%L, %L)::text', p_event, p_rows)) $$;
create function pg_temp.console_of(p_event text) returns jsonb language sql as $$
  select pg_temp.j(pg_temp.org(format('select public.judging_console(%L)::text', p_event))) $$;
-- The console's tracks as key=name,...
create function pg_temp.track_list(p_event text) returns text language sql as $$
  select coalesce(string_agg((t ->> 'key') || '=' || (t ->> 'name'), ',' order by o), 'none')
    from jsonb_array_elements(pg_temp.console_of(p_event) -> 'tracks') with ordinality as x(t, o) $$;
create function pg_temp.stored_tracks(p_event text) returns text language sql as $$
  select coalesce((select coalesce(s.tracks::text, 'null') from public.judging_settings s where s.event_id = p_event::uuid), 'no row') $$;
create function pg_temp.override_at(p_event text, p_attendee uuid, p_track text) returns text language sql as $$
  select pg_temp.org(format('select public.judging_set_judge_override(%L, %L, %L, null)::text', p_event, p_attendee, p_track)) $$;
create function pg_temp.project_at(p_event text, p_slug text) returns uuid language sql as $$
  select id from public.judging_projects where event_id = p_event::uuid and devpost_url = 'https://devpost.example.com/software/' || p_slug $$;

select pg_temp.expect('the fixed-list helpers are gone; the event-aware ones are stable, not immutable',
  coalesce(to_regprocedure('public.judging_track_keys()')::text, 'gone') || '/' || coalesce(to_regprocedure('public.judging_track_name(text)')::text, 'gone')
  || '/' || coalesce(to_regprocedure('public.judging_tracks()')::text, 'gone') || '/'
  || (select string_agg(p.provolatile::text, '') from pg_proc p
       where p.oid in (to_regprocedure('public.judging_track_keys(uuid)'), to_regprocedure('public.judging_track_name(uuid, text)'),
                       to_regprocedure('public.judging_tracks(uuid)'))),
  'gone/gone/gone/sss');
select pg_temp.expect('no list set: the DH27 events'' settings still store no tracks after their imports and saves',
  pg_temp.stored_tracks(:'ev') || '/' || pg_temp.stored_tracks(:'ev2'), 'null/null');
select pg_temp.expect('an event without settings has the five DH27 tracks',
  pg_temp.track_list(:'ev3'),
  'social_good=Social Good,biotech_life_sciences=Biotech & Life Sciences,defense_cybersecurity=Defense & Cybersecurity,finance=Finance,entertainment=Entertainment');
select pg_temp.expect('the roster takes an application track that''s on the event''s list',
  (select (j ->> 'track') || ':' || (j ->> 'track_source') from jsonb_array_elements(pg_temp.console_of(:'ev3') -> 'judges') j where j ->> 'name' = 'Eli Judge'),
  'entertainment:application');

-- Importing on the DH27 tracks only stores nothing new.
insert into imported select 31, pg_temp.import_to(:'ev3', jsonb_build_array(
  pg_temp.row('t3-ent', 'Ent One', 'entertainment'), pg_temp.row('t3-sg', 'Good One', 'social_good', '{"track_name": "Not Used"}')));
select pg_temp.expect('an import on the DH27 tracks writes no settings',
  pg_temp.placed((select result from imported where n = 31)) || '/' || pg_temp.stored_tracks(:'ev3'), 'Good One:1,Ent One:2/no row');

select pg_temp.expect('a track key that isn''t a-z, 0-9 and _ stops the whole import, saying it needs a track',
  pg_temp.import_to(:'ev3', jsonb_build_array(pg_temp.row('t3-ok', 'Ok', 'ai_ml'), pg_temp.row('t3-bad', 'Bad', 'AI-ML'))),
  'P0001: Row 2 (Bad) needs a Devpost URL, a title and a track%');
select pg_temp.expect('so does a key over 60 characters',
  pg_temp.import_to(:'ev3', jsonb_build_array(pg_temp.row('t3-long', 'Long', repeat('a', 61)))), 'P0001: Row 1%');
select pg_temp.expect('so does a track that isn''t text',
  pg_temp.import_to(:'ev3', jsonb_build_array(pg_temp.row('t3-num', 'Num', 'x') || '{"track": 5}')), 'P0001: Row 1%');
select pg_temp.expect('a bad row in an import with a new track key stops it',
  pg_temp.import_to(:'ev3', jsonb_build_array(pg_temp.row('t3-new', 'New', 'ai_ml'), pg_temp.row('t3-untitled', ' ', 'ai_ml'))), 'P0001: Row 2%');
select pg_temp.expect('the refused imports added no track and no project',
  pg_temp.stored_tracks(:'ev3') || '/' || (select count(*) from public.judging_projects where event_id = :'ev3'), 'no row/2');

-- A new track key.
insert into imported select 32, pg_temp.import_to(:'ev3', jsonb_build_array(
  pg_temp.row('t3-ml-b', 'Model B', 'ai_ml'),
  pg_temp.row('t3-fin', 'Fin One', 'finance'),
  pg_temp.row('t3-ml-a', 'Model A', 'ai_ml', '{"track_name": "  AI/ML  "}'),
  pg_temp.row('t3-ml-c', 'Model C', 'ai_ml', '{"track_name": "Machine Learning"}'),
  pg_temp.row('t3-ent', 'Ent One', 'entertainment')));
select pg_temp.expect('a new track''s projects are numbered after the DH27 zones',
  pg_temp.placed((select result from imported where n = 32)), 'Fin One:3,Model A:4,Model B:5,Model C:6');
select pg_temp.expect('the new track goes after the DH27 five, named by the first track_name given (trimmed)',
  pg_temp.track_list(:'ev3'),
  'social_good=Social Good,biotech_life_sciences=Biotech & Life Sciences,defense_cybersecurity=Defense & Cybersecurity,finance=Finance,entertainment=Entertainment,ai_ml=AI/ML');
select pg_temp.expect('the import made the settings row, stored the list and says who',
  (select jsonb_array_length(tracks) || '/' || (updated_by = :org)::text || '/' || timer_seconds from public.judging_settings where event_id = :'ev3'), '6/true/300');
select pg_temp.expect('the new track gets the generic rubric; the DH27 tracks get none',
  (select string_agg((c ->> 'key') || ':' || (c ->> 'name') || ':' || (c ->> 'max'), ',' order by o)
     from public.judging_settings s, jsonb_array_elements(s.rubrics -> 'ai_ml' -> 'criteria') with ordinality as x(c, o) where s.event_id = :'ev3')
  || '/' || (select string_agg(k, ',') from public.judging_settings s, jsonb_object_keys(s.rubrics) k where s.event_id = :'ev3'),
  'impact:Problem & impact:10,use_of_data:Use of data:10,technical_execution:Technical execution:10,creativity:Creativity & originality:10,presentation:Presentation & clarity:10/ai_ml');

select pg_temp.expect('a rubric for a track the event doesn''t have is refused',
  pg_temp.settings(:'ev3', '{"rubrics": {"robotics": {"criteria": [{"key": "a", "name": "A", "max": 10}]}}}'), 'P0001: Unknown track in the rubrics: robotics');
select pg_temp.expect('a rubric for the new track saves',
  pg_temp.j(pg_temp.settings(:'ev3', '{"rubrics": {"ai_ml": {"criteria": [{"key": "model", "name": "Model quality", "max": 10}, {"key": "data", "name": "Data", "max": 5}]}}}'))
    -> 'rubrics' -> 'ai_ml' -> 'criteria' -> 0 ->> 'name', 'Model quality');
select pg_temp.expect('settings ignore a track list',
  pg_temp.j(pg_temp.settings(:'ev3', '{"tracks": [], "timer_seconds": 200}')) ->> 'timer_seconds', '200');
select pg_temp.expect('so the list is as it was', (select jsonb_array_length(tracks)::text from public.judging_settings where event_id = :'ev3'), '6');

insert into imported select 33, pg_temp.import_to(:'ev3', jsonb_build_array(
  pg_temp.row('t3-cl', 'Cool Planet', 'climate'),
  pg_temp.row('t3-ml-d', 'Model D', 'ai_ml', '{"track_name": "Artificial Intelligence"}')));
select pg_temp.expect('the next new track goes after the last; a known track keeps its name; without a track_name the key is the name',
  pg_temp.track_list(:'ev3'), '%,entertainment=Entertainment,ai_ml=AI/ML,climate=climate');
select pg_temp.expect('its projects come after the last track''s',
  pg_temp.placed((select result from imported where n = 33)), 'Model D:7,Cool Planet:8');
select pg_temp.expect('the organizer''s ai_ml rubric is kept; the next new track gets the generic one',
  (select (rubrics -> 'ai_ml' -> 'criteria' -> 0 ->> 'key') || '/' || jsonb_array_length(rubrics -> 'climate' -> 'criteria')
     from public.judging_settings where event_id = :'ev3'), 'model/5');
select pg_temp.expect('an event has at most 50 tracks',
  pg_temp.import_to(:'ev3', (select jsonb_agg(pg_temp.row('cap-' || i, 'Cap ' || i, 'cap_' || i)) from generate_series(1, 44) i)),
  'P0001: %at most 50 tracks%');

select pg_temp.expect('an override to the new track',
  pg_temp.j(pg_temp.override_at(:'ev3', :m1, 'ai_ml')) ->> 'track', 'ai_ml');
select pg_temp.expect('an override to a track the event doesn''t have is refused',
  pg_temp.override_at(:'ev3', :m1, 'robotics'), 'P0001: Unknown track: robotics');
select pg_temp.expect('another event''s new track is refused at a DH27 event', pg_temp.override(:aO, 'ai_ml', null), 'P0001: Unknown track: ai_ml');

insert into public.judging_assignments (event_id, attendee_id, project_id, is_anchor, position)
values (:'ev3', :m1, pg_temp.project_at(:'ev3', 't3-ml-a'), false, 1);
create function pg_temp.me_at(p_event text, p_sub uuid) returns jsonb language sql as $$
  select pg_temp.j(pg_temp.val_as(p_sub, 'authenticated', format('select public.judging_me(%L)::text', p_event))) $$;
select pg_temp.expect('judging_me for a judge on the new track: its name and its rubric, for them and their project',
  (select (m -> 'judge' ->> 'track') || '/' || (m -> 'judge' ->> 'track_name') || '/' || (m -> 'rubric' -> 'criteria' -> 0 ->> 'name')
          || '/' || (m -> 'assignments' -> 0 -> 'project' ->> 'track') || '/' || (m -> 'assignments' -> 0 -> 'project' ->> 'track_name')
          || '/' || (m -> 'assignments' -> 0 -> 'rubric' -> 'criteria' -> 1 ->> 'key')
     from pg_temp.me_at(:'ev3', :uK) m), 'ai_ml/AI/ML/Model quality/ai_ml/AI/ML/data');
select pg_temp.expect('and scores a project on it',
  pg_temp.j(pg_temp.val_as(:uK, 'authenticated', format($q$ select public.judging_submit_score(%L, %L, '{"model": 9, "data": 4}', null, null)::text $q$,
    :'ev3', pg_temp.project_at(:'ev3', 't3-ml-a')))) ->> 'total', '13');
select pg_temp.expect('the score row has the new track', (select track from public.judging_scores where attendee_id = :m1), 'ai_ml');
select pg_temp.expect('the console tally follows the event''s list, new tracks last',
  (select string_agg((t ->> 'track') || ':' || (t ->> 'projects') || ':' || (t ->> 'judges'), ',' order by o)
     from jsonb_array_elements(pg_temp.console_of(:'ev3') -> 'tally') with ordinality as x(t, o)),
  'social_good:1:0,biotech_life_sciences:0:0,defense_cybersecurity:0:0,finance:1:0,entertainment:1:1,ai_ml:4:1,climate:1:0');
-- The climate project outscores the ai_ml one, but climate comes later on the list.
insert into public.judging_scores (event_id, attendee_id, project_id, track, scores, total)
values (:'ev3', :m2, pg_temp.project_at(:'ev3', 't3-cl'), 'climate', '{}', 20);
select pg_temp.expect('results go track by track in the event''s order, new tracks in theirs',
  (select string_agg(p ->> 'title', ',' order by o)
     from jsonb_array_elements(pg_temp.j(pg_temp.org(format('select public.judging_results(%L)::text', :'ev3'))) -> 'projects') with ordinality as x(p, o)),
  'Good One,Fin One,Ent One,Model A,Model B,Model C,Model D,Cool Planet');

select pg_temp.expect('the tables check a track key''s shape',
  pg_temp.val_as(null, 'service_role', format($q$ insert into public.judging_projects (event_id, devpost_url, slug, title, track)
    values (%L, 'https://devpost.example.com/software/shape', 'shape', 'Shape', 'AI ML') returning 'inserted' $q$, :'ev3')), '23514: %');
select pg_temp.expect('the stored list can''t repeat a key',
  pg_temp.val_as(null, 'service_role', format($q$ update public.judging_settings set tracks = '[{"key": "a", "name": "A"}, {"key": "a", "name": "B"}]'
    where event_id = %L returning 'updated' $q$, :'ev3')), '23514: %');
select pg_temp.expect('the stored list must be a list of {key, name}',
  pg_temp.val_as(null, 'service_role', format($q$ update public.judging_settings set tracks = '[{"key": "a"}]' where event_id = %L returning 'updated' $q$, :'ev3')), '23514: %');

-- [] is a real empty list, not the DH27 five.
select pg_temp.expect('an empty list can be stored directly (as the seed would, with service_role)',
  pg_temp.val_as(null, 'service_role', format($q$ insert into public.judging_settings (event_id, tracks) values (%L, '[]') returning 'inserted' $q$, :'ev4')),
  'inserted');
select pg_temp.expect('with [] the event has no tracks, an empty tally, and a finance application gives no track',
  (select jsonb_array_length(c -> 'tracks') || '/' || jsonb_array_length(c -> 'tally') || '/'
          || coalesce((select j ->> 'track' from jsonb_array_elements(c -> 'judges') j where j ->> 'name' = 'Fay Judge'), 'none')
     from pg_temp.console_of(:'ev4') c), '0/0/none');
select pg_temp.expect('with [] an override to a DH27 track is refused', pg_temp.override_at(:'ev4', :m3, 'finance'), 'P0001: Unknown track: finance');
insert into imported select 41, pg_temp.import_to(:'ev4', jsonb_build_array(
  pg_temp.row('t4-r1', 'Robot One', 'robotics', '{"track_name": "Robotics"}'),
  pg_temp.row('t4-s1', 'Sea One', 'ocean_tech', '{"track_name": "Ocean Tech"}'),
  pg_temp.row('t4-r2', 'Arm Two', 'robotics')));
select pg_temp.expect('importing into [] adds only the file''s tracks, in the order the rows first use them',
  pg_temp.track_list(:'ev4') || '/' || pg_temp.placed((select result from imported where n = 41)),
  'robotics=Robotics,ocean_tech=Ocean Tech/Arm Two:1,Robot One:2,Sea One:3');
select pg_temp.expect('each gets the generic rubric',
  (select string_agg(k, ',' order by k) from public.judging_settings s, jsonb_object_keys(s.rubrics) k where s.event_id = :'ev4'), 'ocean_tech,robotics');
select pg_temp.expect('a key that isn''t on the list is its own name; no key, no name',
  public.judging_track_name(:'ev4', 'finance') || '/' || public.judging_track_name(:'ev4', 'robotics') || '/'
  || coalesce(public.judging_track_name(:'ev4', null), 'null'), 'finance/Robotics/null');
-- A rubric written for a key before it was a track (directly, as the seed can) wins over the generic one.
update public.judging_settings set rubrics = rubrics || '{"space": {"criteria": [{"key": "orbit", "name": "Orbit", "max": 7}]}}' where event_id = :'ev4';
select pg_temp.expect('an import adding a track that already has a rubric',
  pg_temp.placed(pg_temp.import_to(:'ev4', jsonb_build_array(pg_temp.row('t4-sp', 'Star One', 'space', '{"track_name": "Space"}')))), 'Star One:4');
select pg_temp.expect('keeps that rubric',
  (select (rubrics -> 'space' -> 'criteria' -> 0 ->> 'key') || '/' || (tracks -> 2 ->> 'name') from public.judging_settings where event_id = :'ev4'), 'orbit/Space');


-- 20. Seating --------------------------------------------------------------------------------
select pg_temp.expect('the hardware answer comes in with the import',
  pg_temp.placed(pg_temp.import_to(:'ev4', jsonb_build_array(
    pg_temp.row('t4-hw', 'Hand Bot', 'robotics', '{"hardware": true, "team_size": 4}'),
    pg_temp.row('t4-nh', 'Net Map', 'robotics', '{"hardware": false}')))), 'Hand Bot:5,Net Map:6');
select pg_temp.expect('the console has each team''s size and hardware answer',
  (select string_agg((p ->> 'title') || ':' || coalesce(p ->> 'hardware', 'null') || ':' || coalesce(p ->> 'team_size', 'null'), ',' order by p ->> 'title')
     from pg_temp.console_of(:'ev4') c, jsonb_array_elements(c -> 'projects') p),
  'Arm Two:null:2,Hand Bot:true:4,Net Map:false:2,Robot One:null:2,Sea One:null:2,Star One:null:2');

create function pg_temp.set_tables(p_event text, p_plan jsonb) returns text language sql as $$
  select pg_temp.org(format('select public.judging_set_tables(%L, %L)::text', p_event, p_plan)) $$;
create function pg_temp.spot(p_event text, p_slug text, p_table text) returns jsonb language sql as $$
  select jsonb_build_object('project_id', pg_temp.project_at(p_event, p_slug), 'table_number', p_table) $$;
create temp table seat_plan as select jsonb_build_array(
  pg_temp.spot(:'ev4', 't4-r1', '10A'), pg_temp.spot(:'ev4', 't4-s1', '2B'), pg_temp.spot(:'ev4', 't4-r2', '1A'),
  pg_temp.spot(:'ev4', 't4-sp', '3A'), pg_temp.spot(:'ev4', 't4-hw', '2A'), pg_temp.spot(:'ev4', 't4-nh', '10B')) as plan;
grant select on seat_plan to public;

select pg_temp.expect('a plan must cover every active project',
  pg_temp.set_tables(:'ev4', jsonb_build_array(pg_temp.spot(:'ev4', 't4-r1', '1A'))), 'P0001: The plan leaves out: %');
select pg_temp.expect('two teams can''t have one spot',
  pg_temp.set_tables(:'ev4', (select jsonb_set(plan, '{1,table_number}', '"10A"') from seat_plan)),
  'P0001: The seating plan has problems: two teams have spot 10A');
select pg_temp.expect('a project can''t be in the plan twice',
  pg_temp.set_tables(:'ev4', (select plan || jsonb_build_array(jsonb_set(plan -> 0, '{table_number}', '"11A"')) from seat_plan)),
  'P0001: The seating plan has problems: a project is in the plan twice');
select pg_temp.expect('another event''s project is refused',
  pg_temp.set_tables(:'ev4', (select plan || jsonb_build_array(jsonb_build_object('project_id', p.id, 'table_number', '12A'))
                                from seat_plan, public.judging_projects p where p.event_id = :'ev3' limit 1)),
  'P0001: Not active projects of this event: %');
select pg_temp.expect('a spot can''t be blank', pg_temp.set_tables(:'ev4', (select jsonb_set(plan, '{0,table_number}', '" "') from seat_plan)),
  'P0001: The seating plan has problems: not a { project_id, table_number }');
select pg_temp.expect('the plan must be a list', pg_temp.set_tables(:'ev4', '{}'), 'P0001: The plan must be %');
select pg_temp.expect('the refused plans changed nothing',
  (select string_agg(table_number, ',' order by table_number) from public.judging_projects where event_id = :'ev4'), '1,2,3,4,5,6');
select pg_temp.expect('a bad room is refused',
  pg_temp.org(format('select public.judging_set_tables(%L, %L, %L)::text', :'ev4', (select plan from seat_plan), '{"rows": 0, "per_half_row": 4}')),
  'P0001: The room must be %');
select pg_temp.expect('a full plan is written', pg_temp.j(pg_temp.set_tables(:'ev4', (select plan from seat_plan))) ->> 'updated', '6');
select pg_temp.expect('a plan can name its room',
  pg_temp.org(format('select public.judging_set_tables(%L, %L, %L)::text', :'ev4', (select plan from seat_plan), '{"rows": 10, "per_half_row": 4}')),
  '{"status": "ok", "updated": 6}');
select pg_temp.expect('the room is kept for the judges'' floor map',
  (select room::text from public.judging_settings where event_id = :'ev4'), '{"rows": 10, "seats": 6, "per_half_row": 4}');
select pg_temp.expect('spots sort by table number, then letter',
  (select string_agg(p ->> 'table_number', ',') from pg_temp.console_of(:'ev4') c, jsonb_array_elements(c -> 'projects') p),
  '1A,2A,2B,3A,10A,10B');
select pg_temp.expect('a project imported after seating gets no table, not a number that reads as a seated table',
  (select (x.v ->> 'title') || ':' || coalesce(x.v ->> 'table_number', 'none')
     from jsonb_array_elements(pg_temp.j(pg_temp.import_to(:'ev4', jsonb_build_array(pg_temp.row('t4-late', 'Late One', 'robotics')))) -> 'inserted') x(v)),
  'Late One:none');

-- Seating new teams (judging-seat mode "new") writes the whole plan with no room:
-- the late project gets a free spot, everyone else keeps theirs, the room stays.
select pg_temp.expect('a late project is seated with the others'' spots as they were, and no room',
  pg_temp.set_tables(:'ev4', (select plan || jsonb_build_array(pg_temp.spot(:'ev4', 't4-late', '3B')) from seat_plan)),
  '{"status": "ok", "updated": 7}');
select pg_temp.expect('nobody else moved, and the saved room is kept',
  (select string_agg(p ->> 'title' || '=' || (p ->> 'table_number'), ',' order by p ->> 'title') from pg_temp.console_of(:'ev4') c, jsonb_array_elements(c -> 'projects') p)
  || '/' || (select room::text from public.judging_settings where event_id = :'ev4'),
  'Arm Two=1A,Hand Bot=2A,Late One=3B,Net Map=10B,Robot One=10A,Sea One=2B,Star One=3A/{"rows": 10, "seats": 6, "per_half_row": 4}');
