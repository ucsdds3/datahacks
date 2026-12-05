-- Withdrawing and restoring applications, organizer edits and the identity
-- guard (migration *_withdraw_and_edit.sql). Run with supabase/tests/run.sh.
\set ON_ERROR_STOP on

-- Runs one statement as a request with this user and API role: 'ok' or 'SQLSTATE: message'.
create function pg_temp.as_req(p_sub uuid, p_role text, p_sql text) returns text language plpgsql as $$
declare v text := 'ok';
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', p_role)::text, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- Same, returning the statement's single value as text.
create function pg_temp.val_as(p_sub uuid, p_role text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', p_role)::text, true);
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
\set other '00000000-0000-0000-0000-00000000f002'
\set org '''55555555-0000-0000-0000-000000000001'''
\set orgother '''55555555-0000-0000-0000-000000000002'''
\set acc '''55555555-0000-0000-0000-000000000003'''
\set chk '''55555555-0000-0000-0000-000000000004'''
\set sub '''55555555-0000-0000-0000-000000000005'''
\set drf '''55555555-0000-0000-0000-000000000006'''
\set victim '''55555555-0000-0000-0000-000000000007'''
\set newbie '''55555555-0000-0000-0000-000000000008'''

insert into public.events (id, name, code, applications_open) values
  (:'ev', 'Withdraw Test', 'WDT', true),
  (:'other', 'Other', 'WDO', true);
insert into auth.users (id, email, email_confirmed_at) values
  (:org, 'org@example.com', now()),
  (:orgother, 'orgother@example.com', now()),
  (:acc, 'acc@example.com', now()),
  (:chk, 'chk@example.com', now()),
  (:sub, 'sub@example.com', now()),
  (:drf, 'drf@example.com', now()),
  (:victim, 'victim@example.com', now()),
  (:newbie, 'newbie@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.event_roles (event_id, user_id, role) values
  (:'ev', :org, 'organizer'), (:'other', :orgother, 'organizer');

-- Three submitted hackers, a draft, and a mentor application nobody has claimed yet.
insert into public.applications (user_id, event_id, applicant_type, status, first_name, email, phone) values
  (:acc, :'ev', 'hacker', 'submitted', 'Acc', 'acc@example.com', '(858) 555-0101'),
  (:chk, :'ev', 'hacker', 'submitted', 'Chk', 'chk@example.com', '(858) 555-0102'),
  (:sub, :'ev', 'hacker', 'submitted', 'Sub', 'sub@example.com', '(858) 555-0103'),
  (:drf, :'ev', 'hacker', 'draft', 'Drf', 'drf@example.com', null);
insert into public.applications (user_id, event_id, applicant_type, status, first_name, email, organization, role_title,
                                 linkedin_url, ucsd_affiliation, acknowledged_onsite_mentoring)
values (null, :'ev', 'mentor', 'submitted', 'Men', 'mentor@example.com', 'Org', 'Engineer', 'https://linkedin.com/in/example', 'none', true);

create function pg_temp.app(p_user uuid) returns uuid language sql as $$
  select id from public.applications where user_id = p_user $$;
create function pg_temp.mentor() returns uuid language sql as $$
  select id from public.applications where email = 'mentor@example.com' $$;

-- Accept two of them the usual way, and check one in.
select pg_temp.expect('organizer accepts two hackers',
  pg_temp.as_req(:org, 'authenticated', format($q$select stage_decisions(%L, array[%L, %L]::uuid[], 'accepted')$q$, :'ev', pg_temp.app(:acc), pg_temp.app(:chk))), 'ok');
select pg_temp.expect('and releases them',
  pg_temp.val_as(:org, 'authenticated', format($q$select count(*)::text from release_decisions(%L)$q$, :'ev')), '2');
update public.attendees set checked_in_at = now() where application_id = pg_temp.app(:chk);
select pg_temp.expect('both have the hacker role and a check-in code',
  (select count(*)::text from event_roles where event_id = :'ev' and role = 'hacker') || '/' || (select count(*)::text from attendees where event_id = :'ev'), '2/2');

-- MLH goes on after Sub applied, so Sub never agreed to it.
update public.events set mlh_required = true where id = :'ev';


-- 1. Who can withdraw ---------------------------------------------------------

select pg_temp.expect('anon can''t call it',
  pg_temp.as_req(null, 'anon', format($q$select withdraw_application(%L, %L)$q$, :'ev', pg_temp.app(:acc))), '42501: %');
select pg_temp.expect('an applicant can''t',
  pg_temp.as_req(:acc, 'authenticated', format($q$select withdraw_application(%L, %L)$q$, :'ev', pg_temp.app(:acc))), 'P0001: Not authorized');
select pg_temp.expect('an organizer of another event can''t',
  pg_temp.as_req(:orgother, 'authenticated', format($q$select withdraw_application(%L, %L)$q$, :'ev', pg_temp.app(:acc))), 'P0001: Not authorized');
select pg_temp.expect('nor by naming their own event',
  pg_temp.as_req(:orgother, 'authenticated', format($q$select withdraw_application(%L, %L)$q$, :'other', pg_temp.app(:acc))), 'P0002: That application isn''t at this event.');
select pg_temp.expect('still accepted', (select status from applications where user_id = :acc), 'accepted');


-- 2. Withdrawing an accepted hacker ---------------------------------------------

select pg_temp.expect('organizer withdraws an acceptance, with a reason',
  pg_temp.val_as(:org, 'authenticated', format($q$select withdraw_application(%L, %L, E'Asked to withdraw\nby email') ->> 'already'$q$, :'ev', pg_temp.app(:acc))), 'false');
select pg_temp.expect('withdrawn, remembering accepted, who and why (one line)',
  (select status || '/' || withdrawn_from_status || '/' || withdrawn_by || '/' || withdraw_reason || '/' || (withdrawn_at is not null)::text
     from applications where user_id = :acc),
  'withdrawn/accepted/55555555-0000-0000-0000-000000000001/Asked to withdraw by email/true');
select pg_temp.expect('their hacker role is gone', (select count(*)::text from event_roles where user_id = :acc), '0');
select pg_temp.expect('their check-in code is gone', (select count(*)::text from attendees where application_id = pg_temp.app(:acc)), '0');
select pg_temp.expect('the decision is kept', (select decision from applications where user_id = :acc), 'accepted');
select pg_temp.expect('withdrawing again changes nothing',
  pg_temp.val_as(:org, 'authenticated', format($q$select withdraw_application(%L, %L, 'Other reason') ->> 'already'$q$, :'ev', pg_temp.app(:acc))), 'true');
select pg_temp.expect('first reason kept', (select withdraw_reason from applications where user_id = :acc), 'Asked to withdraw by email');
select pg_temp.expect('a reason over 500 characters is refused',
  pg_temp.as_req(:org, 'authenticated', format($q$select withdraw_application(%L, %L, repeat('x', 501))$q$, :'ev', pg_temp.app(:chk))), '22023: %');

-- Checked in already: the role goes, the roster row stays (as when a decision changes).
select pg_temp.expect('organizer withdraws someone who checked in',
  pg_temp.as_req(:org, 'authenticated', format($q$select withdraw_application(%L, %L)$q$, :'ev', pg_temp.app(:chk))), 'ok');
select pg_temp.expect('role gone, roster row kept',
  (select count(*)::text from event_roles where user_id = :chk) || '/' || (select count(*)::text from attendees where application_id = pg_temp.app(:chk)), '0/1');


-- 3. Withdrawn applications get no decision ---------------------------------------

select pg_temp.expect('organizer stages an acceptance for Sub',
  pg_temp.as_req(:org, 'authenticated', format($q$select stage_decisions(%L, array[%L]::uuid[], 'accepted')$q$, :'ev', pg_temp.app(:sub))), 'ok');
select pg_temp.expect('then withdraws Sub',
  pg_temp.as_req(:org, 'authenticated', format($q$select withdraw_application(%L, %L)$q$, :'ev', pg_temp.app(:sub))), 'ok');
select pg_temp.expect('staging a withdrawn application comes back in "withdrawn"',
  pg_temp.val_as(:org, 'authenticated', format($q$select (r -> 'withdrawn' ->> 0) || '/' || jsonb_array_length(r -> 'updated') from stage_decisions(%L, array[%L]::uuid[], 'rejected') r$q$, :'ev', pg_temp.app(:sub))),
  (select id::text || '/0' from applications where user_id = :sub));
select pg_temp.expect('clearing it too',
  pg_temp.val_as(:org, 'authenticated', format($q$select jsonb_array_length(stage_decisions(%L, array[%L]::uuid[], null) -> 'withdrawn')::text$q$, :'ev', pg_temp.app(:sub))), '1');
select pg_temp.expect('its staged decision is unchanged', (select decision from applications where user_id = :sub), 'accepted');
select pg_temp.expect('releasing everything skips withdrawn applications',
  pg_temp.val_as(:org, 'authenticated', format($q$select count(*)::text from release_decisions(%L)$q$, :'ev')), '0');
select pg_temp.expect('releasing it by id too',
  pg_temp.val_as(:org, 'authenticated', format($q$select count(*)::text from release_decisions(%L, array[%L]::uuid[], array[1])$q$, :'ev', pg_temp.app(:sub))), '0');
select pg_temp.expect('still withdrawn, nothing released',
  (select status || '/' || coalesce(decision_released_at::text, 'null') from applications where user_id = :sub), 'withdrawn/null');


-- 4. What the applicant sees -------------------------------------------------------

select pg_temp.expect('applicant reads their status and when',
  pg_temp.val_as(:acc, 'authenticated', format($q$select status || '/' || (withdrawn_at is not null)::text from applications where user_id = %L$q$, :acc)), 'withdrawn/true');
select pg_temp.expect('but not the reason',
  pg_temp.as_req(:acc, 'authenticated', format($q$select withdraw_reason from applications where user_id = %L$q$, :acc)), '42501: %');
select pg_temp.expect('or who withdrew it',
  pg_temp.as_req(:acc, 'authenticated', format($q$select withdrawn_by, withdrawn_from_status from applications where user_id = %L$q$, :acc)), '42501: %');
select pg_temp.expect('or who edited it',
  pg_temp.as_req(:acc, 'authenticated', format($q$select edited_by from applications where user_id = %L$q$, :acc)), '42501: %');
select pg_temp.expect('applicant can''t change a withdrawn application',
  pg_temp.val_as(:acc, 'authenticated', format($q$with u as (update applications set status = 'submitted' where user_id = %L returning 1) select count(*)::text from u$q$, :acc)), '0');
select pg_temp.expect('applicant can''t mark their own draft withdrawn or edited',
  pg_temp.as_req(:drf, 'authenticated', format($q$update applications set withdrawn_at = now(), withdraw_reason = 'x', edited_at = now() where user_id = %L$q$, :drf)), 'ok');
select pg_temp.expect('draft unchanged',
  (select status || '/' || coalesce(withdrawn_at::text, 'null') || '/' || coalesce(edited_at::text, 'null') from applications where user_id = :drf), 'draft/null/null');
select pg_temp.expect('nor apply with them set',
  pg_temp.as_req(:newbie, 'authenticated', format($q$insert into applications (user_id, event_id, applicant_type, status, withdrawn_at, withdrawn_from_status, edited_at)
    values (%L, %L, 'hacker', 'draft', now(), 'submitted', now())$q$, :newbie, :'ev')), 'ok');
select pg_temp.expect('their columns are cleared',
  (select coalesce(withdrawn_at::text, 'null') || '/' || coalesce(withdrawn_from_status, 'null') || '/' || coalesce(edited_at::text, 'null') from applications where user_id = :newbie), 'null/null/null');
select pg_temp.expect('withdrawn always has withdrawn_at (even from the SQL editor)',
  pg_temp.as_req(null, 'service_role', format($q$update applications set status = 'withdrawn' where user_id = %L$q$, :drf)), '23514: %application_withdrawn_check%');


-- 5. Restoring -----------------------------------------------------------------------

select pg_temp.expect('an applicant can''t restore',
  pg_temp.as_req(:acc, 'authenticated', format($q$select restore_application(%L, %L)$q$, :'ev', pg_temp.app(:acc))), 'P0001: Not authorized');
select pg_temp.expect('organizer restores the acceptance',
  pg_temp.val_as(:org, 'authenticated', format($q$select restore_application(%L, %L) ->> 'status'$q$, :'ev', pg_temp.app(:acc))), 'accepted');
select pg_temp.expect('withdrawal cleared',
  (select coalesce(withdrawn_at::text, 'null') || '/' || coalesce(withdrawn_by::text, 'null') || '/' || coalesce(withdraw_reason, 'null') || '/' || coalesce(withdrawn_from_status, 'null')
     from applications where user_id = :acc), 'null/null/null/null');
select pg_temp.expect('the hacker role is back', (select string_agg(role::text, ',') from event_roles where user_id = :acc), 'hacker');
select pg_temp.expect('with a check-in code again', (select code from attendees where application_id = pg_temp.app(:acc)), 'WDT-H%');
select pg_temp.expect('restoring one that isn''t withdrawn changes nothing',
  pg_temp.val_as(:org, 'authenticated', format($q$select restore_application(%L, %L) ->> 'already'$q$, :'ev', pg_temp.app(:acc))), 'true');
-- Sub applied before MLH was on: a restore isn't a new submission, so it doesn't need MLH's checkboxes.
select pg_temp.expect('restoring a submission from before MLH',
  pg_temp.val_as(:org, 'authenticated', format($q$select restore_application(%L, %L) ->> 'status'$q$, :'ev', pg_temp.app(:sub))), 'submitted');
select pg_temp.expect('its staged decision is back on the list, and releases',
  pg_temp.val_as(:org, 'authenticated', format($q$select string_agg(status, ',') from release_decisions(%L, array[%L]::uuid[], array[1])$q$, :'ev', pg_temp.app(:sub))), 'accepted');
select pg_temp.expect('an applicant submitting without MLH''s checkboxes is still refused',
  pg_temp.as_req(:drf, 'authenticated', format($q$update applications set status = 'submitted' where user_id = %L$q$, :drf)), '23514: %MLH%');


-- 6. Organizer edits ------------------------------------------------------------------

select pg_temp.expect('organizer edits the details',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set first_name = 'Ace', phone = '+442079460958', shirt_size = 'M',
    dietary_restrictions = 'Vegan', emergency_contact_name = 'Kin', emergency_contact_phone = '(858) 555-0109' where user_id = %L$q$, :acc)), 'ok');
