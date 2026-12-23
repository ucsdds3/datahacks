-- The "finish your application" reminder: who is due, that organizers get
-- counts and never addresses, that applicants and anon get nothing, that one
-- event's list never includes another's, and that nobody is sent it twice
-- (migration *_apply_reminder.sql). Run with supabase/tests/run.sh.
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

\set ev '00000000-0000-0000-0000-00000000a701'
\set other '00000000-0000-0000-0000-00000000a702'
\set org '''77777777-0000-0000-0000-000000000001'''
\set otherorg '''77777777-0000-0000-0000-000000000002'''

insert into public.events (id, name, code, applications_open, applications_open_at) values
  (:'ev', 'Reminder Test', 'RMDT', true, '2026-11-01 09:00-07'),
  (:'other', 'Reminder Other', 'RMDO', true, '2026-11-01 09:00-07');

-- Everyone below signed up this cycle with a confirmed address unless their name says otherwise.
create function pg_temp.account(p_n integer, p_name text, p_email text) returns uuid language sql as $$
  insert into auth.users (id, email, email_confirmed_at, created_at, last_sign_in_at)
  values (('77777777-0000-0000-0000-0000000001' || lpad(p_n::text, 2, '0'))::uuid, p_email, now(),
          '2026-11-02 12:00-08'::timestamptz + p_n * interval '1 minute', '2026-11-02 12:00-08')
  returning id $$;
create function pg_temp.id_of(p_email text) returns uuid language sql as $$
  select id from auth.users where lower(email) = lower(p_email) $$;

insert into auth.users (id, email, email_confirmed_at, created_at, last_sign_in_at) values
  (:org, 'org@example.edu', now(), '2026-11-02 12:00-08', '2026-11-02 12:00-08'),
  (:otherorg, 'otherorg@example.edu', now(), '2026-11-02 12:00-08', '2026-11-02 12:00-08');

-- Due: an account and nothing else.
select pg_temp.account(1, 'plain', 'Plain@Example.edu');
select pg_temp.account(2, 'named', 'named@example.edu');
select pg_temp.account(3, 'returning', 'returning@example.edu');
update auth.users set created_at = '2025-01-01', last_sign_in_at = '2026-11-20' where email = 'returning@example.edu';
select pg_temp.account(23, 'applied to the other event only', 'otheronly@example.edu');

-- Not due.
select pg_temp.account(10, 'submitted', 'submitted@example.edu');
select pg_temp.account(11, 'draft', 'draft@example.edu');
select pg_temp.account(12, 'withdrawn', 'withdrawn@example.edu');
select pg_temp.account(13, 'rejected', 'rejected@example.edu');
select pg_temp.account(14, 'mentor by email', 'Mentor@example.edu');
select pg_temp.account(15, 'last cycle', 'lastcycle@example.edu');
select pg_temp.account(16, 'unconfirmed', 'unconfirmed@example.edu');
select pg_temp.account(17, 'no email', null);
select pg_temp.account(18, 'test domain', 'dummy@example.com');
select pg_temp.account(19, 'load test', 'u1@loadtest.example.com');
select pg_temp.account(20, 'two addresses', 'a@example.edu, b@example.edu');
select pg_temp.account(21, 'accepted hacker role', 'role@example.edu');
select pg_temp.account(22, 'invited organizer', 'invited@example.edu');
select pg_temp.account(24, 'header injection', E'x@example.edu\nBcc: y@example.edu');
update auth.users set created_at = '2025-01-01', last_sign_in_at = '2025-01-02' where email = 'lastcycle@example.edu';
update auth.users set email_confirmed_at = null where email = 'unconfirmed@example.edu';

insert into public.profiles (id, email, first_name)
select id, coalesce(email, 'none@example.edu'), case when email = 'named@example.edu' then '  Nia ' end from auth.users;
insert into public.event_roles (event_id, user_id, role) values (:'ev', :org, 'organizer'), (:'other', :otherorg, 'organizer');

