-- Late hacker applications, reviewed case by case (Mohak, 2026-12-22).
--
-- DH27's hacker applications closed by themselves at the stated deadline, Monday December 21, 2026,
-- 11:59 PM Pacific (migration *_applications_close_at.sql). From now on they stay open with no end
-- date, and anything submitted after that deadline is a late application, reviewed case by case.
--
-- 1. DH27's events.applications_close_at goes back to null, so the server takes hacker applications
--    again. The switch (applications_open) is untouched. To close them for good later, turn the
--    switch off in the console, or set a close time again in Table Editor -> events.
--
-- 2. A second reminder for people who made an account and never applied, saying applications are
--    still open (the wording is in supabase/functions/_shared/applyReminder.ts). It goes once per
--    account under a new key, late-reminder:<event id>:<user id>, so people who had the first
--    reminder (reminder:<event id>:<user id>, December 2026) are due this one too. The first
--    round's rows stay in email_log as they are. Who is due is otherwise unchanged: confirmed
--    address, no application of any kind for the event, not staff, not invited as an organizer.
--    apply_reminder_counts' "reminded" counts this round only.

update public.events
   set applications_close_at = null
 where code = 'DH27';


-- As in 20261214050000_apply_reminder_fast.sql, with the late-reminder key.
create or replace function public.apply_reminder_due(p_event_id uuid, p_limit integer default null, p_user_id uuid default null)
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
                               'late-reminder:' || p_event_id::text || ':' || u.id::text as key) c
    left join public.profiles p on p.id = u.id
   where (p_user_id is null or u.id = p_user_id)
     and (u.created_at >= v_start or u.last_sign_in_at >= v_start)
     and u.email_confirmed_at is not null
     and char_length(c.email) <= 254
     and c.email ~ '^[a-z0-9._+''-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'
     and c.email not like '%@example.com'
     and c.email not like '%@loadtest.example.com'
     and not exists (select 1 from public.applications a
                      where a.event_id = p_event_id and a.user_id = u.id)
     and not exists (select 1 from public.applications a
                      where a.event_id = p_event_id and lower(btrim(a.email)) = c.email)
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

revoke all on function public.apply_reminder_due(uuid, integer, uuid) from public, anon, authenticated;
grant execute on function public.apply_reminder_due(uuid, integer, uuid) to service_role;


-- As in 20261214050000_apply_reminder_fast.sql, with the late-reminder key.
create or replace function public.claim_apply_reminder(p_event_id uuid, p_user_id uuid, p_by uuid default null)
  returns text
  language plpgsql security definer
  set search_path to ''
as $$
declare
  v_key text := 'late-reminder:' || p_event_id::text || ':' || p_user_id::text;
begin
  perform pg_advisory_xact_lock(hashtext('public.email_log'));
  if exists (select 1 from public.email_log l where l.dedupe_key = v_key and l.status = 'sent') then
    return 'sent';
  end if;
  if p_user_id is null or not exists (select 1 from public.apply_reminder_due(p_event_id, null, p_user_id)) then
    return 'not_due';
  end if;
  return public.claim_email(p_event_id, 'reminder', v_key, null, p_by);
end $$;

revoke all on function public.claim_apply_reminder(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_apply_reminder(uuid, uuid, uuid) to service_role;


-- As in 20261214020000_apply_reminder.sql; "reminded" counts the late reminder only.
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
                  where l.event_id = p_event_id and l.kind = 'reminder' and l.status = 'sent'
                    and l.dedupe_key like 'late-reminder:%'),
    'open', coalesce((select e.applications_open from public.events e where e.id = p_event_id), false));
end $$;

revoke all on function public.apply_reminder_counts(uuid) from public, anon;
grant execute on function public.apply_reminder_counts(uuid) to authenticated, service_role;
