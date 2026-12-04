-- Applicants' phone numbers from abroad (migration *_international_phones.sql).
-- Run with supabase/tests/run.sh.
\set ON_ERROR_STOP on

create function pg_temp.expect(label text, got text, want text) returns void language plpgsql as $$
begin
  if got like want then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %: got [%], want [%]', label, got, want; end if;
end $$;
-- Sets the test row's phone, returning 'ok' or the error.
create function pg_temp.set_phone(p_val text) returns text language plpgsql as $$
declare v text := 'ok';
begin
  begin
    update public.applications set phone = p_val where user_id = '99999999-0000-0000-0000-000000000001';
  exception when others then v := sqlstate || ': ' || sqlerrm;
  end;
  return v;
end $$;

\set ev '00000000-0000-0000-0000-00000000e502'
\set hk '''99999999-0000-0000-0000-000000000001'''

insert into public.events (id, name, code, applications_open) values (:'ev', 'Phones Test', 'PHON', true);
insert into auth.users (id, email, email_confirmed_at) values (:hk, 'hk@example.com', now());
insert into public.profiles (id, email) select id, email from auth.users;
insert into public.applications (user_id, event_id, applicant_type, status, first_name)
  values (:hk, :'ev', 'hacker', 'submitted', 'Efe');

select pg_temp.expect('a US number fits', pg_temp.set_phone('(858) 534-2230'), 'ok');
select pg_temp.expect('a Turkish number fits', pg_temp.set_phone('+905071013640'), 'ok');
select pg_temp.expect('a UK number fits', pg_temp.set_phone('+442079460958'), 'ok');
select pg_temp.expect('no phone is fine', pg_temp.set_phone(null), 'ok');
select pg_temp.expect('spaces are refused (store + and the digits)', pg_temp.set_phone('+90 507 101 36 40'), '23514: %application_phone_check%');
select pg_temp.expect('dashes are refused (store the portal format)', pg_temp.set_phone('858-534-2230'), '23514: %application_phone_check%');
select pg_temp.expect('too few digits are refused', pg_temp.set_phone('+12345'), '23514: %application_phone_check%');
select pg_temp.expect('more than 15 digits are refused', pg_temp.set_phone('+1234567890123456'), '23514: %application_phone_check%');
select pg_temp.expect('words are refused', pg_temp.set_phone('call me'), '23514: %application_phone_check%');