insert into public.applications (event_id, user_id, applicant_type, status, first_name, email, submitted_at) values
  (:'ev', pg_temp.id_of('submitted@example.edu'), 'hacker', 'submitted', 'Sub', 'submitted@example.edu', now()),
  (:'ev', pg_temp.id_of('draft@example.edu'), 'hacker', 'draft', 'Dra', 'draft@example.edu', null),
  (:'ev', pg_temp.id_of('withdrawn@example.edu'), 'hacker', 'submitted', 'Wit', 'withdrawn@example.edu', now()),
  (:'ev', pg_temp.id_of('rejected@example.edu'), 'hacker', 'rejected', 'Rej', 'rejected@example.edu', now()),
  (:'other', pg_temp.id_of('otheronly@example.edu'), 'hacker', 'submitted', 'Oth', 'otheronly@example.edu', now());
update public.applications set status = 'withdrawn', withdrawn_at = now(), withdrawn_from_status = 'submitted' where email = 'withdrawn@example.edu';
-- A mentor application filed under an address, not yet linked to the account that has it.
insert into public.applications (event_id, user_id, applicant_type, status, first_name, email, submitted_at,
                                 organization, role_title, linkedin_url, ucsd_affiliation, acknowledged_onsite_mentoring)
values (:'ev', null, 'mentor', 'submitted', 'Men', 'mentor@example.edu', now(), 'Org', 'Engineer', 'https://linkedin.com/in/example', 'none', true);
update public.applications set user_id = null where email = 'mentor@example.edu';
insert into public.event_roles (event_id, user_id, role) values (:'ev', pg_temp.id_of('role@example.edu'), 'hacker');
insert into public.organizer_invites (event_id, email) values (:'ev', 'invited@example.edu');

create function pg_temp.due(p_event uuid, p_limit integer default null) returns text language sql as $$
  select pg_temp.val_as(null, 'service_role', format(
    $q$select coalesce(string_agg(email || coalesce('=' || first_name, ''), ' ' order by email), 'nobody') from apply_reminder_due(%L, %L)$q$,
    p_event, p_limit)) $$;
create function pg_temp.counts(p_sub uuid, p_event uuid) returns text language sql as $$
  select pg_temp.val_as(p_sub, 'authenticated', format(
    $q$select concat_ws('/', c ->> 'due', c ->> 'reminded', c ->> 'open') from apply_reminder_counts(%L) c$q$, p_event)) $$;
-- As the edge function claims: claim_apply_reminder, which checks they're still due first.
create function pg_temp.claim(p_event uuid, p_email text) returns text language sql as $$
  select pg_temp.val_as(null, 'service_role', format('select claim_apply_reminder(%L, %L, %L)',
    p_event, pg_temp.id_of(p_email), '77777777-0000-0000-0000-000000000001')) $$;
create function pg_temp.finish(p_event uuid, p_email text, p_ok boolean) returns text language sql as $$
  select pg_temp.val_as(null, 'service_role', format('select finish_email(%L, %L, %L)::text',
    'late-reminder:' || p_event || ':' || pg_temp.id_of(p_email), p_ok, case when p_ok then null else 'SMTP 550 no such user' end)) $$;


-- 1. Who is due -------------------------------------------------------------------

select pg_temp.expect('due: accounts with no application, lowercased, with a first name when the profile has one',
  pg_temp.due(:'ev'), 'named@example.edu=Nia otheronly@example.edu plain@example.edu returning@example.edu');
select pg_temp.expect('the limit is honoured, oldest account first',
  pg_temp.due(:'ev', 1), 'returning@example.edu');

select pg_temp.expect('the mentor application is matched by its address alone (no account linked)',
  (select (user_id is null)::text from public.applications where email = 'mentor@example.edu'), 'true');


-- 2. Organizers get counts only; nobody else gets anything -------------------------

