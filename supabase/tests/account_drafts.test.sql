-- Application drafts on the applicant's account (migration *_account_drafts.sql):
-- only the owner can read or change one; another applicant, anon, an organizer
-- of the event and an OAuth client can't; submitting deletes it in the same
-- transaction and a failed submit keeps it; a closed event still refuses the
-- application. Run with supabase/tests/run.sh.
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
  select pg_temp.as_claims(case when p_sub is null then '{}'::jsonb else jsonb_build_object('sub', p_sub) end, p_role, p_sql) $$;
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
  select pg_temp.val_claims(case when p_sub is null then '{}'::jsonb else jsonb_build_object('sub', p_sub) end, p_role, p_sql) $$;
create function pg_temp.expect(label text, got text, want text) returns void language plpgsql as $$
begin
  if got like want then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %: got [%], want [%]', label, got, want; end if;
end $$;

\set ev '00000000-0000-0000-0000-00000000df01'
\set ev2 '00000000-0000-0000-0000-00000000df02'
\set closed '00000000-0000-0000-0000-00000000df03'
\set owner '''55555555-0000-0000-0000-000000000001'''
\set other '''55555555-0000-0000-0000-000000000002'''
\set org '''55555555-0000-0000-0000-000000000003'''
\set gone '''55555555-0000-0000-0000-000000000004'''

insert into public.events (id, name, code, applications_open) values
  (:'ev', 'Drafts Test', 'ADT', true),
  (:'ev2', 'Drafts Other', 'ADO', true),
  (:'closed', 'Drafts Closed', 'ADC', false);