select pg_temp.expect('saved, with who and when',
  (select first_name || '/' || phone || '/' || shirt_size || '/' || dietary_restrictions || '/' || edited_by || '/' || (edited_at is not null)::text
     from applications where user_id = :acc),
  'Ace/+442079460958/M/Vegan/55555555-0000-0000-0000-000000000001/true');
select pg_temp.expect('the roster name follows', (select name from attendees where application_id = pg_temp.app(:acc)), 'Ace');
select pg_temp.expect('the database still checks the format',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set phone = 'call me' where user_id = %L$q$, :acc)), '23514: %application_phone_check%');
select pg_temp.expect('organizer can''t change the email',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set email = 'other@example.com' where user_id = %L$q$, :acc)), '42501: %');
select pg_temp.expect('or the account',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set user_id = %L where user_id = %L$q$, :victim, :acc)), '42501: %');
select pg_temp.expect('or the resume',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set resume_path = 'someone/else.pdf' where user_id = %L$q$, :acc)), '42501: %');
select pg_temp.expect('or the event',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set event_id = %L where user_id = %L$q$, :'other', :acc)), '23514: %');
select pg_temp.expect('or the status',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set status = 'rejected' where user_id = %L$q$, :drf)), '42501: %');
select pg_temp.expect('or the decision',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set decision = 'rejected' where user_id = %L$q$, :acc)), '42501: %');
select pg_temp.expect('or when it was released, emailed or submitted',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set decision_emailed_at = null, decision_released_at = now(), submitted_at = now() where user_id = %L$q$, :acc)), '42501: %');
select pg_temp.expect('setting who edited or withdrew does nothing',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set edited_by = %L, withdrawn_by = %L where user_id = %L$q$, :orgother, :orgother, :acc)), 'ok');
select pg_temp.expect('still the organizer who edited it', (select edited_by::text || '/' || coalesce(withdrawn_by::text, 'null') from applications where user_id = :acc),
  '55555555-0000-0000-0000-000000000001/null');