select pg_temp.expect('an organizer sees the counts', pg_temp.counts(:org, :'ev'), '4/0/true');
select pg_temp.expect('the counts hold numbers and a flag, no addresses',
  pg_temp.val_as(:org, 'authenticated', format($q$select apply_reminder_counts(%L)::text$q$, :'ev')), '{"due": 4, "open": true, "reminded": 0}');
select pg_temp.expect('an organizer can''t list who is due',
  pg_temp.val_as(:org, 'authenticated', format($q$select count(*) from apply_reminder_due(%L)$q$, :'ev')), '42501: %');
select pg_temp.expect('an applicant can''t list who is due',
  pg_temp.val_as(pg_temp.id_of('submitted@example.edu'), 'authenticated', format($q$select count(*) from apply_reminder_due(%L)$q$, :'ev')), '42501: %');
select pg_temp.expect('an applicant gets no counts',
  pg_temp.counts(pg_temp.id_of('submitted@example.edu'), :'ev'), '%Not authorized%');
select pg_temp.expect('someone due gets no counts either',
  pg_temp.counts(pg_temp.id_of('plain@example.edu'), :'ev'), '%Not authorized%');
select pg_temp.expect('anon can''t list who is due',
  pg_temp.val_as(null, 'anon', format($q$select count(*) from apply_reminder_due(%L)$q$, :'ev')), '42501: %');
select pg_temp.expect('anon gets no counts',
  pg_temp.val_as(null, 'anon', format($q$select apply_reminder_counts(%L)::text$q$, :'ev')), '42501: %');
do $$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '77777777-0000-0000-0000-000000000001', 'role', 'authenticated', 'client_id', 'abc')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute $q$select public.apply_reminder_counts('00000000-0000-0000-0000-00000000a701')::text$q$ into v;
  exception when others then v := sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  perform pg_temp.expect('an organizer''s OAuth-client token (an AI assistant) gets no counts', v, 'Not authorized');
end $$;


-- 3. Event isolation ----------------------------------------------------------------

select pg_temp.expect('an organizer of another event gets no counts for this one', pg_temp.counts(:otherorg, :'ev'), '%Not authorized%');
select pg_temp.expect('and this event''s organizer none for the other', pg_temp.counts(:org, :'other'), '%Not authorized%');
-- org@ organizes an event, so isn't due anywhere; role@ and invited@ have nothing in the other event.
select pg_temp.expect('the other event has its own list',
  pg_temp.due(:'other'),
  'draft@example.edu invited@example.edu mentor@example.edu named@example.edu=Nia plain@example.edu rejected@example.edu returning@example.edu role@example.edu submitted@example.edu withdrawn@example.edu');


-- 4. Nobody is sent it twice ----------------------------------------------------------

select pg_temp.expect('claim', pg_temp.claim(:'ev', 'plain@example.edu'), 'claimed');
select pg_temp.expect('while it''s being sent they aren''t listed again',
  pg_temp.due(:'ev'), 'named@example.edu=Nia otheronly@example.edu returning@example.edu');
select pg_temp.expect('a second organizer''s click sends nothing', pg_temp.claim(:'ev', 'plain@example.edu'), 'not_due');
select pg_temp.expect('(claim_email itself answers busy)',
  pg_temp.val_as(null, 'service_role', format('select claim_email(%L, %L, %L, null)', :'ev', 'reminder', 'late-reminder:' || :'ev' || ':' || pg_temp.id_of('plain@example.edu'))), 'busy');
select pg_temp.finish(:'ev', 'plain@example.edu', true);
select pg_temp.expect('once sent: not due, counted as reminded', pg_temp.counts(:org, :'ev'), '3/1/true');
select pg_temp.expect('a retry finds it sent', pg_temp.claim(:'ev', 'plain@example.edu'), 'sent');
select pg_temp.expect('one log row: kind reminder, no application, sent by the organizer',
  (select concat_ws('/', count(*), min(kind), min(status), bool_and(application_id is null), min(sent_by::text)) from email_log where event_id = :'ev'),
  '1/reminder/sent/t/77777777-0000-0000-0000-000000000001');
