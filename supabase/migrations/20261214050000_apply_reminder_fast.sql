-- apply_reminder_due, the same list, worked out fast enough to ask once per
-- person (post-merge review, 2026-12-14).
--
-- claim_apply_reminder checks each person is still due by calling
-- apply_reminder_due for the whole event, under the lock every email claim
-- takes. The list compared every account with every application (one
-- "not exists" matching the account OR the address, which Postgres can only
-- run as a nested loop): with 3,000 accounts and 2,200 applications that was
-- about 2 seconds per call on a laptop, so 2 seconds per reminder with every
-- other send waiting behind it, and apply_reminder_counts (the console, which
-- has an 8 second limit) wasn't far off timing out.
--
-- Two changes, same rules and same answers (supabase/tests/apply_reminder.test.sql):
--   - the account match and the address match are separate "not exists", each
--     of which Postgres hashes;
--   - a third argument, p_user_id, asks about one account only, and
--     claim_apply_reminder passes it.
-- The two-argument function is dropped so calls by name (the edge function
-- sends p_event_id and p_limit) can only mean this one.

drop function if exists public.apply_reminder_due(uuid, integer);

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
                               'reminder:' || p_event_id::text || ':' || u.id::text as key) c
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


-- As in 20261214020000_apply_reminder.sql, asking only about this person.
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
  if p_user_id is null or not exists (select 1 from public.apply_reminder_due(p_event_id, null, p_user_id)) then
    return 'not_due';
  end if;
  return public.claim_email(p_event_id, 'reminder', v_key, null, p_by);
end $$;

revoke all on function public.claim_apply_reminder(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_apply_reminder(uuid, uuid, uuid) to service_role;
