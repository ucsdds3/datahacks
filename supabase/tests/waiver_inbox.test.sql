-- Waivers from DocuSign's completion emails (migration *_waiver_inbox.sql). Run with supabase/tests/run.sh.
-- Each check prints PASS or raises FAIL.
\set ON_ERROR_STOP on

insert into public.events (id, name, code, applications_open) values
  ('00000000-0000-0000-0000-0000000000b1', 'DataHacks 2027 Beta', 'DH27BETA', true),
  ('00000000-0000-0000-0000-0000000000d7', 'DataHacks 2027', 'DH27', true);
insert into auth.users (id, email, email_confirmed_at) values
  ('33333333-0000-0000-0000-000000000001', 'hana@example.com', now()),
  ('33333333-0000-0000-0000-000000000002', 'org@example.com', now()),
  ('33333333-0000-0000-0000-000000000003', 'otherorg@example.com', now()),
  ('33333333-0000-0000-0000-000000000004', 'pending@example.com', now()),
  ('33333333-0000-0000-0000-000000000005', 'mentor@example.com', now()),
  ('33333333-0000-0000-0000-000000000006', 'elsewhere@example.com', now()),
  ('33333333-0000-0000-0000-000000000007', 'hugo@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users where email like '%@example.com';
insert into public.event_roles (event_id, user_id, role) values
  ('00000000-0000-0000-0000-0000000000b1', '33333333-0000-0000-0000-000000000002', 'organizer'),
  ('00000000-0000-0000-0000-0000000000d7', '33333333-0000-0000-0000-000000000003', 'organizer');

create function pg_temp.as_req(p_sub uuid, p_role text, p_sql text) returns text language plpgsql as $$
declare v text := 'ok';
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_sub, 'role', p_role)::text, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- Runs a query as a request and returns its single text result (or the error).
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


\set hana '''33333333-0000-0000-0000-000000000001'''
\set pending '''33333333-0000-0000-0000-000000000004'''
\set mentor '''33333333-0000-0000-0000-000000000005'''
\set elsewhere '''33333333-0000-0000-0000-000000000006'''
\set hugo '''33333333-0000-0000-0000-000000000007'''
\set beta '00000000-0000-0000-0000-0000000000b1'
\set dh27 '00000000-0000-0000-0000-0000000000d7'
\set tok 'test-token-0123456789abcdef0123456789abcdef'

insert into waiver_inbox_keys (token_sha256, label) values (encode(sha256(convert_to(:'tok', 'UTF8')), 'hex'), 'test');