select pg_temp.expect('they are still due in the other event (one reminder per event)',
  (select (pg_temp.due(:'other') like '%plain@example.edu%')::text), 'true');
select pg_temp.expect('the other event''s counts don''t include this one''s sends', pg_temp.counts(:otherorg, :'other'), '10/0/true');

-- A failed send leaves them due, at the back of the queue.
select pg_temp.expect('claim', pg_temp.claim(:'ev', 'returning@example.edu'), 'claimed');
select pg_temp.finish(:'ev', 'returning@example.edu', false);
select pg_temp.expect('a failed send leaves them due', pg_temp.counts(:org, :'ev'), '3/1/true');
select pg_temp.expect('but behind people not tried yet', pg_temp.due(:'ev', 1), 'named@example.edu=Nia');

-- A claim whose function died: listed again once it's stale.
select pg_temp.expect('claim', pg_temp.claim(:'ev', 'named@example.edu'), 'claimed');
update email_log set claimed_at = now() - interval '11 minutes' where status = 'sending';
select pg_temp.expect('a claim that never finished is due again after 10 minutes',
  pg_temp.due(:'ev'), 'named@example.edu=Nia otheronly@example.edu returning@example.edu');
select pg_temp.expect('and can be claimed again', pg_temp.claim(:'ev', 'named@example.edu'), 'claimed');
select pg_temp.expect('the second claim is recorded as sent (finish_email used to fail here, leaving it to be sent again)',
  pg_temp.finish(:'ev', 'named@example.edu', true), '');
select pg_temp.expect('one sent row for them, the stale claim left abandoned',
  (select string_agg(status, ' ' order by status) from email_log where dedupe_key like '%' || pg_temp.id_of('named@example.edu')), 'abandoned sent');
select pg_temp.expect('a late finish of the stale claim changes nothing',
  pg_temp.finish(:'ev', 'named@example.edu', true), '');
select pg_temp.expect('still one sent row',
  (select string_agg(status, ' ' order by status) from email_log where dedupe_key like '%' || pg_temp.id_of('named@example.edu')), 'abandoned sent');
select pg_temp.expect('and they can''t be claimed again', pg_temp.claim(:'ev', 'named@example.edu'), 'sent');

-- Someone who applies after the count isn't due any more.
insert into public.applications (event_id, user_id, applicant_type, status, first_name, email, submitted_at)
values (:'ev', pg_temp.id_of('returning@example.edu'), 'hacker', 'submitted', 'Ret', 'returning@example.edu', now());
select pg_temp.expect('applying takes you off the list', pg_temp.counts(:org, :'ev'), '1/2/true');
select pg_temp.expect('one person left', pg_temp.due(:'ev'), 'otheronly@example.edu');

-- The list is read once per request and the emails go out over the next minute
-- or so: someone who stops being due in between is refused at the claim.
select pg_temp.expect('someone who applied after the list was read isn''t claimed',
  pg_temp.claim(:'ev', 'returning@example.edu'), 'not_due');
select pg_temp.expect('nor someone who had an application all along', pg_temp.claim(:'ev', 'submitted@example.edu'), 'not_due');
select pg_temp.expect('nor a mentor matched by address', pg_temp.claim(:'ev', 'mentor@example.edu'), 'not_due');
select pg_temp.expect('nor an organizer', pg_temp.claim(:'ev', 'org@example.edu'), 'not_due');
select pg_temp.expect('nor an unconfirmed account', pg_temp.claim(:'ev', 'unconfirmed@example.edu'), 'not_due');
select pg_temp.expect('nor an account that doesn''t exist',
  pg_temp.val_as(null, 'service_role', format('select claim_apply_reminder(%L, %L)', :'ev', '77777777-0000-0000-0000-0000000009ff')), 'not_due');
select pg_temp.expect('none of those left a claim behind',
  (select count(*)::text from email_log where event_id = :'ev' and status = 'sending'), '0');
