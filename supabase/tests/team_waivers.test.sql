-- The team's waivers: organizers and volunteers (migration *_team_waivers.sql). Run with supabase/tests/run.sh.
-- Each check prints PASS or raises FAIL.
\set ON_ERROR_STOP on

insert into public.events (id, name, code, applications_open) values
  ('00000000-0000-0000-0000-0000000000b1', 'DataHacks 2027 Beta', 'DH27BETA', true),
  ('00000000-0000-0000-0000-0000000000d7', 'DataHacks 2027', 'DH27', true);
-- Olga and Omar organize the beta event; Otto organizes the other one. Hana is an
-- accepted hacker. Judy organizes the beta event and is also an accepted hacker
-- there, with the same email. Sam is an accepted hacker whose application email
-- is Omar's login email.
insert into auth.users (id, email, email_confirmed_at) values
  ('44444444-0000-0000-0000-000000000001', 'Olga@Example.com', now()),
  ('44444444-0000-0000-0000-000000000002', 'omar@example.com', now()),
  ('44444444-0000-0000-0000-000000000003', 'otto@example.com', now()),
  ('44444444-0000-0000-0000-000000000004', 'hana@example.com', now()),
  ('44444444-0000-0000-0000-000000000005', 'judy@example.com', now()),
  ('44444444-0000-0000-0000-000000000006', 'sam@example.com', now());
insert into public.profiles (id, email) select id, lower(email) from auth.users where email ilike '%@example.com';
insert into public.event_roles (event_id, user_id, role) values
  ('00000000-0000-0000-0000-0000000000b1', '44444444-0000-0000-0000-000000000001', 'organizer'),
  ('00000000-0000-0000-0000-0000000000b1', '44444444-0000-0000-0000-000000000002', 'organizer'),
  ('00000000-0000-0000-0000-0000000000b1', '44444444-0000-0000-0000-000000000005', 'organizer'),
  ('00000000-0000-0000-0000-0000000000d7', '44444444-0000-0000-0000-000000000003', 'organizer');
-- Invited to the beta event, hasn't signed in yet.
insert into public.organizer_invites (event_id, email) values ('00000000-0000-0000-0000-0000000000b1', 'ivy@example.com');

insert into applications (id, user_id, event_id, applicant_type, status, first_name, last_name, email) values
  ('bbbbbbbb-0000-0000-0000-000000000004', '44444444-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000000b1', 'hacker', 'submitted', 'Hana', 'Hacker', 'hana@example.com'),
  ('bbbbbbbb-0000-0000-0000-000000000005', '44444444-0000-0000-0000-000000000005', '00000000-0000-0000-0000-0000000000b1', 'hacker', 'submitted', 'Judy', 'Both', 'judy@example.com'),
  ('bbbbbbbb-0000-0000-0000-000000000006', '44444444-0000-0000-0000-000000000006', '00000000-0000-0000-0000-0000000000b1', 'hacker', 'submitted', 'Sam', 'Shared', 'omar@example.com');
update applications set status = 'accepted';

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

\set olga '''44444444-0000-0000-0000-000000000001'''
\set omar '''44444444-0000-0000-0000-000000000002'''
\set otto '''44444444-0000-0000-0000-000000000003'''
\set hana '''44444444-0000-0000-0000-000000000004'''
\set judy '''44444444-0000-0000-0000-000000000005'''
\set beta '00000000-0000-0000-0000-0000000000b1'
\set dh27 '00000000-0000-0000-0000-0000000000d7'
\set tok 'test-token-0123456789abcdef0123456789abcdef'

insert into waiver_inbox_keys (token_sha256, label) values (encode(sha256(convert_to(:'tok', 'UTF8')), 'hex'), 'test');

create function pg_temp.inbox(p_code text, p_email text) returns text language sql as $f$
  select pg_temp.q_as(null, 'anon', format($q$select record_waiver_from_inbox(%L, %L, %L, '2026-12-31T10:00:00-08:00', 'msg')::text$q$,
    'test-token-0123456789abcdef0123456789abcdef', p_code, p_email))
$f$;
create function pg_temp.mark(p_as uuid, p_event uuid, p_email text) returns text language sql as $f$
  select pg_temp.q_as(p_as, 'authenticated', format($q$select mark_team_waiver_seen(%L, %L, 'Saw the completion email')::text$q$, p_event, p_email))
