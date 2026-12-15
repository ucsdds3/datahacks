-- The walk-in link (migration *_walk_in_link.sql). Run with supabase/tests/run.sh.
-- Each check prints PASS or raises FAIL. Every person here is made up.
\set ON_ERROR_STOP on

insert into public.events (id, name, code, applications_open, starts_at) values
  ('00000000-0000-0000-0000-0000000000d7', 'DataHacks 2027', 'DH27', true, '2027-01-16 09:00-08'),
  ('00000000-0000-0000-0000-0000000000b1', 'DataHacks 2027 Beta', 'DH27BETA', true, null);
insert into auth.users (id, email, email_confirmed_at) values
  ('55555555-0000-0000-0000-000000000001', 'org@example.com', now()),
  ('55555555-0000-0000-0000-000000000002', 'otherorg@example.com', now()),
  ('55555555-0000-0000-0000-000000000003', 'ada@example.com', now()),
  ('55555555-0000-0000-0000-000000000004', 'wes@example.com', now()),
  ('55555555-0000-0000-0000-000000000005', 'drew.login@example.com', now()),
  ('55555555-0000-0000-0000-000000000006', 'rae@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users where email like '%@example.com';
insert into public.event_roles (event_id, user_id, role) values
  ('00000000-0000-0000-0000-0000000000d7', '55555555-0000-0000-0000-000000000001', 'organizer'),
  ('00000000-0000-0000-0000-0000000000b1', '55555555-0000-0000-0000-000000000002', 'organizer');

-- Runs a query as a request and returns its single text result (or 'SQLSTATE: message').
create function pg_temp.q_as(p_sub uuid, p_role text, p_sql text) returns text language plpgsql as $$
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

\set org '''55555555-0000-0000-0000-000000000001'''
\set otherorg '''55555555-0000-0000-0000-000000000002'''
\set ada '''55555555-0000-0000-0000-000000000003'''
\set wes '''55555555-0000-0000-0000-000000000004'''
\set drew '''55555555-0000-0000-0000-000000000005'''
\set rae '''55555555-0000-0000-0000-000000000006'''
\set dh27 '00000000-0000-0000-0000-0000000000d7'
\set beta '00000000-0000-0000-0000-0000000000b1'
\set inbox 'test-token-0123456789abcdef0123456789abcdef'

insert into waiver_inbox_keys (token_sha256, label) values (encode(sha256(convert_to(:'inbox', 'UTF8')), 'hex'), 'test');

-- Ada is an accepted hacker. Wes is waitlisted. Drew has a draft under another address than his login.
-- Rae is an accepted mentor.
insert into applications (id, user_id, event_id, applicant_type, status, first_name, last_name, email, school) values
  ('aaaaaaaa-0000-0000-0000-000000000003', :ada, :'dh27', 'hacker', 'submitted', 'Ada', 'Accepted', 'Ada@Example.com', 'Example University'),
  ('aaaaaaaa-0000-0000-0000-000000000004', :wes, :'dh27', 'hacker', 'submitted', 'Wes', 'Waitlisted', 'wes@example.com', 'Example University'),
  ('aaaaaaaa-0000-0000-0000-000000000005', :drew, :'dh27', 'hacker', 'draft', 'Drew', 'Draft', null, null);
update applications set status = 'accepted' where id = 'aaaaaaaa-0000-0000-0000-000000000003';
update applications set status = 'waitlisted' where id = 'aaaaaaaa-0000-0000-0000-000000000004';
create temp table snapshot as select to_jsonb(a) as row from applications a;
select pg_temp.expect('setup: one roster row (Ada)', (select count(*)::text from attendees), '1');

-- submit_walk_in as the public page calls it (anon). Only the token and email vary.
create function pg_temp.submit(p_token text, p_email text, p_first text default 'Wren', p_adult text default 'true') returns text language sql as $f$
  select pg_temp.q_as(null, 'anon', format(
    $q$select submit_walk_in(%L, %L, 'Walker', %L, 'Example State University', %s)::text$q$,
    p_token, p_first, p_email, p_adult))
$f$;
create function pg_temp.set_link(p_sub uuid, p_event uuid, p_args text) returns jsonb language sql as $f$
  select pg_temp.q_as(p_sub, 'authenticated', format('select set_walk_in_link(%L, %s)::text', p_event, p_args))::jsonb
$f$;

\set guess 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

-- 1. Off by default; nothing works before an organizer switches it on.
select pg_temp.expect('overview before anything: off, no link, cap 50',
  pg_temp.q_as(:org, 'authenticated', format($q$select (walk_in_overview(%L) - 'walk_ins')::text$q$, :'dh27')),
  '{"enabled": false, "has_link": false, "rotated_at": null, "max_walk_ins": 50}');
select pg_temp.expect('no link yet: closed', pg_temp.submit(:'guess', 'wren@example.com'), '{"status": "closed"}');
select pg_temp.expect('no link yet: not open',
  pg_temp.q_as(null, 'anon', format('select walk_in_link_open(%L)::text', :'guess')), '{"open": false}');

-- 2. Only organizers of the event manage it.
select pg_temp.expect('a hacker cannot switch it on',
  pg_temp.q_as(:ada, 'authenticated', format('select set_walk_in_link(%L, true)::text', :'dh27')), '42501: Not authorized');
select pg_temp.expect('another event''s organizer cannot switch it on',
  pg_temp.q_as(:otherorg, 'authenticated', format('select set_walk_in_link(%L, true)::text', :'dh27')), '42501: Not authorized');
select pg_temp.expect('a hacker cannot make a new link',
  pg_temp.q_as(:ada, 'authenticated', format('select new_walk_in_link(%L)::text', :'dh27')), '42501: Not authorized');
select pg_temp.expect('a hacker cannot list walk-ins',
  pg_temp.q_as(:ada, 'authenticated', format('select walk_in_overview(%L)::text', :'dh27')), '42501: Not authorized');
select pg_temp.expect('a hacker cannot remove a walk-in',
  pg_temp.q_as(:ada, 'authenticated', format('select remove_walk_in(%L, gen_random_uuid())::text', :'dh27')), '42501: Not authorized');
select pg_temp.expect('anon cannot switch it on',
  pg_temp.q_as(null, 'anon', format('select set_walk_in_link(%L, true)::text', :'dh27')), '42501: permission denied%');
select pg_temp.expect('anon cannot make a new link',
  pg_temp.q_as(null, 'anon', format('select new_walk_in_link(%L)::text', :'dh27')), '42501: permission denied%');
select pg_temp.expect('anon cannot list walk-ins',
  pg_temp.q_as(null, 'anon', format('select walk_in_overview(%L)::text', :'dh27')), '42501: permission denied%');
select pg_temp.expect('still no link row', (select count(*)::text from walk_in_links), '0');

-- 3. Switching on makes a link and answers its secret once; only the hash is stored.
select pg_temp.set_link(:org, :'dh27', 'true') as made \gset
select (:'made'::jsonb ->> 'token') as tok \gset
select pg_temp.expect('switching on answers a 64-hex secret', :'tok', repeat('_', 64));
select pg_temp.expect('the secret is hex', (:'tok' ~ '^[0-9a-f]{64}$')::text, 'true');
select pg_temp.expect('only its hash is stored',
  (select (token_sha256 = encode(sha256(convert_to(:'tok', 'UTF8')), 'hex') and token_sha256 <> :'tok' and enabled)::text from walk_in_links where event_id = :'dh27'), 'true');
select pg_temp.expect('switching on again answers no secret',
  (pg_temp.set_link(:org, :'dh27', 'true') ? 'token')::text, 'false');
select pg_temp.expect('the link is open, with the event''s name',
  pg_temp.q_as(null, 'anon', format('select walk_in_link_open(%L)::text', :'tok')), '{"open": true, "event_name": "DataHacks 2027"}');
select pg_temp.expect('a wrong token is closed', pg_temp.submit(:'guess', 'wren@example.com'), '{"status": "closed"}');
select pg_temp.expect('a null token is closed',
  pg_temp.q_as(null, 'anon', $q$select submit_walk_in(null, 'A', 'B', 'a@example.com', 'S', true)::text$q$), '{"status": "closed"}');
select pg_temp.expect('the stored hash is not a token', pg_temp.submit((select token_sha256 from walk_in_links where event_id = :'dh27'), 'wren@example.com'), '{"status": "closed"}');

-- 4. Validation: the field at fault, and nothing saved.
select pg_temp.expect('not an email', pg_temp.submit(:'tok', 'wren'), '{"field": "email", "status": "invalid"}');
select pg_temp.expect('an email that could add a recipient', pg_temp.submit(:'tok', 'wren@example.com,x@example.com'), '{"field": "email", "status": "invalid"}');
select pg_temp.expect('no first name', pg_temp.submit(:'tok', 'wren@example.com', '  '), '{"field": "first_name", "status": "invalid"}');
select pg_temp.expect('a first name over 100 characters', pg_temp.submit(:'tok', 'wren@example.com', repeat('a', 101)), '{"field": "first_name", "status": "invalid"}');
select pg_temp.expect('18+ not ticked', pg_temp.submit(:'tok', 'wren@example.com', 'Wren', 'false'), '{"field": "is_18_plus", "status": "invalid"}');
select pg_temp.expect('18+ missing', pg_temp.submit(:'tok', 'wren@example.com', 'Wren', 'null'), '{"field": "is_18_plus", "status": "invalid"}');
select pg_temp.expect('no school',
  pg_temp.q_as(null, 'anon', format($q$select submit_walk_in(%L, 'Wren', 'Walker', 'wren@example.com', ' ', true)::text$q$, :'tok')),
  '{"field": "school", "status": "invalid"}');
select pg_temp.expect('the old nine-argument form is gone',
  pg_temp.q_as(null, 'anon', format($q$select submit_walk_in(%L, 'Wren', 'Walker', 'wren@example.com', 'S', true, 'Pat', '(858) 555-0142', 'none')::text$q$, :'tok')),
  '42883: %');
select pg_temp.expect('walk_ins holds only identifying columns',
  (select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = 'walk_ins'),
  'id,event_id,attendee_id,first_name,last_name,email,school,is_18_plus,waiver_signed_at,waiver_source,waiver_recorded_by,waiver_note,created_at');
select pg_temp.expect('nothing saved by refused submissions', (select count(*)::text from walk_ins), '0');

-- 5. A walk-in: on the roster as a hacker with a code, no application, no account.
select pg_temp.expect('a walk-in gets the next hacker code', pg_temp.submit(:'tok', '  Wren@Example.com '), '{"code": "DH27-H002", "status": "ok"}');
select pg_temp.expect('roster row: walk_in, hacker, no application or account, school, age unknown',
  (select source || ' ' || roles::text || ' ' || (application_id is null)::text || ' ' || (user_id is null)::text || ' ' || name || ' | ' || email || ' | ' || affiliation
          || ' ' || (is_18_plus_on_event_day is null)::text || ' ' || (checked_in_at is null)::text from attendees where code = 'DH27-H002'),
  'walk_in {hacker} true true Wren Walker | wren@example.com | Example State University true true');
select pg_temp.expect('walk-in row keeps the form',
  (select first_name || ' ' || last_name || ' ' || email || ' ' || school || ' ' || is_18_plus::text from walk_ins where email = 'wren@example.com'),
  'Wren Walker wren@example.com Example State University true');
select pg_temp.expect('no application was made', (select count(*)::text from applications), '3');
select pg_temp.expect('no account was made', (select count(*)::text from profiles), '6');

-- 6. The same email again: the same code, no second person, nothing overwritten.
select pg_temp.expect('again, different name and case: same code', pg_temp.submit(:'tok', 'WREN@example.com', 'Impostor'), '{"code": "DH27-H002", "status": "ok"}');
select pg_temp.expect('still one walk-in', (select count(*)::text from walk_ins), '1');
select pg_temp.expect('their name is unchanged', (select first_name from walk_ins where email = 'wren@example.com'), 'Wren');
select pg_temp.expect('roster name unchanged', (select name from attendees where code = 'DH27-H002'), 'Wren Walker');

-- 7. An email with an application: one answer, nobody created, the application untouched.
select pg_temp.expect('an accepted hacker''s email (any case)', pg_temp.submit(:'tok', 'ada@example.com', 'Impostor'), '{"status": "already_registered"}');
select pg_temp.expect('a waitlisted applicant''s email', pg_temp.submit(:'tok', 'wes@example.com'), '{"status": "already_registered"}');
select pg_temp.expect('no second person', (select count(*)::text from attendees), '2');
select pg_temp.expect('applications are exactly as they were',
  (select count(*)::text from applications a join snapshot s on s.row = to_jsonb(a)), '3');
select pg_temp.expect('Ada''s roster row is unchanged', (select name || ' ' || source from attendees where code = 'DH27-H001'), 'Ada Accepted application');
-- Someone who only started a draft never applied: they can walk in.
select pg_temp.expect('a draft''s login email can walk in', pg_temp.submit(:'tok', 'drew.login@example.com', 'Drew'), '{"code": "DH27-H003", "status": "ok"}');

-- 8. Nobody reads the tables through the API.
select pg_temp.expect('anon cannot read walk-ins',
  pg_temp.q_as(null, 'anon', 'select count(*)::text from walk_ins'), '42501: permission denied%');
select pg_temp.expect('a signed-in hacker cannot read walk-ins',
  pg_temp.q_as(:ada, 'authenticated', 'select count(*)::text from walk_ins'), '42501: permission denied%');
select pg_temp.expect('an organizer cannot read the table directly either',
  pg_temp.q_as(:org, 'authenticated', 'select count(*)::text from walk_ins'), '42501: permission denied%');
select pg_temp.expect('anon cannot read the link',
  pg_temp.q_as(null, 'anon', 'select count(*)::text from walk_in_links'), '42501: permission denied%');
select pg_temp.expect('an organizer cannot read the link''s hash',
  pg_temp.q_as(:org, 'authenticated', 'select count(*)::text from walk_in_links'), '42501: permission denied%');
select pg_temp.expect('anon cannot insert a walk-in',
  pg_temp.q_as(null, 'anon', $q$insert into walk_ins (event_id, attendee_id, first_name, last_name, email, school, is_18_plus) select event_id, attendee_id, 'x', 'y', 'z@example.com', 's', true from walk_ins returning id::text$q$),
  '42501: permission denied%');
select pg_temp.expect('anon cannot read the roster', pg_temp.q_as(null, 'anon', 'select count(*)::text from attendees'), '42501: permission denied%');
select pg_temp.expect('anon cannot call the helpers',
  pg_temp.q_as(null, 'anon', format($q$select (walk_in_link_for(%L)).event_id::text$q$, :'tok')), '42501: permission denied%');
select pg_temp.expect('anon cannot set a walk-in''s waiver',
  pg_temp.q_as(null, 'anon', $q$select set_walk_in_waiver(gen_random_uuid(), now(), 'manual', null, null)::text$q$), '42501: permission denied%');
select pg_temp.expect('the organizer sees them in the overview',
  pg_temp.q_as(:org, 'authenticated', format($q$select string_agg(x->>'code' || ' ' || (x->>'name') || ' ' || (x->>'email'), ', ' order by x->>'code') from jsonb_array_elements(walk_in_overview(%L)->'walk_ins') x$q$, :'dh27')),
  'DH27-H002 Wren Walker wren@example.com, DH27-H003 Drew Walker drew.login@example.com');
select pg_temp.expect('the other event''s organizer sees none of them',
  pg_temp.q_as(:otherorg, 'authenticated', format($q$select (walk_in_overview(%L)->'walk_ins')::text$q$, :'beta')), '[]');

-- 9. Check-in and a meal scan, like anyone else on the roster.
insert into scan_types (id, event_id, label, kind) values ('cccccccc-0000-0000-0000-000000000001', :'dh27', 'Lunch · Sat', 'meal');
select pg_temp.expect('a meal scan before check-in is flagged, as for anyone',
  pg_temp.q_as(:org, 'authenticated', format($q$select record_scan(%L, 'DH27-H003', 'cccccccc-0000-0000-0000-000000000001') ->> 'status'$q$, :'dh27')), 'not_checked_in');
select pg_temp.expect('a walk-in checks in by code',
  pg_temp.q_as(:org, 'authenticated', format($q$select (select x->>'status' || ' ' || (x->>'name') || ' ' || (x->>'roles') || ' ' || (x->>'affiliation') from check_in_by_code(%L, 'dh27-h002') x)$q$, :'dh27')),
  'ok Wren Walker ["hacker"] Example State University');
select pg_temp.expect('roster row is checked in', (select (checked_in_at is not null and checked_in_by = :org)::text from attendees where code = 'DH27-H002'), 'true');
select pg_temp.expect('a second scan is a dupe',
  pg_temp.q_as(:org, 'authenticated', format($q$select check_in_by_code(%L, 'DH27-H002') ->> 'status'$q$, :'dh27')), 'dupe');
select pg_temp.expect('a walk-in is scanned for a meal',
  pg_temp.q_as(:org, 'authenticated', format($q$select record_scan(%L, 'DH27-H002', 'cccccccc-0000-0000-0000-000000000001') ->> 'status'$q$, :'dh27')), 'ok');
select pg_temp.expect('once per meal',
  pg_temp.q_as(:org, 'authenticated', format($q$select record_scan(%L, 'DH27-H002', 'cccccccc-0000-0000-0000-000000000001') ->> 'status'$q$, :'dh27')), 'already');
select pg_temp.expect('the log has the check-in and both scans',
  (select string_agg(kind, ',' order by id) from checkin_events where code in ('DH27-H002', 'DH27-H003')), 'scan,check_in,scan');
select pg_temp.expect('checked-in hackers count the walk-in', (select checked_in::text from waitlist_capacity(:'dh27')), '1');
select pg_temp.expect('undo works',
  pg_temp.q_as(:org, 'authenticated', format($q$select undo_check_in(%L, 'DH27-H002') ->> 'status'$q$, :'dh27')), 'ok');
select pg_temp.expect('and check-in again',
  pg_temp.q_as(:org, 'authenticated', format($q$select check_in_by_code(%L, 'DH27-H002') ->> 'status'$q$, :'dh27')), 'ok');
select pg_temp.expect('the desk finds a walk-in by email',
  pg_temp.q_as(:org, 'authenticated', format($q$select (select x->>'reason' || ' ' || (x->>'code') || ' ' || (x->>'name') from lookup_not_on_roster(%L, 'Drew.Login@example.com') x)$q$, :'dh27')),
  'on_roster DH27-H003 Drew Walker');
select pg_temp.expect('and says a checked-in one is checked in',
  pg_temp.q_as(:org, 'authenticated', format($q$select lookup_not_on_roster(%L, 'wren@example.com') ->> 'reason'$q$, :'dh27')), 'already_checked_in');
select pg_temp.expect('an applicant''s email still answers their application',
  pg_temp.q_as(:org, 'authenticated', format($q$select lookup_not_on_roster(%L, 'wes@example.com') ->> 'reason'$q$, :'dh27')), 'waitlisted');
select pg_temp.expect('a stranger''s email still never applied',
  pg_temp.q_as(:org, 'authenticated', format($q$select lookup_not_on_roster(%L, 'stranger@example.com') ->> 'reason'$q$, :'dh27')), 'never_applied');

-- 10. Waivers. From DocuSign's completion email, and by hand at the desk.
create function pg_temp.inbox(p_code text, p_email text) returns text language sql as $f$
  select pg_temp.q_as(null, 'anon', format($q$select record_waiver_from_inbox(%L, %L, %L, '2026-12-13T10:00:00-08:00', 'msg-1')::text$q$, 'test-token-0123456789abcdef0123456789abcdef', p_code, p_email))
$f$;
select pg_temp.expect('a walk-in''s waiver is recorded by email', pg_temp.inbox('DH27', ' WREN@example.com'), '{"status": "recorded"}');
select pg_temp.expect('on the walk-in: time, source, note',
  (select (waiver_signed_at = '2026-12-13 10:00-08')::text || ' ' || waiver_source || ' ' || waiver_note from walk_ins where email = 'wren@example.com'), 'true docusign_inbox msg-1');
select pg_temp.expect('the roster copy follows', (select (waiver_signed_at = '2026-12-13 10:00-08')::text from attendees where code = 'DH27-H002'), 'true');
select pg_temp.expect('no waivers row (those need an account)', (select count(*)::text from waivers), '0');
select pg_temp.expect('again: the first signature stays', pg_temp.inbox('DH27', 'wren@example.com'), '{"status": "already_on_file"}');
select pg_temp.expect('a walk-in at another event is not matched', pg_temp.inbox('DH27BETA', 'wren@example.com'), '{"status": "no_match"}');
select pg_temp.expect('a stranger is still no match', pg_temp.inbox('DH27', 'stranger@example.com'), '{"status": "no_match"}');
select pg_temp.expect('a wrong inbox token is still refused',
  pg_temp.q_as(null, 'anon', $q$select record_waiver_from_inbox('wrong-token-0123456789abcdef0123456789abcdef', 'DH27', 'wren@example.com')::text$q$), '42501: Not authorized');
select pg_temp.expect('an accepted applicant is still recorded in waivers', pg_temp.inbox('DH27', 'ada@example.com'), '{"status": "recorded"}');
select pg_temp.expect('with their roster copy', (select (waiver_signed_at is not null)::text from attendees where code = 'DH27-H001'), 'true');
select pg_temp.expect('one waivers row', (select count(*)::text from waivers), '1');
select pg_temp.expect('the check-in card shows the walk-in''s waiver',
  pg_temp.q_as(:org, 'authenticated', format($q$select (check_in_by_code(%L, 'DH27-H002') ->> 'waiver_signed_at') is not null$q$, :'dh27')), 'true');

select pg_temp.expect('the desk marks a walk-in by roster id',
  pg_temp.q_as(:org, 'authenticated', format($q$select (select x->>'status' || ' ' || (x->>'code') from mark_waiver_seen(%L, %L, 'saw the email') x)$q$, :'dh27', (select id from attendees where code = 'DH27-H003'))),
  'marked DH27-H003');
select pg_temp.expect('marked: manual, by the organizer, on the roster too',
  (select w.waiver_source || ' ' || (w.waiver_recorded_by = :org)::text || ' ' || w.waiver_note || ' ' || (t.waiver_signed_at = w.waiver_signed_at)::text
     from walk_ins w join attendees t on t.id = w.attendee_id where w.email = 'drew.login@example.com'), 'manual true saw the email true');
select pg_temp.expect('marking again, by walk-in id: already on file',
  pg_temp.q_as(:org, 'authenticated', format($q$select (select x->>'status' || ' ' || (x->>'source') from mark_waiver_seen(%L, %L) x)$q$, :'dh27', (select id from walk_ins where email = 'drew.login@example.com'))),
  'already_on_file manual');
select pg_temp.expect('a hacker cannot mark a walk-in',
  pg_temp.q_as(:ada, 'authenticated', format($q$select mark_waiver_seen(%L, %L)::text$q$, :'dh27', (select id from walk_ins where email = 'drew.login@example.com'))), '42501: Not authorized');
select pg_temp.expect('another event''s organizer cannot reach this walk-in',
  pg_temp.q_as(:otherorg, 'authenticated', format($q$select mark_waiver_seen(%L, %L) ->> 'status'$q$, :'beta', (select id from walk_ins where email = 'drew.login@example.com'))), 'not_found');
select pg_temp.expect('an unknown person is still not found',
  pg_temp.q_as(:org, 'authenticated', format($q$select mark_waiver_seen(%L, gen_random_uuid()) ->> 'status'$q$, :'dh27')), 'not_found');
select pg_temp.expect('the overview shows waiver and check-in per walk-in',
  pg_temp.q_as(:org, 'authenticated', format($q$select string_agg(x->>'code' || ' ' || ((x->>'waiver_signed_at') is not null)::text || ' ' || ((x->>'checked_in_at') is not null)::text, ', ' order by x->>'code') from jsonb_array_elements(walk_in_overview(%L)->'walk_ins') x$q$, :'dh27')),
  'DH27-H002 true true, DH27-H003 true false');

-- 11. The cap.
select pg_temp.expect('a cap outside 0 to 1000 is refused',
  pg_temp.q_as(:org, 'authenticated', format('select set_walk_in_link(%L, null, 1001)::text', :'dh27')), '22023: %');
select pg_temp.expect('cap set to 3', pg_temp.set_link(:org, :'dh27', 'null, 3') ->> 'max_walk_ins', '3');
select pg_temp.expect('the third fits', pg_temp.submit(:'tok', 'third@example.com'), '{"code": "DH27-H004", "status": "ok"}');
select pg_temp.expect('the fourth does not', pg_temp.submit(:'tok', 'fourth@example.com'), '{"status": "full"}');
select pg_temp.expect('someone already in still gets their code when full', pg_temp.submit(:'tok', 'third@example.com'), '{"code": "DH27-H004", "status": "ok"}');
select pg_temp.expect('three walk-ins', (select count(*)::text from walk_ins), '3');

-- 12. Removing one (not once checked in) frees the place.
select pg_temp.expect('a checked-in walk-in stays',
  pg_temp.q_as(:org, 'authenticated', format($q$select remove_walk_in(%L, %L) ->> 'status'$q$, :'dh27', (select id from walk_ins where email = 'wren@example.com'))), 'checked_in');
select pg_temp.expect('another event''s organizer cannot remove it',
  pg_temp.q_as(:otherorg, 'authenticated', format($q$select remove_walk_in(%L, %L) ->> 'status'$q$, :'beta', (select id from walk_ins where email = 'third@example.com'))), 'not_found');
select pg_temp.expect('removed',
  pg_temp.q_as(:org, 'authenticated', format($q$select remove_walk_in(%L, %L) ->> 'status'$q$, :'dh27', (select id from walk_ins where email = 'third@example.com'))), 'removed');
select pg_temp.expect('gone from the roster and the walk-ins',
  (select count(*)::text from attendees where code = 'DH27-H004') || (select count(*)::text from walk_ins where email = 'third@example.com'), '00');
select pg_temp.expect('the place is free again', pg_temp.submit(:'tok', 'fourth@example.com') , '{"code": "DH27-H004", "status": "ok"}');

-- 13. Off means off, at once; on again, the same link works.
select pg_temp.expect('switched off', pg_temp.set_link(:org, :'dh27', 'false') ->> 'enabled', 'false');
select pg_temp.expect('off: a new person is refused', pg_temp.submit(:'tok', 'late@example.com'), '{"status": "closed"}');
select pg_temp.expect('off: someone already in is refused too', pg_temp.submit(:'tok', 'wren@example.com'), '{"status": "closed"}');
select pg_temp.expect('off: not open', pg_temp.q_as(null, 'anon', format('select walk_in_link_open(%L)::text', :'tok')), '{"open": false}');
select pg_temp.expect('switched on again, no new secret', pg_temp.set_link(:org, :'dh27', 'true, 50')::text, '{"enabled": true, "has_link": true, "max_walk_ins": 50}');
select pg_temp.expect('the same link works again', pg_temp.submit(:'tok', 'wren@example.com'), '{"code": "DH27-H002", "status": "ok"}');

-- 14. A new link: the old one dies, the new one works.
select pg_temp.q_as(:org, 'authenticated', format('select new_walk_in_link(%L)::text', :'dh27'))::jsonb ->> 'token' as tok2 \gset
select pg_temp.expect('the new secret differs', (:'tok2' <> :'tok' and :'tok2' ~ '^[0-9a-f]{64}$')::text, 'true');
select pg_temp.expect('the old link is closed', pg_temp.submit(:'tok', 'late@example.com'), '{"status": "closed"}');
select pg_temp.expect('the old link is not open', pg_temp.q_as(null, 'anon', format('select walk_in_link_open(%L)::text', :'tok')), '{"open": false}');
select pg_temp.expect('the new link works', pg_temp.submit(:'tok2', 'late@example.com'), '{"code": "DH27-H005", "status": "ok"}');
select pg_temp.expect('a new link stays on', (select enabled::text from walk_in_links where event_id = :'dh27'), 'true');

-- 15. Links are per event.
select pg_temp.set_link(:otherorg, :'beta', 'true') ->> 'token' as btok \gset
select pg_temp.expect('the beta link adds to beta, with beta''s codes', pg_temp.submit(:'btok', 'wren@example.com'), '{"code": "DH27BETA-H001", "status": "ok"}');
select pg_temp.expect('this event''s count is unchanged', (select count(*)::text from walk_ins where event_id = :'dh27'), '4');

-- 16. Bursts: more than 30 submissions in a minute are refused, and nothing is saved.
delete from walk_in_attempts;
insert into walk_in_attempts (event_id) select :'dh27' from generate_series(1, 30);
select pg_temp.expect('the 31st in a minute is refused', pg_temp.submit(:'tok2', 'burst@example.com'), '{"status": "busy"}');
select pg_temp.expect('even for someone already in', pg_temp.submit(:'tok2', 'wren@example.com'), '{"status": "busy"}');
select pg_temp.expect('another event is not slowed', pg_temp.submit(:'btok', 'burst@example.com'), '{"code": "DH27BETA-H002", "status": "ok"}');
update walk_in_attempts set at = at - interval '2 minutes' where event_id = :'dh27';
select pg_temp.expect('a minute later it works', pg_temp.submit(:'tok2', 'burst@example.com'), '{"code": "DH27-H006", "status": "ok"}');
update walk_in_attempts set at = at - interval '2 hours' where event_id = :'dh27';
select pg_temp.submit(:'tok2', 'burst@example.com') \gset ignored_
select pg_temp.expect('attempts older than an hour are cleared', (select count(*)::text from walk_in_attempts where event_id = :'dh27'), '1');

-- 17. After all of it, no application changed.
select pg_temp.expect('applications still exactly as they were',
  (select count(*)::text from applications a join snapshot s on s.row = to_jsonb(a)), '3');