select pg_temp.expect('an organizer can''t claim',
  pg_temp.val_as(:org, 'authenticated', format('select claim_apply_reminder(%L, %L)', :'ev', pg_temp.id_of('otheronly@example.edu'))), '42501: %');
select pg_temp.expect('anon can''t claim',
  pg_temp.val_as(null, 'anon', format('select claim_apply_reminder(%L, %L)', :'ev', pg_temp.id_of('otheronly@example.edu'))), '42501: %');
-- Made an organizer between the list and the claim.
insert into public.event_roles (event_id, user_id, role) values (:'ev', pg_temp.id_of('otheronly@example.edu'), 'organizer');
select pg_temp.expect('made an organizer after the list was read: not claimed', pg_temp.claim(:'ev', 'otheronly@example.edu'), 'not_due');
delete from public.event_roles where user_id = pg_temp.id_of('otheronly@example.edu');
select pg_temp.expect('still one person left', pg_temp.due(:'ev'), 'otheronly@example.edu');

-- The late round (migration *_late_applications.sql) has its own key: the first reminder,
-- sent in December under reminder:<event>:<user>, neither stops it nor counts towards it.
insert into email_log (event_id, kind, dedupe_key, status, claimed_at)
values (:'ev', 'reminder', 'reminder:' || :'ev' || ':' || pg_temp.id_of('otheronly@example.edu'), 'sent', now() - interval '7 days');
select pg_temp.expect('someone who had the first reminder is still due the late one', pg_temp.due(:'ev'), 'otheronly@example.edu');
select pg_temp.expect('and the first reminder isn''t counted as this one', pg_temp.counts(:org, :'ev'), '1/2/true');
delete from email_log where dedupe_key = 'reminder:' || :'ev' || ':' || pg_temp.id_of('otheronly@example.edu');


-- 5. The daily limit and closed applications -------------------------------------------

insert into email_log (event_id, kind, dedupe_key, status, claimed_at)
select :'other', 'blast', 'filler:' || n, 'sent', now() - interval '1 hour' from generate_series(1, 1800) n;
select pg_temp.expect('at the daily limit a reminder waits', pg_temp.claim(:'other', 'plain@example.edu'), 'quota');
select pg_temp.expect('and they stay due',
  (select (pg_temp.due(:'other') like '%plain@example.edu%')::text), 'true');
delete from email_log where dedupe_key like 'filler:%';

update public.events set applications_open = false where id = :'other';
select pg_temp.expect('applications closed: nobody is due', pg_temp.due(:'other'), 'nobody');
select pg_temp.expect('and a claim for someone listed before they closed is refused', pg_temp.claim(:'other', 'plain@example.edu'), 'not_due');
select pg_temp.expect('and the console is told so', pg_temp.counts(:otherorg, :'other'), '0/0/false');

select pg_temp.expect('an event that doesn''t exist has nobody due',
  pg_temp.due('00000000-0000-0000-0000-00000000a7ff'), 'nobody');
select pg_temp.expect('other kinds are still refused',
  pg_temp.val_as(null, 'service_role', format($q$select claim_email(%L, 'spam', 'spam:x', null)$q$, :'ev')), '23514: %');

-- A test copy only ever goes to an organizer of the event -----------------------

select pg_temp.expect('a test copy can go to an organizer of the event, whatever the capitals',
  pg_temp.val_as(null, 'service_role', format($q$select email from apply_reminder_test_recipient(%L, ' ORG@example.edu ')$q$, :'ev')), 'org@example.edu');
select pg_temp.expect('not to another event''s organizer',
  pg_temp.val_as(null, 'service_role', format($q$select count(*) from apply_reminder_test_recipient(%L, 'otherorg@example.edu')$q$, :'ev')), '0');
select pg_temp.expect('not to an applicant or anyone else',
  pg_temp.val_as(null, 'service_role', format($q$select count(*) from apply_reminder_test_recipient(%L, 'plain@example.edu')$q$, :'ev')), '0');
