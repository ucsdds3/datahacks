-- Test copies of the console's emails (migration *_test_emails.sql): who may
-- receive one, the per-organizer rate limit, the daily limit, and that a test
-- copy never marks or blocks anything real. Run with supabase/tests/run.sh.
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

\set ev '00000000-0000-0000-0000-00000000e201'
\set other '00000000-0000-0000-0000-00000000e202'
\set org '''66666666-0000-0000-0000-000000000001'''
\set org2 '''66666666-0000-0000-0000-000000000002'''
\set pending '''66666666-0000-0000-0000-000000000003'''
\set hacker '''66666666-0000-0000-0000-000000000004'''
\set elsewhere '''66666666-0000-0000-0000-000000000005'''

insert into public.events (id, name, code) values (:'ev', 'Test Emails', 'TEM'), (:'other', 'Another Event', 'TEO');
insert into auth.users (id, email, email_confirmed_at) values
  (:org, 'Org@Example.com', now()), (:org2, 'org2@example.com', now()), (:pending, 'pending@example.com', null),
  (:hacker, 'hacker@example.com', now()), (:elsewhere, 'elsewhere@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.event_roles (event_id, user_id, role) values
  (:'ev', :org, 'organizer'), (:'ev', :org2, 'organizer'), (:'ev', :pending, 'organizer'), (:'other', :elsewhere, 'organizer');
insert into public.applications (user_id, event_id, applicant_type, status, decision, decision_released_at, email, first_name)
values (:hacker, :'ev', 'hacker', 'accepted', 'accepted', now(), 'hacker@example.com', 'H');

create function pg_temp.recipient(p_email text) returns text language sql as $$
  select pg_temp.val_as(null, 'service_role', format(
    'select coalesce((select email from email_test_recipient(%L, %L)), ''nobody'')', '00000000-0000-0000-0000-00000000e201', p_email)) $$;
create function pg_temp.claim(p_key text, p_by uuid) returns text language sql as $$
  select pg_temp.val_as(null, 'service_role', format('select claim_test_email(%L, %L, %L)', '00000000-0000-0000-0000-00000000e201', p_key, p_by)) $$;
create function pg_temp.finish(p_key text, p_ok boolean) returns text language sql as $$
  select pg_temp.val_as(null, 'service_role', format('select finish_email(%L, %L, %L)::text', p_key, p_ok, case when p_ok then null else 'SMTP 421 try later' end)) $$;

-- 1. Who a test copy may go to: an organizer of this event with a confirmed address, and nobody else.
select pg_temp.expect('an organizer of the event (any letter case, spaces trimmed)', pg_temp.recipient('  ORG@example.com '), 'org@example.com');
select pg_temp.expect('an applicant is refused', pg_temp.recipient('hacker@example.com'), 'nobody');
select pg_temp.expect('an organizer of another event is refused', pg_temp.recipient('elsewhere@example.com'), 'nobody');
select pg_temp.expect('an organizer whose address isn''t confirmed is refused', pg_temp.recipient('pending@example.com'), 'nobody');
select pg_temp.expect('an address nobody has is refused', pg_temp.recipient('stranger@example.com'), 'nobody');
select pg_temp.expect('organizers can''t call it themselves (service role only)',
  pg_temp.val_as(:org, 'authenticated', format('select email from email_test_recipient(%L, %L)', :'ev', 'org@example.com')), '42501:%');
select pg_temp.expect('nor claim a test themselves',
  pg_temp.val_as(:org, 'authenticated', format('select claim_test_email(%L, %L, %L)', :'ev', 'test:x', :org)), '42501:%');

-- 2. A test copy is logged as kind 'test', with no application, and marks nobody.
select pg_temp.expect('claimed', pg_temp.claim('test:ev:org:accepted-hacker:1', :org), 'claimed');
select pg_temp.expect('finished', pg_temp.finish('test:ev:org:accepted-hacker:1', true), '%');
select pg_temp.expect('logged as kind test, sent, by the organizer, with no application',
  (select kind || '/' || status || '/' || (application_id is null)::text || '/' || (sent_by = :org)::text
     from email_log where dedupe_key = 'test:ev:org:accepted-hacker:1'), 'test/sent/true/true');
select pg_temp.expect('the applicant is not marked as emailed',
  (select coalesce(decision_emailed_at::text, 'null') || '/' || coalesce(received_emailed_at::text, 'null') from applications where user_id = :hacker), 'null/null');
select pg_temp.expect('the real decision email can still be claimed afterwards',
  pg_temp.val_as(null, 'service_role', format('select claim_email(%L, %L, %L, %L)', :'ev', 'decision',
    'decision:' || (select id from applications where user_id = :hacker) || ':1', (select id from applications where user_id = :hacker))), 'claimed');
select pg_temp.expect('it counts towards the daily limit',
  pg_temp.val_as(null, 'service_role', 'select email_sends_last_day()::text'), '2');
select pg_temp.expect('a key that isn''t a test key is refused', pg_temp.claim('decision:abc:1', :org), 'P0001:%');
select pg_temp.expect('a test with nobody asking is refused',
  pg_temp.val_as(null, 'service_role', format('select claim_test_email(%L, %L, null)', :'ev', 'test:x')), 'P0001:%');
select pg_temp.expect('the kind check still refuses unknown kinds',
  pg_temp.val_as(null, 'service_role', format('select claim_email(%L, %L, %L, null)', :'ev', 'mystery', 'mystery:1')), '23514:%');
select pg_temp.expect('and still allows the reminder''s kinds',
  pg_temp.val_as(null, 'service_role', format('select claim_email(%L, %L, %L, null)', :'ev', 'reminder_test', 'reminder-test:1')), 'claimed');
delete from email_log where dedupe_key = 'reminder-test:1';

-- 3. A failed test frees nothing it shouldn't and doesn't count against the rate limit.
select pg_temp.expect('claim another', pg_temp.claim('test:ev:org:blast:2', :org), 'claimed');
select pg_temp.expect('SMTP failed', pg_temp.finish('test:ev:org:blast:2', false), '%');
select pg_temp.expect('recorded as failed', (select status from email_log where dedupe_key = 'test:ev:org:blast:2'), 'failed');

-- 4. Rate limit: 30 per organizer in ten minutes; another organizer isn't affected; old ones stop counting.
select pg_temp.expect('the limit', (select email_test_rate_limit()::text), '30');
select count(*) from generate_series(1, 29) n where pg_temp.claim('test:ev:org:fill:' || n, :org) <> 'claimed';
select pg_temp.expect('29 more claimed (30 live, the failed one not counted)',
  (select count(*)::text from email_log where kind = 'test' and sent_by = :org and status <> 'failed'), '30');
select pg_temp.expect('the 31st is refused', pg_temp.claim('test:ev:org:over:1', :org), 'rate');
select pg_temp.expect('and nothing was logged for it', (select count(*)::text from email_log where dedupe_key = 'test:ev:org:over:1'), '0');
select pg_temp.expect('another organizer can still send', pg_temp.claim('test:ev:org2:blast:1', :org2), 'claimed');
update email_log set claimed_at = now() - interval '11 minutes' where dedupe_key like 'test:ev:org:fill:%' and status = 'sending';
select pg_temp.expect('after ten minutes the first organizer can send again', pg_temp.claim('test:ev:org:later:1', :org), 'claimed');

-- 5. At the daily limit a test copy is refused like any other email.
insert into email_log (event_id, kind, dedupe_key, status)
select :'ev', 'blast', 'blast:pad:' || n, 'sent' from generate_series(1, 1800) n;
select pg_temp.expect('daily limit reached', pg_temp.claim('test:ev:org2:blast:2', :org2), 'quota');
