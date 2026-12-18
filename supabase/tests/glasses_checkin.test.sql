-- Check-in with smart glasses (migration *_glasses_checkin.sql). Run with
-- supabase/tests/run.sh. Each check prints PASS or raises FAIL.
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

\set ev '00000000-0000-0000-0000-00000000d001'
\set other '00000000-0000-0000-0000-00000000d002'
\set org '''66666666-0000-0000-0000-000000000001'''
\set org2 '''66666666-0000-0000-0000-000000000002'''
\set outsider '''66666666-0000-0000-0000-000000000003'''

insert into public.events (id, name, code, starts_at, ends_at) values
  (:'ev', 'Glasses Test', 'GLS', now() - interval '2 hours', now() + interval '1 day'),
  (:'other', 'Other Event', 'OTH', now() - interval '2 hours', now() + interval '1 day');
insert into auth.users (id, email, email_confirmed_at) values
  (:org, 'evan@example.com', now()), (:org2, 'ana@example.com', now()), (:outsider, 'outsider@example.com', now()),
  ('77777777-0000-0000-0000-000000000001', 'h1@example.com', now()),
  ('77777777-0000-0000-0000-000000000002', 'h2@example.com', now()),
  ('77777777-0000-0000-0000-000000000003', 'h3@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users;
update public.profiles set first_name = 'Evan' where id = :org;
insert into public.event_roles (event_id, user_id, role) values
  (:'ev', :org, 'organizer'), (:'ev', :org2, 'organizer'), (:'other', :org2, 'organizer');

-- Accepted hackers: h1 and h2 at the event, h3 at the other event.
insert into public.applications (user_id, event_id, applicant_type, status, decision, first_name, last_name, school, birthdate)
select ('77777777-0000-0000-0000-00000000000' || n)::uuid, case when n = 3 then :'other'::uuid else :'ev'::uuid end,
       'hacker', 'accepted', 'accepted', 'H' || n, 'Test', 'UC San Diego', (current_date - interval '20 years')::date
  from generate_series(1, 3) n;
create function pg_temp.code(n int) returns text language sql as $$
  select t.code from public.attendees t join public.applications a on a.id = t.application_id
   where a.user_id = ('77777777-0000-0000-0000-00000000000' || n)::uuid $$;
select pg_temp.expect('roster rows made', (select count(*)::text from public.attendees), '3');

-- 1. Adding glasses ------------------------------------------------------------
create temp table k (name text primary key, key text);
insert into k select 'desk', pg_temp.val_as(:org, 'authenticated', $q$ select public.add_glasses('00000000-0000-0000-0000-00000000d001', ' Desk 1 ') ->> 'key' $q$);
insert into k select 'auto', pg_temp.val_as(:org, 'authenticated', $q$ select public.add_glasses('00000000-0000-0000-0000-00000000d001') ->> 'label' $q$);
select pg_temp.expect('a key is dhg_ and 64 hex', (select key from k where name = 'desk') ~ '^dhg_[0-9a-f]{64}$' || '', 'true');
select pg_temp.expect('the name is trimmed', (select string_agg(label, ',' order by added_at) from public.glasses), 'Desk 1,Glasses 2');
select pg_temp.expect('only a hash of the key is kept',
  (select count(*)::text from public.glasses where key_sha256 = public.glasses_key_sha256((select key from k where name = 'desk'))), '1');
select pg_temp.expect('added by the organizer', (select added_by::text from public.glasses where label = 'Desk 1'), '66666666-0000-0000-0000-000000000001');
select pg_temp.expect('a long name is refused',
  pg_temp.val_as(:org, 'authenticated', $q$ select public.add_glasses('00000000-0000-0000-0000-00000000d001', repeat('x', 41)) ->> 'key' $q$),
  'P0001: Keep the name to 40 characters.');
select pg_temp.expect('someone who is not an organizer can''t add glasses',
  pg_temp.val_as(:outsider, 'authenticated', $q$ select public.add_glasses('00000000-0000-0000-0000-00000000d001') ->> 'key' $q$),
  'P0001: Not authorized');
select pg_temp.expect('each event has its own glasses',
  pg_temp.val_as(:org2, 'authenticated', $q$ select public.add_glasses('00000000-0000-0000-0000-00000000d002') ->> 'key' $q$) ~ '^dhg_' || '', 'true');
delete from public.glasses where event_id = :'other';
select pg_temp.expect('anon can''t add glasses',
  pg_temp.val_as(null, 'anon', $q$ select public.add_glasses('00000000-0000-0000-0000-00000000d001') ->> 'key' $q$), '42501: %');
select pg_temp.expect('nobody reads the table directly',
  pg_temp.val_as(:org, 'authenticated', $q$ select count(*)::text from public.glasses $q$), '42501: %');

-- 2. The list --------------------------------------------------------------------
update public.glasses set added_at = now() - interval '1 minute' where label = 'Desk 1';  -- one transaction: same now()
select pg_temp.expect('the list, newest first, with who added them',
  pg_temp.val_as(:org, 'authenticated', $q$ select string_agg((x ->> 'label') || '/' || (x ->> 'added_by_name') || '/' || (x ->> 'scans'), ',')
    from jsonb_array_elements(public.glasses_list('00000000-0000-0000-0000-00000000d001')) x $q$),
  'Glasses 2/Evan/0,Desk 1/Evan/0');
select pg_temp.expect('the list has no keys or hashes',
  pg_temp.val_as(:org, 'authenticated', $q$ select public.glasses_list('00000000-0000-0000-0000-00000000d001')::text ~ '(dhg_|key)' || '' $q$), 'false');
select pg_temp.expect('someone who is not an organizer can''t list them',
  pg_temp.val_as(:outsider, 'authenticated', $q$ select public.glasses_list('00000000-0000-0000-0000-00000000d001')::text $q$), 'P0001: Not authorized');

-- 3. Hello -----------------------------------------------------------------------
select pg_temp.expect('a live key says hello with its name and event',
  pg_temp.val_as(null, 'service_role', format($q$ select public.glasses_hello(%L)::text $q$, (select key from k where name = 'desk'))),
  '{"label": "Desk 1", "status": "ready", "event_name": "Glasses Test"}');
select pg_temp.expect('a wrong key is bad_key',
  pg_temp.val_as(null, 'service_role', $q$ select public.glasses_hello('dhg_' || repeat('0', 64)) ->> 'status' $q$), 'bad_key');
select pg_temp.expect('a malformed key is bad_key',
  pg_temp.val_as(null, 'service_role', $q$ select public.glasses_hello('hello') ->> 'status' $q$), 'bad_key');
select pg_temp.expect('a signed-in organizer can''t call hello',
  pg_temp.val_as(:org, 'authenticated', format($q$ select public.glasses_hello(%L)::text $q$, (select key from k where name = 'desk'))), '42501: %');

-- 4. Checking in -----------------------------------------------------------------
create function pg_temp.scan(p_key_name text, p_code text, p_scan_id text) returns text language sql as $$
  select pg_temp.val_as(null, 'service_role', format(
    $q$ select public.glasses_check_in(%L, %L, %L)::text $q$, (select key from k where name = p_key_name), p_code, p_scan_id)) $$;

select pg_temp.expect('a scan checks the person in',
  (pg_temp.scan('desk', lower(pg_temp.code(1)), 'scan-0001')::jsonb ->> 'status'), 'ok');
select pg_temp.expect('as the organizer who added the glasses',
  (select checked_in_by::text from public.attendees where code = pg_temp.code(1)), '66666666-0000-0000-0000-000000000001');
select pg_temp.expect('the check-in log has it, by the organizer, online',
  (select by_user::text || '/' || source || '/' || client_id from public.checkin_events where code = pg_temp.code(1) and kind = 'check_in'),
  '66666666-0000-0000-0000-000000000001/online/scan-0001');
select pg_temp.expect('the answer names the glasses and the person',
  (select (j ->> 'glasses') || '/' || (j ->> 'name') || '/' || (j ->> 'replay' is null)::text
     from (select pg_temp.scan('desk', pg_temp.code(1), 'scan-0001')::jsonb j) s), 'Desk 1/H1 Test/false');
select pg_temp.expect('the same photo again is a replay, not a second check-in',
  (select count(*)::text from public.checkin_events where code = pg_temp.code(1)), '1');
select pg_temp.expect('a new photo of the same code says already checked in, by whom',
  (select (j ->> 'status') || '/' || (j ->> 'checked_in_by_name') from (select pg_temp.scan('desk', pg_temp.code(1), 'scan-0002')::jsonb j) s),
  'dupe/Evan');
select pg_temp.expect('a code nobody has is unknown',
  (pg_temp.scan('desk', 'GLS-H999', 'scan-0003')::jsonb ->> 'status'), 'unknown');
select pg_temp.expect('a code from another event is unknown here',
  (pg_temp.scan('desk', pg_temp.code(3), 'scan-0004')::jsonb ->> 'status'), 'unknown');
select pg_temp.expect('the other event''s person is not checked in',
  (select coalesce(checked_in_at::text, 'no') from public.attendees where code = pg_temp.code(3)), 'no');
select pg_temp.expect('the glasses count their scans',
  (select scans::text || '/' || (last_used_at is not null)::text from public.glasses where label = 'Desk 1'), '5/true');
select pg_temp.expect('the request is the service role again afterwards',
  pg_temp.val_as(null, 'service_role', format(
    $q$ select (public.glasses_check_in(%L, 'GLS-H998', 'scan-0005') ->> 'status') || '/' || (current_setting('request.jwt.claims')::jsonb ->> 'role') $q$,
    (select key from k where name = 'desk'))),
  'unknown/service_role');
select pg_temp.expect('a signed-in organizer can''t call it directly',
  pg_temp.val_as(:org, 'authenticated', format($q$ select public.glasses_check_in(%L, %L, 'scan-0006')::text $q$,
    (select key from k where name = 'desk'), pg_temp.code(2))), '42501: %');
select pg_temp.expect('anon can''t call it',
  pg_temp.val_as(null, 'anon', format($q$ select public.glasses_check_in(%L, %L, 'scan-0007')::text $q$,
    (select key from k where name = 'desk'), pg_temp.code(2))), '42501: %');
select pg_temp.expect('a bad scan id is refused by the desk rules',
  (pg_temp.scan('desk', pg_temp.code(2), 'bad id!')), 'P0001: Bad client id.');

-- 5. When a key stops working -------------------------------------------------------
delete from public.event_roles where event_id = :'ev' and user_id = :org;
select pg_temp.expect('once the organizer who added them is gone, the glasses stop',
  (pg_temp.scan('desk', pg_temp.code(2), 'scan-0008')::jsonb ->> 'status'), 'not_organizer');
select pg_temp.expect('and hello says so',
  pg_temp.val_as(null, 'service_role', format($q$ select public.glasses_hello(%L) ->> 'status' $q$, (select key from k where name = 'desk'))),
  'not_organizer');
select pg_temp.expect('nobody was checked in', (select coalesce(checked_in_at::text, 'no') from public.attendees where code = pg_temp.code(2)), 'no');
insert into public.event_roles (event_id, user_id, role) values (:'ev', :org, 'organizer');

update public.events set ends_at = now() - interval '25 hours' where id = :'ev';
select pg_temp.expect('a day after the event ends, the key stops',
  (pg_temp.scan('desk', pg_temp.code(2), 'scan-0009')::jsonb ->> 'status'), 'bad_key');
update public.events set ends_at = now() - interval '23 hours' where id = :'ev';
select pg_temp.expect('within a day of the end it still works',
  (pg_temp.scan('desk', pg_temp.code(2), 'scan-0010')::jsonb ->> 'status'), 'ok');

select pg_temp.expect('someone who is not an organizer can''t remove glasses',
  pg_temp.val_as(:outsider, 'authenticated', format($q$ select public.remove_glasses('00000000-0000-0000-0000-00000000d001', %L)::text $q$,
    (select id from public.glasses where label = 'Desk 1'))), 'P0001: Not authorized');
select pg_temp.expect('an organizer removes them',
  pg_temp.val_as(:org2, 'authenticated', format($q$ select public.remove_glasses('00000000-0000-0000-0000-00000000d001', %L)::text $q$,
    (select id from public.glasses where label = 'Desk 1'))), 'true');
select pg_temp.expect('a removed pair''s key stops at once',
  (pg_temp.scan('desk', pg_temp.code(2), 'scan-0011')::jsonb ->> 'status'), 'bad_key');

-- 6. At most 20 pairs per event -------------------------------------------------------
select pg_temp.val_as(:org, 'authenticated', $q$ select count(public.add_glasses('00000000-0000-0000-0000-00000000d001'))::text from generate_series(1, 19) $q$);
select pg_temp.expect('20 pairs at most',
  pg_temp.val_as(:org, 'authenticated', $q$ select public.add_glasses('00000000-0000-0000-0000-00000000d001') ->> 'key' $q$),
  'P0001: An event can have 20 pairs of glasses at most. Remove one first.');