insert into auth.users (id, email, email_confirmed_at) values
  (:owner, 'owner@example.com', now()),
  (:other, 'other@example.com', now()),
  (:org, 'org@example.com', now()),
  (:gone, 'gone@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.event_roles (event_id, user_id, role) values (:'ev', :org, 'organizer');

-- What the website sends (PostgREST upsert on the primary key).
create function pg_temp.save(p_user uuid, p_event uuid, p_form text, p_answers jsonb) returns text language sql as $$
  select format($q$insert into application_drafts (user_id, event_id, form, answers) values (%L, %L, %L, %L)
    on conflict (user_id, event_id, form) do update set answers = excluded.answers$q$, p_user, p_event, p_form, p_answers) $$;
create function pg_temp.drafts(p_user uuid) returns text language sql as $$
  select coalesce(string_agg(e.code || '/' || d.form, ',' order by e.code, d.form), 'none')
    from application_drafts d join events e on e.id = d.event_id where d.user_id = p_user $$;


-- 1. The owner ---------------------------------------------------------------

select pg_temp.expect('owner saves a hacker draft',
  pg_temp.as_req(:owner, 'authenticated', pg_temp.save(:owner, :'ev', 'hacker', '{"first_name": "Ada", "phone": "(858) 555-0101"}')), 'ok');
select pg_temp.expect('owner saves it again (upsert)',
  pg_temp.as_req(:owner, 'authenticated', pg_temp.save(:owner, :'ev', 'hacker', '{"first_name": "Ada", "essay_goal": "Ship it."}')), 'ok');
select pg_temp.expect('owner reads it back',
  pg_temp.val_as(:owner, 'authenticated', format($q$select answers ->> 'essay_goal' from application_drafts where user_id = %L and event_id = %L and form = 'hacker'$q$, :owner, :'ev')),
  'Ship it.');
select pg_temp.expect('owner saves a mentor/judge draft and one for another event',
  pg_temp.as_req(:owner, 'authenticated', pg_temp.save(:owner, :'ev', 'staff', '{"first_name": "Ada"}') || '; ' || pg_temp.save(:owner, :'ev2', 'hacker', '{"first_name": "Ada"}')), 'ok');
select pg_temp.expect('three drafts', pg_temp.drafts(:owner), 'ADO/hacker,ADT/hacker,ADT/staff');
select pg_temp.expect('updated_at is the server''s, whatever is sent',
  pg_temp.as_req(:owner, 'authenticated', format($q$update application_drafts set updated_at = '2000-01-01' where user_id = %L$q$, :owner)), 'ok');
select pg_temp.expect('not backdated', (select bool_and(updated_at > now() - interval '1 minute')::text from application_drafts where user_id = :owner), 'true');
select pg_temp.expect('owner can''t save a draft under another account',
  pg_temp.as_req(:owner, 'authenticated', pg_temp.save(:other, :'ev', 'hacker', '{"first_name": "Ada"}')), '42501: %');
select pg_temp.expect('owner can''t hand a draft to another account',
  pg_temp.as_req(:owner, 'authenticated', format($q$update application_drafts set user_id = %L where user_id = %L and form = 'staff'$q$, :other, :owner)), '42501: %');


-- 2. Nobody else ---------------------------------------------------------------

select pg_temp.expect('another applicant sees none of them',
  pg_temp.val_as(:other, 'authenticated', 'select count(*) from application_drafts'), '0');
select pg_temp.expect('another applicant''s update changes nothing',
  pg_temp.val_as(:other, 'authenticated', $q$with u as (update application_drafts set answers = '{"first_name": "Mallory"}' returning 1) select count(*) from u$q$), '0');
select pg_temp.expect('another applicant''s delete removes nothing',
  pg_temp.val_as(:other, 'authenticated', 'with d as (delete from application_drafts returning 1) select count(*) from d'), '0');
select pg_temp.expect('owner''s answers unchanged', (select answers ->> 'first_name' from application_drafts where user_id = :owner and event_id = :'ev' and form = 'hacker'), 'Ada');

select pg_temp.expect('anon can''t read drafts', pg_temp.as_req(null, 'anon', 'select count(*) from application_drafts'), '42501: %');
select pg_temp.expect('anon can''t save one',
  pg_temp.as_req(null, 'anon', pg_temp.save(:owner, :'ev', 'hacker', '{}')), '42501: %');
select pg_temp.expect('anon can''t delete one', pg_temp.as_req(null, 'anon', 'delete from application_drafts'), '42501: %');

select pg_temp.expect('an organizer of the event sees none of them',
  pg_temp.val_as(:org, 'authenticated', format('select count(*) from application_drafts where event_id = %L', :'ev')), '0');
select pg_temp.expect('an organizer can''t change one',
  pg_temp.val_as(:org, 'authenticated', $q$with u as (update application_drafts set answers = '{}' returning 1) select count(*) from u$q$), '0');
select pg_temp.expect('an organizer can''t delete one',
  pg_temp.val_as(:org, 'authenticated', 'with d as (delete from application_drafts returning 1) select count(*) from d'), '0');

select pg_temp.expect('the owner''s token from an OAuth client (MCP, AI apps) sees none',
  pg_temp.val_claims(jsonb_build_object('sub', :owner, 'client_id', 'some-ai-app'), 'authenticated', 'select count(*) from application_drafts'), '0');
select pg_temp.expect('nor saves one',
  pg_temp.as_claims(jsonb_build_object('sub', :owner, 'client_id', 'some-ai-app'), 'authenticated', pg_temp.save(:owner, :'ev', 'hacker', '{}')), '42501: %');

select pg_temp.expect('anon has no privilege on the table at all',
  (has_table_privilege('anon', 'public.application_drafts', 'select') or has_table_privilege('anon', 'public.application_drafts', 'insert')
   or has_table_privilege('anon', 'public.application_drafts', 'update') or has_table_privilege('anon', 'public.application_drafts', 'delete'))::text, 'false');
select pg_temp.expect('no policy names organizers',
  (select count(*)::text from pg_policies where tablename = 'application_drafts' and (coalesce(qual, '') || coalesce(with_check, '')) like '%is_event_staff%'), '0');
-- So a future function can't quietly read drafts: only the submit trigger (which deletes them) names the table.
select pg_temp.expect('no function touches drafts but the one that deletes them on submit',
  (select string_agg(proname, ',' order by proname) from pg_proc where prosrc ilike '%application_drafts%' and pronamespace <> pg_my_temp_schema()),
  'applications_clear_drafts');
select pg_temp.expect('not in the Realtime publication',
  (select count(*)::text from pg_publication_tables where tablename = 'application_drafts'), '0');


-- 3. What a draft can hold ----------------------------------------------------

select pg_temp.expect('answers over 64 KB are refused',
  pg_temp.as_req(:owner, 'authenticated', pg_temp.save(:owner, :'ev', 'hacker', jsonb_build_object('essay_goal', repeat('x', 70000)))), '23514: %application_drafts_answers_check%');
select pg_temp.expect('answers must be an object',
  pg_temp.as_req(:owner, 'authenticated', pg_temp.save(:owner, :'ev', 'hacker', '["Ada"]')), '23514: %application_drafts_answers_check%');
select pg_temp.expect('only the two forms',
  pg_temp.as_req(:owner, 'authenticated', pg_temp.save(:owner, :'ev', 'organizer', '{}')), '23514: %application_drafts_form_check%');
select pg_temp.expect('only real events',
  pg_temp.as_req(:owner, 'authenticated', pg_temp.save(:owner, gen_random_uuid(), 'hacker', '{}')), '23503: %');


-- 4. Closed events ------------------------------------------------------------

select pg_temp.expect('a draft for a closed event can be saved',
  pg_temp.as_req(:owner, 'authenticated', pg_temp.save(:owner, :'closed', 'hacker', '{"first_name": "Ada"}')), 'ok');
select pg_temp.expect('but the application is still refused',
  pg_temp.as_req(:owner, 'authenticated', format($q$insert into applications (user_id, event_id, applicant_type, status, first_name) values (%L, %L, 'hacker', 'submitted', 'Ada')$q$, :owner, :'closed')),
  '23514: Applications for Drafts Closed aren''t open right now.');
select pg_temp.expect('and the draft is kept', pg_temp.drafts(:owner), 'ADC/hacker,ADO/hacker,ADT/hacker,ADT/staff');


-- 5. Submitting ---------------------------------------------------------------

select pg_temp.expect('a submit the database refuses (bad phone)',
  pg_temp.as_req(:owner, 'authenticated', format($q$insert into applications (user_id, event_id, applicant_type, status, first_name, phone) values (%L, %L, 'hacker', 'submitted', 'Ada', 'call me')$q$, :owner, :'ev')),
  '23514: %');
select pg_temp.expect('keeps every draft', pg_temp.drafts(:owner), 'ADC/hacker,ADO/hacker,ADT/hacker,ADT/staff');
select pg_temp.expect('the application goes in',
  pg_temp.as_req(:owner, 'authenticated', format($q$insert into applications (user_id, event_id, applicant_type, status, first_name, phone) values (%L, %L, 'hacker', 'submitted', 'Ada', '(858) 555-0101')$q$, :owner, :'ev')), 'ok');
select pg_temp.expect('and takes both of that event''s drafts with it, no other event''s', pg_temp.drafts(:owner), 'ADC/hacker,ADO/hacker');
select pg_temp.expect('a second tab can''t save a new draft for it afterwards',
  pg_temp.as_req(:owner, 'authenticated', pg_temp.save(:owner, :'ev', 'hacker', '{"first_name": "Ada"}')), '23514: %already applied%');

-- An applications row saved as a draft (older API use), then submitted.
insert into application_drafts (user_id, event_id, form, answers) values (:other, :'ev', 'hacker', '{"first_name": "Bea"}');
select pg_temp.expect('another applicant saves an applications row as a draft',
  pg_temp.as_req(:other, 'authenticated', format($q$insert into applications (user_id, event_id, applicant_type, status, first_name) values (%L, %L, 'hacker', 'draft', 'Bea')$q$, :other, :'ev')), 'ok');
select pg_temp.expect('their account draft stays while it''s a draft', pg_temp.drafts(:other), 'ADT/hacker');
select pg_temp.expect('submitting that row',
  pg_temp.as_req(:other, 'authenticated', format($q$update applications set status = 'submitted' where user_id = %L$q$, :other)), 'ok');
select pg_temp.expect('deletes the account draft', pg_temp.drafts(:other), 'none');

-- Releasing decisions doesn't touch anyone else's drafts.
insert into application_drafts (user_id, event_id, form, answers) values (:org, :'ev2', 'staff', '{"first_name": "Org"}');
select pg_temp.expect('organizer stages a decision',
  pg_temp.as_req(:org, 'authenticated', format($q$select stage_decisions(%L, array[(select id from applications where user_id = %L)], 'accepted')$q$, :'ev', :owner)), 'ok');
select pg_temp.expect('and releases it',
  pg_temp.as_req(:org, 'authenticated', format('select release_decisions(%L)', :'ev')), 'ok');
select pg_temp.expect('released', (select status from applications where user_id = :owner), 'accepted');
select pg_temp.expect('drafts for other events are untouched', pg_temp.drafts(:owner) || ' ' || pg_temp.drafts(:org), 'ADC/hacker,ADO/hacker ADO/staff');


-- 6. Start over and deleted accounts -----------------------------------------

select pg_temp.expect('owner deletes their own draft (Start over)',
  pg_temp.val_as(:owner, 'authenticated', format($q$with d as (delete from application_drafts where user_id = %L and event_id = %L and form = 'hacker' returning 1) select count(*) from d$q$, :owner, :'ev2')), '1');
select pg_temp.expect('gone', pg_temp.drafts(:owner), 'ADC/hacker');

insert into application_drafts (user_id, event_id, form, answers) values (:gone, :'ev', 'hacker', '{"first_name": "Gil"}');
delete from auth.users where id = :gone;
select pg_temp.expect('a deleted account''s drafts go with it', pg_temp.drafts(:gone), 'none');