select pg_temp.expect('the Day-of page''s offer stamp still works',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set waitlist_offer_emailed_at = now() where user_id = %L$q$, :sub)), 'ok');
select pg_temp.expect('and doesn''t count as an edit', (select coalesce(edited_at::text, 'null') from applications where user_id = :sub), 'null');
select pg_temp.expect('an applicant editing their draft isn''t an organizer edit',
  pg_temp.as_req(:drf, 'authenticated', format($q$update applications set first_name = 'Dee' where user_id = %L$q$, :drf)), 'ok');
select pg_temp.expect('no edit stamp', (select first_name || '/' || coalesce(edited_at::text, 'null') from applications where user_id = :drf), 'Dee/null');
select pg_temp.expect('an applicant can''t move their draft to another account',
  pg_temp.as_req(:drf, 'authenticated', format($q$update applications set user_id = %L where user_id = %L$q$, :victim, :drf)), '42501: %');
select pg_temp.expect('the service role can still fix an email',
  pg_temp.as_req(null, 'service_role', format($q$update applications set email = 'acc.work@example.com' where user_id = %L$q$, :acc)), 'ok');

-- The security review's case: point an unclaimed application at someone's address, then accept it.
select pg_temp.expect('organizer can''t point an unclaimed application at another person''s email',
  pg_temp.as_req(:org, 'authenticated', format($q$update applications set email = 'victim@example.com' where id = %L$q$, pg_temp.mentor())), '42501: %');
