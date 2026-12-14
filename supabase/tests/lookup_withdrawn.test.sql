-- lookup_not_on_roster names a withdrawn application as withdrawn, not as a
-- draft (migration *_lookup_withdrawn.sql). Run with supabase/tests/run.sh.
\set ON_ERROR_STOP on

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

\set ev '00000000-0000-0000-0000-00000000f001'
\set org '''66666666-0000-0000-0000-000000000001'''

insert into public.events (id, name, code, starts_at) values (:'ev', 'Lookup Test', 'LKP', now() + interval '30 days');
insert into auth.users (id, email, email_confirmed_at) values (:org, 'org@example.com', now());
insert into auth.users (id, email, email_confirmed_at)
select ('77777777-0000-0000-0000-00000000000' || n)::uuid, 'w' || n || '@example.com', now() from generate_series(1, 4) n;
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.event_roles (event_id, user_id, role) values (:'ev', :org, 'organizer');

-- w1 accepted, w2 accepted and checked in, w3 waitlisted, w4 a draft.
insert into public.applications (user_id, event_id, applicant_type, status, decision, first_name, last_name, school, submitted_at)
select ('77777777-0000-0000-0000-00000000000' || n)::uuid, :'ev', 'hacker',
       case when n <= 2 then 'accepted' when n = 3 then 'waitlisted' else 'draft' end,
       case when n <= 2 then 'accepted' when n = 3 then 'waitlisted' end,
       'W' || n, 'Test', 'Somewhere State', case when n <= 3 then now() - interval '5 days' end
  from generate_series(1, 4) n;
create function pg_temp.app(n int) returns uuid language sql as $$
  select id from public.applications where user_id = ('77777777-0000-0000-0000-00000000000' || n)::uuid $$;
create function pg_temp.reason(p_q text) returns text language sql as $$
  select pg_temp.val_as('66666666-0000-0000-0000-000000000001', 'authenticated',
    format($q$select concat_ws(':', r->>'reason', r->>'status') from lookup_not_on_roster('00000000-0000-0000-0000-00000000f001', %L) r$q$, p_q)) $$;

select pg_temp.expect('w2 checks in',
  pg_temp.val_as(:org, 'authenticated', format($q$select check_in_by_code(%L, (select code from attendees where application_id = %L)) ->> 'status'$q$, :'ev', pg_temp.app(2))), 'ok');
select pg_temp.expect('before: accepted is on the roster', pg_temp.reason('w1@example.com'), 'on_roster:accepted');

select pg_temp.expect('withdraw the accepted, the checked-in and the waitlisted one',
  pg_temp.val_as(:org, 'authenticated', format($q$select string_agg(withdraw_application(%L, id) ->> 'status', ',') from applications where id in (%L, %L, %L)$q$,
    :'ev', pg_temp.app(1), pg_temp.app(2), pg_temp.app(3))), 'withdrawn,withdrawn,withdrawn');

select pg_temp.expect('withdrawn (was accepted) reads withdrawn, not a draft', pg_temp.reason('w1@example.com'), 'withdrawn:withdrawn');
select pg_temp.expect('withdrawn (was waitlisted) reads withdrawn', pg_temp.reason('w3@example.com'), 'withdrawn:withdrawn');
select pg_temp.expect('withdrawn after checking in still reads already checked in', pg_temp.reason('w2@example.com'), 'already_checked_in:withdrawn');
select pg_temp.expect('a real draft still reads not submitted', pg_temp.reason('w4@example.com'), 'not_submitted:draft');
select pg_temp.expect('a withdrawn application can''t be let in at the door',
  pg_temp.val_as(:org, 'authenticated', format($q$insert into event_day_settings (event_id, hacker_capacity) values (%L, 10) returning 'ok'$q$, :'ev')), 'ok');
select pg_temp.expect('accept_walk_in refuses it',
  pg_temp.val_as(:org, 'authenticated', format($q$select concat_ws(':', r->>'status', r->>'application_status') from accept_walk_in(%L, %L) r$q$, :'ev', pg_temp.app(1))), 'not_eligible:withdrawn');

select pg_temp.expect('restored: back on the roster',
  pg_temp.val_as(:org, 'authenticated', format($q$select restore_application(%L, %L) ->> 'status'$q$, :'ev', pg_temp.app(1))), 'accepted');
select pg_temp.expect('and the lookup says so', pg_temp.reason('w1@example.com'), 'on_roster:accepted');
select pg_temp.expect('still security definer with a fixed search_path',
  (select prosecdef::text || ':' || array_to_string(proconfig, ',') from pg_proc where pronamespace = 'public'::regnamespace and proname = 'lookup_not_on_roster'),
  'true:search_path=public');
select pg_temp.expect('anon can''t call it',
  (select has_function_privilege('anon', 'public.lookup_not_on_roster(uuid, text)', 'execute')::text), 'false');