-- Hana and Hugo are accepted hackers at the beta event; Hugo applied with a
-- different address than he logs in with. Pat is pending. Eli is accepted at
-- another event. Nora is accepted with no portal account. Two accounts share
-- one application email (ambiguous).
insert into applications (id, user_id, event_id, applicant_type, status, first_name, last_name, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001', :hana, :'beta', 'hacker', 'submitted', 'Hana', 'Hacker', 'Hana@Example.com'),
  ('aaaaaaaa-0000-0000-0000-000000000007', :hugo, :'beta', 'hacker', 'submitted', 'Hugo', 'Hacker', 'hugo.other@example.com'),
  ('aaaaaaaa-0000-0000-0000-000000000004', :pending, :'beta', 'hacker', 'submitted', 'Pat', 'Pending', 'pending@example.com'),
  ('aaaaaaaa-0000-0000-0000-000000000006', :elsewhere, :'dh27', 'hacker', 'submitted', 'Eli', 'Elsewhere', 'elsewhere@example.com'),
  ('aaaaaaaa-0000-0000-0000-000000000008', null, :'beta', 'hacker', 'submitted', 'Nora', 'NoAccount', 'nora@example.org'),
  ('aaaaaaaa-0000-0000-0000-000000000009', :mentor, :'beta', 'hacker', 'submitted', 'Sam', 'Shared', 'shared@example.com'),
  ('aaaaaaaa-0000-0000-0000-00000000000a', '33333333-0000-0000-0000-000000000002', :'beta', 'hacker', 'submitted', 'Sal', 'Shared', 'shared@example.com');
update applications set status = 'accepted' where id not in ('aaaaaaaa-0000-0000-0000-000000000004');

create function pg_temp.call(p_role text, p_token text, p_code text, p_email text) returns text language sql as $f$
  select pg_temp.q_as(null, p_role, format($q$select record_waiver_from_inbox(%L, %L, %L, '2026-12-13T10:00:00-08:00', 'msg-1')::text$q$, p_token, p_code, p_email))
$f$;

-- 1. The token.
select pg_temp.expect('wrong token refused', pg_temp.call('anon', 'wrong-token-0123456789abcdef0123456789abcdef', 'DH27BETA', 'hana@example.com'), '42501: Not authorized');
select pg_temp.expect('short token refused', pg_temp.call('anon', 'x', 'DH27BETA', 'hana@example.com'), '42501: Not authorized');
select pg_temp.expect('null token refused',
  pg_temp.q_as(null, 'anon', $q$select record_waiver_from_inbox(null, 'DH27BETA', 'hana@example.com')::text$q$), '42501: Not authorized');
select pg_temp.expect('nothing written by refused calls', (select count(*)::text from waivers), '0');
select pg_temp.expect('anon cannot read the keys',
  pg_temp.q_as(null, 'anon', $q$select count(*)::text from waiver_inbox_keys$q$), '42501: permission denied%');
select pg_temp.expect('a signed-in applicant cannot read the keys',
  pg_temp.q_as(:hana, 'authenticated', $q$select count(*)::text from waiver_inbox_keys$q$), '42501: permission denied%');

-- 2. Who gets recorded.
select pg_temp.expect('unknown event', pg_temp.call('anon', :'tok', 'NOPE', 'hana@example.com'), '{"status": "no_event"}');
select pg_temp.expect('not an email', pg_temp.call('anon', :'tok', 'DH27BETA', 'hana'), '{"status": "bad_email"}');
select pg_temp.expect('nobody with that email', pg_temp.call('anon', :'tok', 'DH27BETA', 'stranger@example.com'), '{"status": "no_match"}');
select pg_temp.expect('pending applicant is not recorded', pg_temp.call('anon', :'tok', 'DH27BETA', 'pending@example.com'), '{"status": "no_match"}');
select pg_temp.expect('accepted at another event is not recorded here', pg_temp.call('anon', :'tok', 'DH27BETA', 'elsewhere@example.com'), '{"status": "no_match"}');
select pg_temp.expect('no portal account is not recorded', pg_temp.call('anon', :'tok', 'DH27BETA', 'nora@example.org'), '{"status": "no_match"}');
select pg_temp.expect('an email two accounts share is not recorded', pg_temp.call('anon', :'tok', 'DH27BETA', 'shared@example.com'), '{"status": "ambiguous"}');
select pg_temp.expect('still nothing written', (select count(*)::text from waivers), '0');

select pg_temp.expect('accepted hacker by application email, any case', pg_temp.call('anon', :'tok', 'dh27beta', '  HANA@example.COM '), '{"status": "recorded"}');
select pg_temp.expect('row: source, time, note, no envelope, no recorder',
  (select source || ' ' || (signed_at = '2026-12-13 10:00-08')::text || ' ' || note || ' ' || (envelope_id is null)::text || ' ' || (recorded_by is null)::text from waivers where user_id = :hana),
  'docusign_inbox true msg-1 true true');
select pg_temp.expect('roster copy follows', (select (waiver_signed_at = '2026-12-13 10:00-08')::text from attendees where user_id = :hana), 'true');
select pg_temp.expect('again: first signature stays', pg_temp.call('anon', :'tok', 'DH27BETA', 'hana@example.com'), '{"status": "already_on_file"}');
select pg_temp.expect('accepted hacker by login email', pg_temp.call('anon', :'tok', 'DH27BETA', 'hugo@example.com'), '{"status": "recorded"}');
select pg_temp.expect('same person by application email is already on file', pg_temp.call('anon', :'tok', 'DH27BETA', 'hugo.other@example.com'), '{"status": "already_on_file"}');
select pg_temp.expect('two waivers in all', (select count(*)::text from waivers), '2');

-- 3. A future time is clamped to now; the other event is untouched.
select pg_temp.expect('other event records its own person',
  pg_temp.q_as(null, 'anon', format($q$select record_waiver_from_inbox(%L, 'DH27', 'elsewhere@example.com', now() + interval '2 days')::text$q$, :'tok')), '{"status": "recorded"}');
select pg_temp.expect('future time clamped', (select (signed_at <= now())::text from waivers where user_id = :elsewhere), 'true');
