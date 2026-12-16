-- Hardware checkout: teams formed on the portal, boards and sensor kits lent at the desk
-- (migration *_hardware_checkout.sql). Run with supabase/tests/run.sh.
\set ON_ERROR_STOP on

-- Runs one statement as a request with these JWT claims and API role.
-- Returns 'ok' or 'SQLSTATE: message'.
create function pg_temp.as_claims(p_claims jsonb, p_role text, p_sql text) returns text language plpgsql as $$
declare v text := 'ok';
begin
  perform set_config('request.jwt.claims', (p_claims || jsonb_build_object('role', p_role))::text, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function pg_temp.as_req(p_sub uuid, p_role text, p_sql text) returns text language sql as $$
  select pg_temp.as_claims(jsonb_build_object('sub', p_sub), p_role, p_sql) $$;
-- Same, returning the statement's single value as text.
create function pg_temp.val_claims(p_claims jsonb, p_role text, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  perform set_config('request.jwt.claims', (p_claims || jsonb_build_object('role', p_role))::text, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql into v;
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function pg_temp.val_as(p_sub uuid, p_role text, p_sql text) returns text language sql as $$
  select pg_temp.val_claims(jsonb_build_object('sub', p_sub), p_role, p_sql) $$;
create function pg_temp.expect(label text, got text, want text) returns void language plpgsql as $$
begin
  if got like want then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %: got [%], want [%]', label, got, want; end if;
end $$;

\set ev '00000000-0000-0000-0000-00000000aa01'
\set other '00000000-0000-0000-0000-00000000aa02'
\set org '''77777777-0000-0000-0000-000000000001'''
\set a '''77777777-0000-0000-0000-00000000000a'''
\set b '''77777777-0000-0000-0000-00000000000b'''
\set c '''77777777-0000-0000-0000-00000000000c'''
\set d '''77777777-0000-0000-0000-00000000000d'''
\set e '''77777777-0000-0000-0000-00000000000e'''
\set f '''77777777-0000-0000-0000-00000000000f'''
\set nobody '''77777777-0000-0000-0000-000000000099'''
\set orgother '''77777777-0000-0000-0000-000000000098'''

insert into public.events (id, name, code, applications_open) values (:'ev', 'Hardware Test', 'HWT', true), (:'other', 'Other', 'HWO', true);
insert into auth.users (id, email, email_confirmed_at) values
  (:org, 'org@example.com', now()), (:a, 'a@example.com', now()), (:b, 'b@example.com', now()), (:c, 'c@example.com', now()),
  (:d, 'd@example.com', now()), (:e, 'e@example.com', now()), (:f, 'f@example.com', now()), (:nobody, 'nobody@example.com', now()),
  (:orgother, 'orgother@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.event_roles (event_id, user_id, role) values (:'ev', :org, 'organizer'), (:'other', :orgother, 'organizer');
insert into public.attendees (event_id, user_id, code, name, email, roles) values
  (:'ev', :a, 'HW-A', 'Ana A', 'a@example.com', '{hacker}'), (:'ev', :b, 'HW-B', 'Ben B', 'B@Example.com', '{hacker}'),
  (:'ev', :c, 'HW-C', 'Cy C', 'c@example.com', '{hacker}'), (:'ev', :d, 'HW-D', 'Dee D', 'd@example.com', '{hacker}'),
  (:'ev', :e, 'HW-E', 'Eli E', 'e@example.com', '{hacker}'), (:'ev', :f, 'HW-F', 'Fay F', 'f@example.com', '{hacker}'),
  (:'ev', null, 'HW-M', 'Mentor M', 'm@example.com', '{mentor}');

create function pg_temp.team(p_user uuid) returns text language sql as $$
  select pg_temp.val_as(p_user, 'authenticated', format($q$select (select string_agg(m ->> 'name', ',' order by m ->> 'name') from jsonb_array_elements(t -> 'members') m) || '|' || coalesce(t -> 'sensor_kit' ->> 'item_number', '-') from my_team(%L) t$q$, '00000000-0000-0000-0000-00000000aa01')) $$;
create function pg_temp.add(p_user uuid, p_email text) returns text language sql as $$
  select pg_temp.as_req(p_user, 'authenticated', format('select add_teammate(%L, %L)', '00000000-0000-0000-0000-00000000aa01', p_email)) $$;
create function pg_temp.remove(p_user uuid, p_code text) returns text language sql as $$
  select pg_temp.as_req(p_user, 'authenticated', format('select remove_teammate(%L, (select id from attendees where code = %L))', '00000000-0000-0000-0000-00000000aa01', p_code)) $$;
-- remove_teammate reads attendees as the caller, who can't: look the id up first.
create or replace function pg_temp.remove(p_user uuid, p_code text) returns text language plpgsql as $$
declare v uuid;
begin
  select id into v from public.attendees where code = p_code;
  return pg_temp.as_req(p_user, 'authenticated', format('select remove_teammate(%L, %L)', '00000000-0000-0000-0000-00000000aa01', v));
end $$;
create function pg_temp.lend(p_code text, p_kind text, p_item text) returns text language sql as $$
  select pg_temp.val_as('77777777-0000-0000-0000-000000000001', 'authenticated', format($q$select hardware_check_out(%L, %L, %L, %L) ->> 'status'$q$, '00000000-0000-0000-0000-00000000aa01', p_code, p_kind, p_item)) $$;

-- Teams
select pg_temp.expect('alone to start', pg_temp.team(:a), 'Ana A|-');
select pg_temp.expect('someone not on the roster has no team page', pg_temp.val_as(:nobody, 'authenticated', format('select my_team(%L) ->> %L', :'ev', 'on_roster')), 'false');
select pg_temp.expect('someone not on the roster cannot add', pg_temp.add(:nobody, 'a@example.com'), 'P0001: Only accepted hackers%');
select pg_temp.expect('anon cannot call it', pg_temp.as_claims('{}', 'anon', format('select my_team(%L)', :'ev')), '42501:%');
select pg_temp.expect('an OAuth client cannot', pg_temp.as_claims(jsonb_build_object('sub', :a, 'client_id', 'x'), 'authenticated', format('select add_teammate(%L, %L)', :'ev', 'b@example.com')), 'P0001: Manage your team%');
select pg_temp.expect('unknown email', pg_temp.add(:a, 'zzz@example.com'), 'P0001: No accepted hacker has that email%');
select pg_temp.expect('a mentor is not a teammate', pg_temp.add(:a, 'm@example.com'), 'P0001: No accepted hacker has that email%');
select pg_temp.expect('yourself', pg_temp.add(:a, 'A@example.com '), 'P0001: That''s you%');
select pg_temp.expect('add by email, any case', pg_temp.add(:a, ' b@example.COM'), 'ok');
select pg_temp.expect('both see the team', pg_temp.team(:b), 'Ana A,Ben B|-');
select pg_temp.expect('adding again is fine', pg_temp.add(:b, 'a@example.com'), 'ok');
select pg_temp.expect('c and d team up', pg_temp.add(:c, 'd@example.com'), 'ok');
select pg_temp.expect('someone on another team cannot be taken', pg_temp.add(:a, 'c@example.com'), 'P0001: Cy C is already on another team%');
select pg_temp.expect('d leaves', pg_temp.remove(:d, 'HW-D'), 'ok');
select pg_temp.expect('c is alone again', pg_temp.team(:c), 'Cy C|-');
select pg_temp.expect('now c can be added (their solo team goes)', pg_temp.add(:a, 'c@example.com'), 'ok');
select pg_temp.expect('and d', pg_temp.add(:b, 'd@example.com'), 'ok');
select pg_temp.expect('four is the most', pg_temp.add(:a, 'e@example.com'), 'P0001: A team is at most 4 people.');
select pg_temp.expect('cannot remove someone on another team', pg_temp.remove(:e, 'HW-A'), 'P0001: They aren''t on your team.');
select pg_temp.expect('one team each', (select count(*)::text || '/' || count(distinct team_id)::text from hardware_team_members), '4/1');
select pg_temp.expect('tables are closed to the API', pg_temp.as_req(:a, 'authenticated', 'select * from hardware_team_members'), '42501:%');
select pg_temp.expect('loans too', pg_temp.as_req(:org, 'authenticated', 'select * from hardware_loans'), '42501:%');

-- The desk
select pg_temp.expect('hackers cannot use the desk', pg_temp.as_req(:a, 'authenticated', format('select hardware_person(%L, %L)', :'ev', 'HW-A')), 'P0001: Not authorized');
select pg_temp.expect('nor another event''s organizer', pg_temp.as_req(:orgother, 'authenticated', format('select hardware_check_out(%L, %L, %L, %L)', :'ev', 'HW-A', 'uno_q', '1')), 'P0001: Not authorized');
select pg_temp.expect('unknown code', pg_temp.lend('NOPE', 'uno_q', 'U-1'), 'not_on_roster');
select pg_temp.expect('a board out', pg_temp.lend(' hw-a ', 'uno_q', ' u-1 '), 'checked_out');
select pg_temp.expect('one board each', pg_temp.lend('HW-A', 'uno_q', 'U-2'), 'already_has');
select pg_temp.expect('a board is out once', pg_temp.lend('HW-B', 'uno_q', 'u-1'), 'item_out');
select pg_temp.expect('a teammate gets their own board', pg_temp.lend('HW-B', 'uno_q', 'U-2'), 'checked_out');
select pg_temp.expect('a kit for the team', pg_temp.lend('HW-B', 'sensor_kit', 'S-1'), 'checked_out');
select pg_temp.expect('every member sees it', pg_temp.team(:d), 'Ana A,Ben B,Cy C,Dee D|S-1');
select pg_temp.expect('one kit per team, whoever asks', pg_temp.lend('HW-C', 'sensor_kit', 'S-2'), 'team_has');
select pg_temp.expect('a solo hacker is a team of one', pg_temp.lend('HW-E', 'sensor_kit', 'S-2'), 'checked_out');
select pg_temp.expect('and cannot take a second', pg_temp.lend('HW-E', 'sensor_kit', 'S-3'), 'team_has');
select pg_temp.expect('a kit number is out once', pg_temp.lend('HW-F', 'sensor_kit', 's-2'), 'item_out');
select pg_temp.expect('someone whose team holds a kit cannot be moved', pg_temp.add(:f, 'e@example.com'), 'P0001: Eli E is already on another team%');
select pg_temp.expect('joining a team that has a kit is fine', pg_temp.remove(:a, 'HW-D'), 'ok');
select pg_temp.expect('(f joins)', pg_temp.add(:a, 'f@example.com'), 'ok');
select pg_temp.expect('so f cannot get a kit either', pg_temp.lend('HW-F', 'sensor_kit', 'S-3'), 'team_has');
select pg_temp.expect('whoever signed stays until it is back', pg_temp.remove(:a, 'HW-B'), 'P0001: They signed for the team''s sensor kit (S-1)%');
select pg_temp.expect('the solo holder cannot leave either', pg_temp.remove(:e, 'HW-E'), 'P0001: They signed for the team''s sensor kit (S-2)%');
select pg_temp.expect('counts', pg_temp.val_as(:org, 'authenticated', format($q$select (c -> 'uno_q' ->> 'out') || '/' || (c -> 'uno_q' ->> 'total') || ' ' || (c -> 'sensor_kit' ->> 'out') || '/' || (c -> 'sensor_kit' ->> 'total') from (select hardware_overview(%L) -> 'counts' c) x$q$, :'ev')), '2/125 2/50');
insert into public.hardware_stock (event_id, kind, total) values (:'ev', 'sensor_kit', 3);
select pg_temp.expect('stock rows override the defaults', pg_temp.val_as(:org, 'authenticated', format($q$select hardware_person(%L, 'HW-B') -> 'counts' -> 'sensor_kit' ->> 'total'$q$, :'ev')), '3');

-- Returns
select pg_temp.expect('the kit comes back', pg_temp.val_as(:org, 'authenticated', format($q$select hardware_return(%L, (hardware_person(%L, 'HW-A') -> 'team' -> 'sensor_kit' ->> 'loan_id')::uuid) ->> 'status'$q$, :'ev', :'ev')), 'returned');
select pg_temp.expect('the team has none', pg_temp.team(:a), 'Ana A,Ben B,Cy C,Fay F|-');
select pg_temp.expect('the same kit can go out again, to another team', pg_temp.lend('HW-D', 'sensor_kit', 'S-1'), 'checked_out');
select pg_temp.expect('and the first team can take a different one', pg_temp.lend('HW-C', 'sensor_kit', 'S-3'), 'checked_out');
select pg_temp.expect('now b can leave', pg_temp.remove(:b, 'HW-B'), 'ok');
select pg_temp.expect('the overview lists every loan', pg_temp.val_as(:org, 'authenticated', format($q$select jsonb_array_length(hardware_overview(%L) -> 'loans')::text$q$, :'ev')), '6');
select pg_temp.expect('with the team on a kit', pg_temp.val_as(:org, 'authenticated', format($q$select (select l -> 'team' from jsonb_array_elements(hardware_overview(%L) -> 'loans') l where l ->> 'item_number' = 'S-3')::text$q$, :'ev')), '["Ana A", "Cy C", "Fay F"]');