select pg_temp.expect('accepting it',
  pg_temp.as_req(:org, 'authenticated', format($q$select stage_decisions(%L, array[%L]::uuid[], 'accepted')$q$, :'ev', pg_temp.mentor())), 'ok');
select pg_temp.expect('and releasing it',
  pg_temp.val_as(:org, 'authenticated', format($q$select string_agg(status, ',') from release_decisions(%L, array[%L]::uuid[])$q$, :'ev', pg_temp.mentor())), 'accepted');
select pg_temp.expect('links nobody', (select coalesce(user_id::text, 'null') || '/' || email from applications where id = pg_temp.mentor()), 'null/mentor@example.com');
select pg_temp.expect('and gives the victim no role', (select count(*)::text from event_roles where user_id = :victim), '0');


-- 7. The organizers' read -------------------------------------------------------------

select pg_temp.expect('organizer sees who withdrew Chk, from what',
  pg_temp.val_as(:org, 'authenticated', format($q$select x ->> 'withdrawn_by' || '/' || (x ->> 'withdrawn_from_status') || '/' || coalesce(x ->> 'withdraw_reason', 'none')
    from jsonb_array_elements(withdrawals_and_edits(%L)) x where x ->> 'id' = %L$q$, :'ev', pg_temp.app(:chk))), 'org@example.com/accepted/none');