$f$;


-- 1. Completion emails find organizers.
select pg_temp.expect('organizer by login email, any case', pg_temp.inbox('DH27BETA', ' OLGA@example.COM '), '{"status": "recorded"}');
select pg_temp.expect('row: inbox source, signed time, no recorder',
  (select source || ' ' || (signed_at = '2026-12-31 10:00-08')::text || ' ' || (recorded_by is null)::text from waivers where user_id = :olga),
  'docusign_inbox true true');
select pg_temp.expect('again: first signature stays', pg_temp.inbox('DH27BETA', 'olga@example.com'), '{"status": "already_on_file"}');
select pg_temp.expect('organizer of another event is not recorded here', pg_temp.inbox('DH27BETA', 'otto@example.com'), '{"status": "no_match"}');
select pg_temp.expect('an invite with no account is not recorded', pg_temp.inbox('DH27BETA', 'ivy@example.com'), '{"status": "no_match"}');
select pg_temp.expect('organizer who also applied and was accepted counts once', pg_temp.inbox('DH27BETA', 'judy@example.com'), '{"status": "recorded"}');
select pg_temp.expect('an organizer email another accepted person applied with is ambiguous', pg_temp.inbox('DH27BETA', 'omar@example.com'), '{"status": "ambiguous"}');
select pg_temp.expect('accepted hackers still recorded', pg_temp.inbox('DH27BETA', 'hana@example.com'), '{"status": "recorded"}');
select pg_temp.expect('the other event records its own organizer', pg_temp.inbox('DH27', 'otto@example.com'), '{"status": "recorded"}');
select pg_temp.expect('four waivers in all', (select count(*)::text from waivers), '4');


-- 2. The team list with waivers (organizers only so far).
select pg_temp.expect('an organizer sees the event''s organizers and invites, in order',
  pg_temp.q_as(:olga, 'authenticated', format($q$select string_agg(email || ':' || status || ':' || coalesce(source, '-'), ' ' order by email) from team_waivers(%L)$q$, :'beta')),
  'ivy@example.com:invited:- judy@example.com:active:docusign_inbox olga@example.com:active:docusign_inbox omar@example.com:active:-');
select pg_temp.expect('every organizer row says organizer',
  pg_temp.q_as(:olga, 'authenticated', format($q$select string_agg(distinct role, ',') from team_waivers(%L)$q$, :'beta')), 'organizer');
select pg_temp.expect('an accepted hacker cannot list them',
  pg_temp.q_as(:hana, 'authenticated', format($q$select count(*)::text from team_waivers(%L)$q$, :'beta')), '42501: Not authorized');
select pg_temp.expect('an organizer of another event cannot list them',
  pg_temp.q_as(:otto, 'authenticated', format($q$select count(*)::text from team_waivers(%L)$q$, :'beta')), '42501: Not authorized');
select pg_temp.expect('anon cannot list them',
  pg_temp.q_as(null, 'anon', format($q$select count(*)::text from team_waivers(%L)$q$, :'beta')), '42501: permission denied%');


-- 3. One organizer marks another.
select pg_temp.expect('a hacker cannot mark', pg_temp.mark(:hana, :'beta', 'omar@example.com'), '42501: Not authorized');
select pg_temp.expect('an organizer of another event cannot mark', pg_temp.mark(:otto, :'beta', 'omar@example.com'), '42501: Not authorized');
select pg_temp.expect('anon cannot mark',
  pg_temp.q_as(null, 'anon', format($q$select mark_team_waiver_seen(%L, 'omar@example.com')::text$q$, :'beta')), '42501: permission denied%');
select pg_temp.expect('nobody can mark their own', pg_temp.mark(:omar, :'beta', 'omar@example.com'), '{"status": "self"}');
select pg_temp.expect('an invite with no account', pg_temp.mark(:olga, :'beta', 'ivy@example.com'), '{"status": "invited"}');
select pg_temp.expect('not an organizer here', pg_temp.mark(:olga, :'beta', 'hana@example.com'), '{"status": "not_on_team"}');
select pg_temp.expect('an organizer of another event is not one here', pg_temp.mark(:olga, :'beta', 'otto@example.com'), '{"status": "not_on_team"}');
select pg_temp.expect('nothing written yet for Omar', (select count(*)::text from waivers where user_id = :omar), '0');
select pg_temp.expect('Olga marks Omar', pg_temp.mark(:olga, :'beta', ' Omar@Example.com '), '{"source": "manual", "status": "marked", "signed_at": %}');
select pg_temp.expect('row: manual, recorded by Olga, with the note',
  (select source || ' ' || (recorded_by = :olga)::text || ' ' || note from waivers where user_id = :omar), 'manual true Saw the completion email');