select pg_temp.expect('an organizer can''t call it themselves',
  pg_temp.val_as(:org, 'authenticated', format($q$select count(*) from apply_reminder_test_recipient(%L, 'org@example.edu')$q$, :'ev')), '42501: %');
select pg_temp.expect('a test copy is logged as its own kind',
  pg_temp.val_as(null, 'service_role', format($q$select claim_email(%L, 'reminder_test', 'reminder-test:x', null)$q$, :'ev')), 'claimed');
select pg_temp.expect('and doesn''t count as anyone''s reminder',
  (select count(*)::text from public.email_log where kind = 'reminder' and dedupe_key = 'reminder-test:x'), '0');


-- Asked about one person, as claim_apply_reminder does (migration *_apply_reminder_fast.sql) --

update public.events set applications_open = true where id = :'other';
select pg_temp.expect('one person: listed when due',
  pg_temp.val_as(null, 'service_role', format($q$select coalesce(string_agg(email, ' '), 'nobody') from apply_reminder_due(%L, null, %L)$q$,
    :'other', pg_temp.id_of('named@example.edu'))), 'named@example.edu');
select pg_temp.expect('one person: not listed when they applied',
  pg_temp.val_as(null, 'service_role', format($q$select coalesce(string_agg(email, ' '), 'nobody') from apply_reminder_due(%L, null, %L)$q$,
    :'other', pg_temp.id_of('otheronly@example.edu'))), 'nobody');
select pg_temp.expect('one person: the answer is the same as being on the whole list, for every account',
  (select count(*)::text from auth.users u
    where exists (select 1 from public.apply_reminder_due(:'other', null) d where d.user_id = u.id)
          is distinct from exists (select 1 from public.apply_reminder_due(:'other', null, u.id))), '0');
select pg_temp.expect('a claim with no person is refused',
  pg_temp.val_as(null, 'service_role', format('select claim_apply_reminder(%L, null, null)', :'other')), 'not_due');
select pg_temp.expect('there is one apply_reminder_due, so a call by name can only mean it',
  (select count(*)::text from pg_proc where pronamespace = 'public'::regnamespace and proname = 'apply_reminder_due'), '1');
select pg_temp.expect('organizers still can''t list who is due',
  pg_temp.val_as(:otherorg, 'authenticated', format($q$select count(*) from apply_reminder_due(%L, null, null)$q$, :'other')), '42501: %');

-- The list is worked out fast enough to ask once per person: 3,000 accounts and 2,200 applications.
insert into auth.users (id, email, email_confirmed_at, created_at, last_sign_in_at)
select ('88888888-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'bulk' || n || '@example.edu', now(), '2026-11-03', '2026-11-03'
  from generate_series(1, 3000) n;
insert into public.profiles (id, email) select id, email from auth.users where email like 'bulk%@example.edu';
insert into public.applications (event_id, user_id, applicant_type, status, first_name, email, submitted_at)
select :'other', u.id, 'hacker', 'submitted', 'Bulk', u.email, now()
  from auth.users u where u.email like 'bulk%@example.edu' and right(u.id::text, 4)::int <= 2200;
analyze;
do $$
declare
  v_at timestamptz := clock_timestamp();
  v_n  integer;
  v_ms numeric;
begin
  select count(*) into v_n from public.apply_reminder_due('00000000-0000-0000-0000-00000000a702', null);
  v_ms := extract(epoch from clock_timestamp() - v_at) * 1000;
  if v_n < 800 then raise exception 'FAIL  the 800 accounts with no application are due: got %', v_n; end if;
  -- It took about 2,100 ms before; about 15 ms now. One second leaves room for a slow machine.
  if v_ms > 1000 then raise exception 'FAIL  the whole list took % ms', round(v_ms); end if;
  raise notice 'PASS  800 of 3,000 accounts are due, worked out in under a second';
end $$;