select pg_temp.expect('and who edited Acc',
  pg_temp.val_as(:org, 'authenticated', format($q$select x ->> 'edited_by' || '/' || (x ->> 'withdrawn_at' is null)::text
    from jsonb_array_elements(withdrawals_and_edits(%L)) x where x ->> 'id' = %L$q$, :'ev', pg_temp.app(:acc))), 'org@example.com/true');
select pg_temp.expect('only applications with either',
  pg_temp.val_as(:org, 'authenticated', format($q$select jsonb_array_length(withdrawals_and_edits(%L))::text$q$, :'ev')), '2');
select pg_temp.expect('an applicant can''t read it',
  pg_temp.as_req(:acc, 'authenticated', format($q$select withdrawals_and_edits(%L)$q$, :'ev')), 'P0001: Not authorized');
select pg_temp.expect('nor an organizer of another event',
  pg_temp.as_req(:orgother, 'authenticated', format($q$select withdrawals_and_edits(%L)$q$, :'ev')), 'P0001: Not authorized');
select pg_temp.expect('the new functions are security definer with a fixed search_path',
  (select string_agg(proname || '=' || prosecdef::text || ':' || coalesce(array_to_string(proconfig, ','), ''), ' ' order by proname) from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('withdraw_application', 'restore_application', 'withdrawals_and_edits')),
  'restore_application=true:search_path=public withdraw_application=true:search_path=public withdrawals_and_edits=true:search_path=public');
