-- "Finish your application" reminder (edge function send-apply-reminder, the
-- console's Email page). A wider email_log.kind check, four new functions, and
-- finish_email recreated with one fix (at the bottom); nothing else changes.
--
-- Many people make an account and never submit an application. Application
-- drafts live only in the browser, so those people have no row in
-- applications: they exist only in auth.users (and profiles), which organizers
-- can't read. So the list of who to remind is worked out here, handed only to
-- the service role (the edge function), and organizers get counts, never
-- addresses.
--
-- Who is due for an event (apply_reminder_due):
--   an auth.users row that counts as an account for this cycle, as on the
--   public stats page (*_public_stats_skip_withdrawn.sql): created, or last
--   signed in, since the event's applications_open_at (failing that, since
--   the event's first application),
-- minus
--   - anyone with any application to the event, whatever its status (draft,
--     submitted, accepted, waitlisted, rejected, withdrawn; hackers, mentors
--     and judges), matched by account or by the application's email;
--   - anyone with a role in the event (organizer, or accepted hacker, mentor
--     or judge), an organizer of any event, or an invited organizer of this one;
--   - test accounts (@example.com, @loadtest.example.com);
--   - accounts with no email, an unconfirmed one, or one that isn't a single
--     plain address (the rule applications.email has);
--   - anyone already sent the reminder for this event, or being sent it now.
-- Nobody is due while the event's applications are closed
-- (events.applications_open is false), or for an event with no start to its cycle.
--
-- One reminder per account per event, ever: each is claimed in email_log
-- (kind 'reminder', key reminder:<event id>:<user id>, no application) before
-- it's sent, so it counts against email_daily_limit() like every other email
-- and a second click, a second organizer or a retry sends nothing. The key
-- doesn't include the wording, so changing the email's text can't send it to
-- the same person again. claim_email is unchanged, and already handles a kind
-- with no application to mark; reminders are claimed through
-- claim_apply_reminder, which first checks the person is still due.

-- email_log.kind: add 'reminder', and 'reminder_test' for a test copy (below). Found by what it checks, as in
-- 20261109234804_received_email.sql.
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
  add constraint email_log_kind_check check (kind in ('decision', 'offer', 'blast', 'pass', 'received', 'reminder', 'reminder_test'));


-- Who is due the reminder (see the top), at most p_limit of them (null: all).
-- People whose earlier send failed come last, so a few bad addresses can't
-- hold up everyone behind them. Service role only: it returns addresses.
create or replace function public.apply_reminder_due(p_event_id uuid, p_limit integer default null)
  returns table (user_id uuid, email text, first_name text)
  language plpgsql stable security definer
  set search_path to ''
as $$
declare
  v_open  boolean;
  v_start timestamptz;
begin
  select e.applications_open, e.applications_open_at into v_open, v_start
    from public.events e
   where e.id = p_event_id;
  if v_open is not true then
    return;
  end if;

  -- The cycle starts when applications open, or failing that with the event's first application.
  if v_start is null then
    select min(coalesce(a.submitted_at, a.created_at)) into v_start
      from public.applications a
     where a.event_id = p_event_id;
  end if;
  if v_start is null then
    return;
  end if;

  return query
  select u.id, c.email, nullif(btrim(p.first_name), '')
    from auth.users u
    cross join lateral (select lower(btrim(coalesce(u.email, '')))::text as email,
                               'reminder:' || p_event_id::text || ':' || u.id::text as key) c
    left join public.profiles p on p.id = u.id
   where (u.created_at >= v_start or u.last_sign_in_at >= v_start)
     and u.email_confirmed_at is not null
     and char_length(c.email) <= 254
     and c.email ~ '^[a-z0-9._+''-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'
     and c.email not like '%@example.com'
     and c.email not like '%@loadtest.example.com'
     and not exists (select 1 from public.applications a
                      where a.event_id = p_event_id
                        and (a.user_id = u.id or lower(btrim(a.email)) = c.email))
     and not exists (select 1 from public.event_roles r
                      where r.user_id = u.id
                        and (r.event_id = p_event_id or r.role = 'organizer'))
     and not exists (select 1 from public.organizer_invites i
                      where i.event_id = p_event_id and i.email = c.email)
     and not exists (select 1 from public.email_log l
                      where l.dedupe_key = c.key
                        and (l.status = 'sent'
                             or (l.status = 'sending' and l.claimed_at >= now() - interval '10 minutes')))
   order by (select count(*) from public.email_log l where l.dedupe_key = c.key and l.status = 'failed'),
            u.created_at, u.id
   limit p_limit;
end $$;

revoke all on function public.apply_reminder_due(uuid, integer) from public, anon, authenticated;
grant execute on function public.apply_reminder_due(uuid, integer) to service_role;


-- Claims one person's reminder, checking again that they're still due. The
-- list above is read once per request and the emails then go out one a
-- second, so without this someone who submitted their application (or was
-- made an organizer, or whose event closed applications) after the list was
-- read would still get "we haven't received an application from you". Returns
-- what claim_email does, plus
--   'not_due'  no longer due (applied, got a role, applications closed, or
--              already sent or being sent): send nothing
-- The whole check and the claim run under claim_email's lock, so two requests
-- can't both find the same person due and both claim. Service role only.
create or replace function public.claim_apply_reminder(p_event_id uuid, p_user_id uuid, p_by uuid default null)
  returns text
  language plpgsql security definer
  set search_path to ''
as $$
declare
  v_key text := 'reminder:' || p_event_id::text || ':' || p_user_id::text;
begin
  perform pg_advisory_xact_lock(hashtext('public.email_log'));
  if exists (select 1 from public.email_log l where l.dedupe_key = v_key and l.status = 'sent') then
    return 'sent';
  end if;
  if not exists (select 1 from public.apply_reminder_due(p_event_id, null) d where d.user_id = p_user_id) then
    return 'not_due';
  end if;
  return public.claim_email(p_event_id, 'reminder', v_key, null, p_by);
end $$;

revoke all on function public.claim_apply_reminder(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_apply_reminder(uuid, uuid, uuid) to service_role;


-- For the console: how many are due and how many have had it. Counts only.
--   { due, reminded, open }   open: the event's applications_open
create or replace function public.apply_reminder_counts(p_event_id uuid) returns jsonb
  language plpgsql stable security definer
  set search_path to ''
as $$
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  return jsonb_build_object(
    'due', (select count(*) from public.apply_reminder_due(p_event_id, null)),
    'reminded', (select count(*) from public.email_log l
                  where l.event_id = p_event_id and l.kind = 'reminder' and l.status = 'sent'),
    'open', coalesce((select e.applications_open from public.events e where e.id = p_event_id), false));
end $$;

revoke all on function public.apply_reminder_counts(uuid) from public, anon;
grant execute on function public.apply_reminder_counts(uuid) to authenticated, service_role;



-- A test copy of the reminder, so organizers can see it arrive before it goes
-- to everyone: it only ever goes to an organizer of the event. Given an
-- address, this returns that organizer (confirmed address only), or nothing.
-- Logged as kind 'reminder_test', so it counts towards the daily limit but
-- not as anyone's reminder. Service role only.
create or replace function public.apply_reminder_test_recipient(p_event_id uuid, p_email text)
  returns table (user_id uuid, email text, first_name text)
  language sql stable security definer
  set search_path to ''
as $$
  select u.id, lower(btrim(u.email))::text, nullif(btrim(p.first_name), '')
    from auth.users u
    join public.event_roles r on r.user_id = u.id and r.event_id = p_event_id and r.role = 'organizer'
    left join public.profiles p on p.id = u.id
   where lower(btrim(u.email)) = lower(btrim(p_email))
     and u.email_confirmed_at is not null
   limit 1
$$;

revoke all on function public.apply_reminder_test_recipient(uuid, text) from public, anon, authenticated;
grant execute on function public.apply_reminder_test_recipient(uuid, text) to service_role;

-- finish_email, as in 20261109234804_received_email.sql, with one fix that the
-- "nobody twice" rule above depends on. A claim whose function died becomes
-- 'abandoned' and the key can be claimed again; finishing that second claim
-- used to mark BOTH rows 'sent', which the one-live-row-per-key index refuses,
-- so the email went out but was never recorded and could be claimed (and
-- sent) again every 10 minutes. Now exactly one row is marked: the claim being
-- sent, or failing that the latest abandoned one (a send that took longer than
-- 10 minutes), and none if the key is already recorded as sent. Marking the
-- person (decisions, passes, received) is unchanged.
create or replace function public.finish_email(p_key text, p_ok boolean, p_error text default null) returns void
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  r public.email_log%rowtype;
begin
  if p_ok then
    update public.email_log set status = 'sent', sent_at = now(), error = null
     where id = (select l.id from public.email_log l
                  where l.dedupe_key = p_key and l.status in ('sending', 'abandoned')
                  order by (l.status = 'sending') desc, l.claimed_at desc, l.id desc
                  limit 1)
       and not exists (select 1 from public.email_log s where s.dedupe_key = p_key and s.status = 'sent')
     returning * into r;
    if not found then
      return;
    end if;
    if r.kind in ('decision', 'offer') then
      update public.applications
         set decision_emailed_at = now(),
             waitlist_offer_emailed_at = case when r.kind = 'offer' then now() else waitlist_offer_emailed_at end
       where id = r.application_id;
    elsif r.kind = 'pass' then
      update public.attendees set emailed_at = now()
       where application_id = r.application_id and event_id = r.event_id;
    elsif r.kind = 'received' then
      update public.applications
         set received_emailed_at = coalesce(received_emailed_at, now())
       where id = r.application_id;
    end if;
  else
    update public.email_log set status = 'failed', error = left(coalesce(p_error, 'Failed'), 500)
     where dedupe_key = p_key and status = 'sending';
  end if;
end $$;

revoke all on function public.finish_email(text, boolean, text) from public, anon, authenticated;
grant execute on function public.finish_email(text, boolean, text) to service_role;
