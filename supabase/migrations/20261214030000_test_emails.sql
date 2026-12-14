-- Test copies of the console's emails (edge function send-email, the console's
-- Testing page). A wider email_log.kind check and two new functions; nothing
-- existing changes.
--
-- Until now the only way to see a decision email arrive was to release real
-- decisions. A test copy is the same email filled in for a made-up person
-- ("Alex Example"), marked "[Test]", and sent to an organizer. It never reads
-- or writes an application: the edge function builds it from fixed sample
-- data (supabase/functions/_shared/testEmail.ts) and the only rows it touches
-- are its own in email_log.
--
-- Each test copy is claimed in email_log as kind 'test', with no application
-- and a key of its own each time (test:<event id>:<organizer id>:<sample>:<ms>):
--   - it counts towards email_daily_limit() like every other email;
--   - its key can never equal a decision's, a blast's, a pass's, a received
--     email's or a reminder's, so it can't make a real send look already sent,
--     and finish_email marks no person for it (it only marks kinds it knows);
--   - reports that count real sends by kind (apply_reminder_counts, the
--     received-email backfill) don't see it.
-- (The reminder's own test copy stays kind 'reminder_test', from
-- 20261214020000_apply_reminder.sql.)

-- email_log.kind: add 'test' to the kinds 20261214020000_apply_reminder.sql
-- allows. Found by what it checks, as that migration does.
do $$
declare
  v_name text;
begin
  for v_name in
    select conname from pg_constraint
     where conrelid = 'public.email_log'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) ~ '\mkind\M'
  loop
    execute format('alter table public.email_log drop constraint %I', v_name);
  end loop;
end $$;

alter table public.email_log
  add constraint email_log_kind_check
  check (kind in ('decision', 'offer', 'blast', 'pass', 'received', 'reminder', 'reminder_test', 'test'));


-- Where a test copy may go: only to an organizer of the event. Given an
-- address, this returns that organizer (confirmed address only), or nothing.
-- The same rule as apply_reminder_test_recipient. Service role only: the edge
-- function asks after checking the caller is an organizer of the event.
create or replace function public.email_test_recipient(p_event_id uuid, p_email text)
  returns table (user_id uuid, email text)
  language sql stable security definer
  set search_path to ''
as $$
  select u.id, lower(btrim(u.email))::text
    from auth.users u
    join public.event_roles r on r.user_id = u.id and r.event_id = p_event_id and r.role = 'organizer'
   where lower(btrim(u.email)) = lower(btrim(p_email))
     and u.email_confirmed_at is not null
   limit 1
$$;

revoke all on function public.email_test_recipient(uuid, text) from public, anon, authenticated;
grant execute on function public.email_test_recipient(uuid, text) to service_role;


-- How many test copies one organizer may send in ten minutes (every class
-- once is 15).
create or replace function public.email_test_rate_limit() returns integer
  language sql immutable
as $$ select 30 $$;

revoke all on function public.email_test_rate_limit() from public, anon;
grant execute on function public.email_test_rate_limit() to authenticated, service_role;


-- Claims one test copy for the organizer p_by. Returns what claim_email does
-- ('claimed', 'sent', 'busy', 'quota'), plus
--   'rate'  this organizer has sent email_test_rate_limit() test copies in
--           the last ten minutes: send nothing
-- Always kind 'test' and never an application, whatever the caller passes
-- elsewhere. The count and the claim run under claim_email's lock, so
-- parallel requests can't slip past the limit. Service role only.
create or replace function public.claim_test_email(p_event_id uuid, p_key text, p_by uuid)
  returns text
  language plpgsql security definer
  set search_path to ''
as $$
begin
  if p_by is null then
    raise exception 'A test copy needs the organizer who asked for it';
  end if;
  if p_key is null or p_key not like 'test:%' then
    raise exception 'A test copy''s key starts with test:';
  end if;
  perform pg_advisory_xact_lock(hashtext('public.email_log'));
  if (select count(*) from public.email_log l
       where l.kind = 'test' and l.sent_by = p_by and l.status <> 'failed'
         and l.claimed_at > now() - interval '10 minutes') >= public.email_test_rate_limit() then
    return 'rate';
  end if;
  return public.claim_email(p_event_id, 'test', p_key, null, p_by);
end $$;

revoke all on function public.claim_test_email(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.claim_test_email(uuid, text, uuid) to service_role;
