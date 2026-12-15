-- Hacker applications close by themselves (Mohak, 2026-12-14).
--
-- Until now the only thing that closed applications was an organizer turning events.applications_open
-- off by hand. That switch governs every kind of application (hacker, mentor, judge, mentor & judge):
-- applications_require_open_event has no check on the type.
--
-- events.applications_close_at   optional: the stated deadline for HACKER applications ("December 21 at
--                                11:59 PM Pacific"). Null (the default) means no automatic close.
-- applications_close_grace()     how long after the stated deadline the server still accepts a hacker
--                                application: 2 minutes, for the person pressing Submit at 11:59.
--                                The one place the grace is defined in the database
--                                (APPLICATIONS_CLOSE_GRACE_MS in supabase/functions/_shared/applyReminder.ts
--                                is the site's copy; a test fails when they drift).
-- hacker_applications_closed(close_at)   true from close_at + grace onwards.
--
-- The check lives in the same trigger as the switch, so it covers the same requests: an applicant (a
-- signed-in request that isn't from an organizer of the event) creating a HACKER application or
-- submitting a hacker draft from that moment on is refused. A draft saved earlier can't be submitted
-- late. Applications already submitted aren't touched, and nothing else about them changes.
-- Mentor, judge and mentor & judge applications ignore the close time: they follow the switch only,
-- exactly as before. Organizers, the service role, the SQL editor and migrations stay exempt, as with
-- the switch.
--
-- Only DH27 gets a close time here: Monday December 21, 2026, 11:59 PM Pacific (TIMELINE.regularDeadline
-- in src/staff-portal/config.ts; APPLICATIONS_CLOSE in applyReminder.ts), so the server stops accepting
-- hacker applications at Tuesday December 22, 12:01:59 AM Pacific. Every other event (DH27BETA, DH26)
-- stays null. To move or remove it: Table Editor -> events -> applications_close_at.

alter table public.events
  add column if not exists applications_close_at timestamptz;

comment on column public.events.applications_close_at is
  'Stated deadline for hacker applications. The server refuses a hacker submission from this time plus applications_close_grace() (2 minutes). Null: no automatic close. Mentor/judge applications ignore it.';

update public.events
   set applications_close_at = timestamptz '2026-12-21 23:59:59-08'
 where code = 'DH27' and applications_close_at is null;

create or replace function public.applications_close_grace() returns interval
  language sql immutable
  set search_path to ''
as $$ select interval '2 minutes' $$;

create or replace function public.hacker_applications_closed(p_close_at timestamptz) returns boolean
  language sql stable
  set search_path to ''
as $$ select coalesce(now() >= p_close_at + public.applications_close_grace(), false) $$;

revoke all on function public.applications_close_grace() from public;
revoke all on function public.hacker_applications_closed(timestamptz) from public;
grant execute on function public.applications_close_grace() to anon, authenticated, service_role;
grant execute on function public.hacker_applications_closed(timestamptz) to anon, authenticated, service_role;

-- As in *_applications_open.sql, plus the close time for hacker applications.
create or replace function public.applications_require_open_event() returns trigger
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_event record;
begin
  -- No signed-in user: service role, SQL editor, migrations.
  if auth.uid() is null then
    return new;
  end if;

  -- Only creating an application or submitting a draft needs the event open.
  if tg_op = 'UPDATE'
     and not (new.status = 'submitted' and old.status is distinct from 'submitted') then
    return new;
  end if;

  if public.is_event_staff(new.event_id) then
    return new;
  end if;

  select e.name, e.applications_open, e.applications_open_at, e.applications_close_at
    into v_event
    from public.events e
   where e.id = new.event_id;

  if coalesce(v_event.applications_open, false) then
    -- Open by the switch. Hacker applications also stop at their close time (plus the grace).
    if new.applicant_type = 'hacker' and public.hacker_applications_closed(v_event.applications_close_at) then
      raise exception 'Applications for % closed on %.',
          coalesce(v_event.name, 'this event'),
          to_char(v_event.applications_close_at at time zone 'America/Los_Angeles', 'FMMonth FMDD "at" FMHH12:MI AM "Pacific"')
        using errcode = 'check_violation';
    end if;
    return new;
  end if;

  if v_event.applications_open_at > now() then
    raise exception 'Applications for % aren''t open yet. They open on %.',
        coalesce(v_event.name, 'this event'),
        to_char(v_event.applications_open_at at time zone 'America/Los_Angeles', 'FMMonth FMDD, YYYY')
      using errcode = 'check_violation';
  end if;
  raise exception 'Applications for % aren''t open right now.', coalesce(v_event.name, 'this event')
    using errcode = 'check_violation';
end $$;

revoke all on function public.applications_require_open_event() from public, anon, authenticated;
grant all on function public.applications_require_open_event() to service_role;

-- The trigger itself (before insert or update of status) is unchanged. An applicant can only update
-- their own draft (row-level security), and the check reads the row as it will be saved, so changing a
-- draft's type to hacker and submitting it, together or one after the other, is refused the same way.