select pg_temp.expect('again: already on file', pg_temp.mark(:judy, :'beta', 'omar@example.com'), '{"source": "manual", "status": "already_on_file", "signed_at": %}');


-- 4. Reading waivers.
select pg_temp.expect('an organizer reads their own waiver',
  pg_temp.q_as(:omar, 'authenticated', format($q$select source from waivers where event_id = %L and user_id = %L$q$, :'beta', :omar)), 'manual');
select pg_temp.expect('a hacker still reads only their own',
  pg_temp.q_as(:hana, 'authenticated', $q$select count(*)::text from waivers$q$), '1');
select pg_temp.expect('nobody signed in can write waivers',
  pg_temp.q_as(:olga, 'authenticated', format($q$insert into waivers (event_id, user_id, signed_at, source) values (%L, %L, now(), 'manual') returning 'ok'$q$, :'dh27', :olga)), '42501: permission denied%');


-- 5. Volunteers: a list organizers keep. No console, no account needed.
create function pg_temp.add(p_as uuid, p_event uuid, p_email text, p_name text default null) returns text language sql as $f$
  select pg_temp.q_as(p_as, 'authenticated', format($q$select add_volunteer(%L, %L, %L)$q$, p_event, p_email, p_name))
$f$;
select pg_temp.expect('Olga adds a volunteer', pg_temp.add(:olga, :'beta', ' Vera@Example.com ', 'Vera Volunteer'), 'added');
select pg_temp.expect('stored lowercased, with who added them',
  (select email || ' ' || name || ' ' || (added_by = :olga)::text from event_volunteers where event_id = :'beta'), 'vera@example.com Vera Volunteer true');
select pg_temp.expect('adding again keeps one row and the name', pg_temp.add(:omar, :'beta', 'vera@example.com'), 'updated');
select pg_temp.expect('still one row, name kept', (select count(*)::text || ' ' || max(name) from event_volunteers), '1 Vera Volunteer');
select pg_temp.expect('an organizer is not added as a volunteer', pg_temp.add(:olga, :'beta', 'omar@example.com'), 'organizer');
select pg_temp.expect('nor an invited organizer', pg_temp.add(:olga, :'beta', 'IVY@example.com'), 'organizer');
select pg_temp.expect('not an email', pg_temp.add(:olga, :'beta', 'vera'), '22023: That isn''t an email address.');
select pg_temp.expect('a hacker cannot add volunteers', pg_temp.add(:hana, :'beta', 'x@example.com'), '42501: Not authorized');
select pg_temp.expect('an organizer of another event cannot add here', pg_temp.add(:otto, :'beta', 'x@example.com'), '42501: Not authorized');
select pg_temp.expect('anon cannot add',
  pg_temp.q_as(null, 'anon', format($q$select add_volunteer(%L, 'x@example.com')$q$, :'beta')), '42501: permission denied%');
select pg_temp.expect('nobody signed in reads the table directly',
  pg_temp.q_as(:olga, 'authenticated', $q$select count(*)::text from event_volunteers$q$), '42501: permission denied%');
select pg_temp.expect('nobody signed in writes it directly',
  pg_temp.q_as(:olga, 'authenticated', format($q$insert into event_volunteers (event_id, email) values (%L, 'z@example.com') returning 'ok'$q$, :'beta')), '42501: permission denied%');
select pg_temp.expect('being a volunteer grants no organizer role', (select count(*)::text from event_roles where event_id = :'beta' and role = 'organizer'), '3');

select pg_temp.expect('the team list shows the volunteer, unsigned',
  pg_temp.q_as(:olga, 'authenticated', format($q$select string_agg(role || ':' || coalesce(name, '-') || ':' || status || ':' || coalesce(source, '-'), ' ') from team_waivers(%L) where email = 'vera@example.com'$q$, :'beta')),
  'volunteer:Vera Volunteer:active:-');
select pg_temp.expect('organizers first, then volunteers',
  pg_temp.q_as(:olga, 'authenticated', format($q$select string_agg(role, ',') from (select role from team_waivers(%L)) t$q$, :'beta')),
  'organizer,organizer,organizer,organizer,volunteer');

-- Their completion email lands on their row.
select pg_temp.expect('a volunteer''s completion email is recorded', pg_temp.inbox('DH27BETA', 'VERA@example.com'), '{"status": "recorded"}');
select pg_temp.expect('row: inbox source, signed time, note',
  (select waiver_source || ' ' || (waiver_signed_at = '2026-12-31 10:00-08')::text || ' ' || waiver_note from event_volunteers where email = 'vera@example.com'),
  'docusign_inbox true msg');
select pg_temp.expect('again: already on file', pg_temp.inbox('DH27BETA', 'vera@example.com'), '{"status": "already_on_file"}');
select pg_temp.expect('a volunteer of one event is not one of another', pg_temp.inbox('DH27', 'vera@example.com'), '{"status": "no_match"}');
select pg_temp.expect('no account waiver written for a volunteer', (select count(*)::text from waivers), '5');
select pg_temp.expect('the team list shows it signed',
  pg_temp.q_as(:olga, 'authenticated', format($q$select status || ':' || source from team_waivers(%L) where email = 'vera@example.com'$q$, :'beta')),
  'active:docusign_inbox');

-- Marking a volunteer signed by hand.
select pg_temp.expect('Omar adds a second volunteer', pg_temp.add(:omar, :'beta', 'walt@example.com'), 'added');
select pg_temp.expect('Olga marks Walt', pg_temp.mark(:olga, :'beta', 'Walt@example.com'), '{"source": "manual", "status": "marked", "signed_at": %}');
select pg_temp.expect('row: manual, recorded by Olga, with the note',
  (select waiver_source || ' ' || (waiver_recorded_by = :olga)::text || ' ' || waiver_note from event_volunteers where email = 'walt@example.com'),
  'manual true Saw the completion email');
select pg_temp.expect('again: already on file', pg_temp.mark(:omar, :'beta', 'walt@example.com'), '{"source": "manual", "status": "already_on_file", "signed_at": %}');
select pg_temp.expect('a later completion email does not overwrite it', pg_temp.inbox('DH27BETA', 'walt@example.com'), '{"status": "already_on_file"}');
select pg_temp.expect('still manual', (select waiver_source from event_volunteers where email = 'walt@example.com'), 'manual');

-- A volunteer who is also an accepted hacker: one waiver, shown on the team list.
select pg_temp.expect('Hana volunteers too', pg_temp.add(:olga, :'beta', 'hana@example.com', 'Hana'), 'added');
select pg_temp.expect('her hacker waiver shows on the team list',
  pg_temp.q_as(:olga, 'authenticated', format($q$select source from team_waivers(%L) where email = 'hana@example.com'$q$, :'beta')), 'docusign_inbox');
select pg_temp.expect('her email still records on her account, once', pg_temp.inbox('DH27BETA', 'hana@example.com'), '{"status": "already_on_file"}');

-- Removing.
select pg_temp.expect('a hacker cannot remove volunteers',
  pg_temp.q_as(:hana, 'authenticated', format($q$select remove_volunteer(%L, 'walt@example.com')$q$, :'beta')), '42501: Not authorized');
select pg_temp.expect('Omar removes Walt',
  pg_temp.q_as(:omar, 'authenticated', format($q$select remove_volunteer(%L, ' WALT@example.com')$q$, :'beta')), 'removed');
select pg_temp.expect('removing again',
  pg_temp.q_as(:omar, 'authenticated', format($q$select remove_volunteer(%L, 'walt@example.com')$q$, :'beta')), 'not_found');
select pg_temp.expect('Walt is off the team: nothing to mark', pg_temp.mark(:olga, :'beta', 'walt@example.com'), '{"status": "not_on_team"}');
select pg_temp.expect('and his email no longer records', pg_temp.inbox('DH27BETA', 'walt@example.com'), '{"status": "no_match"}');
