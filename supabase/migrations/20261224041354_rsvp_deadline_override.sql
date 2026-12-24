-- A hacker's own RSVP deadline. Organizers can give one accepted hacker until a
-- later date to tell us whether they're coming, while everyone else keeps the
-- global deadline (attendance_change_deadline(), *_attendance_deadline_dec_23.sql;
-- the same moment as TIMELINE.rsvpDeadline in the site).
--
-- applications.rsvp_deadline   null: the global deadline (everyone, to start with).
--                              Set: this hacker's deadline instead of it.
--
-- What it changes, for that one hacker:
--   - set_attendance: someone who said they can't make it can switch back to
--     coming until their own deadline instead of the global one;
--   - the portal's "Are you coming?" card states their date and offers the switch
--     back until then (src/staff-portal/AttendanceCard.tsx).
-- As before, the deadline is soft for a first answer (answers are still taken
-- after it), confirmed can always become declined, and nothing is emailed.
--
-- Who can set it: organizers of the application's event, through
-- set_rsvp_deadline(event, application, deadline), null to clear it (the console's
-- review drawer). Hackers only: mentors and judges have no RSVP deadline. Nobody
-- writes the column through the API, organizers included
-- (applications_guard_rsvp_deadline, like the attendance answer in *_hacker_rsvp.sql).
--
-- Reading: SELECT on applications is granted column by column
-- (*_decisions_private.sql); this one goes to authenticated only, like attendance.
-- Row-level security limits rows to the applicant's own and the event's organizers.
--
-- Additive: one nullable column, a guard trigger and one new function.
-- set_attendance is recreated with the same body except the deadline it compares with.

alter table public.applications
  add column if not exists rsvp_deadline timestamptz;

comment on column public.applications.rsvp_deadline is
  'Hackers: their own RSVP deadline, set by an organizer through set_rsvp_deadline(). Null: the global one, attendance_change_deadline().';

grant select (rsvp_deadline) on table public.applications to authenticated;


-- Nobody writes it through the API. Not security definer, on purpose: current_user
-- is the caller's API role (anon / authenticated), as in applications_guard_attendance.
-- set_rsvp_deadline (security definer) and the SQL editor run as the owner and are
-- let through. Named to run before applications_withdraw_and_edit_guard (BEFORE
-- triggers fire in name order), so a refused change isn't stamped as an edit.
create or replace function public.applications_guard_rsvp_deadline() returns trigger
  language plpgsql
  set search_path to 'public'
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.rsvp_deadline := null;
    else
      new.rsvp_deadline := old.rsvp_deadline;
    end if;
  end if;
  return new;
end $$;

revoke all on function public.applications_guard_rsvp_deadline() from public, anon;
grant execute on function public.applications_guard_rsvp_deadline() to authenticated, service_role;

drop trigger if exists applications_guard_rsvp_deadline on public.applications;
create trigger applications_guard_rsvp_deadline before insert or update on public.applications
  for each row execute function public.applications_guard_rsvp_deadline();


-- Organizers: give one hacker their own RSVP deadline, or with null go back to the
-- global one. Returns {id, rsvp_deadline (theirs, or null), effective (the one that
-- counts for them)}.
create or replace function public.set_rsvp_deadline(
  p_event_id uuid, p_application_id uuid, p_deadline timestamptz
) returns jsonb
  language plpgsql security definer
  set search_path to ''
as $$
declare
  a public.applications%rowtype;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;

  select * into a from public.applications where id = p_application_id and event_id = p_event_id for update;
  if not found then
    raise exception 'That application wasn''t found at this event.' using errcode = 'P0002';
  end if;
  if a.applicant_type is distinct from 'hacker' then
    raise exception 'Only hackers have an RSVP deadline.' using errcode = 'check_violation';
  end if;

  if a.rsvp_deadline is distinct from p_deadline then
    update public.applications set rsvp_deadline = p_deadline where id = a.id;
  end if;

  return jsonb_build_object(
    'id', a.id,
    'rsvp_deadline', p_deadline,
    'effective', coalesce(p_deadline, public.attendance_change_deadline()));
end $$;

revoke all on function public.set_rsvp_deadline(uuid, uuid, timestamptz) from public, anon;
grant execute on function public.set_rsvp_deadline(uuid, uuid, timestamptz) to authenticated, service_role;

comment on function public.set_rsvp_deadline(uuid, uuid, timestamptz) is
  'Organizers: give one hacker their own RSVP deadline (applications.rsvp_deadline), or null to go back to attendance_change_deadline().';


-- As in *_attendance_change_until_deadline.sql, except that a hacker with their own
-- deadline (applications.rsvp_deadline) is held to that one instead of the global one.
create or replace function public.set_attendance(p_event_id uuid, p_attendance text)
  returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_app public.applications%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Sign in first.';
  end if;
  if (auth.jwt() ->> 'client_id') is not null then
    raise exception 'Tell us if you''re coming on the DataHacks portal.';
  end if;
  if p_attendance is null or p_attendance not in ('confirmed', 'declined') then
    raise exception 'Answer confirmed or declined.' using errcode = 'invalid_parameter_value';
  end if;

  select * into v_app from public.applications
   where user_id = auth.uid() and event_id = p_event_id and applicant_type = 'hacker'
   for update;
  if not found then
    raise exception 'You don''t have a hacker application for this event.';
  end if;
  -- status is the decision as released to them (decisions_private).
  if v_app.status is distinct from 'accepted' then
    raise exception 'Only accepted hackers can tell us if they''re coming.';
  end if;

  if v_app.attendance is distinct from p_attendance then
    if v_app.attendance = 'declined'
       and now() > coalesce(v_app.rsvp_deadline, public.attendance_change_deadline()) then
      raise exception 'You''ve already told us you can''t make it. To change it, email info@ds3.club.';
    end if;
    update public.applications
       set attendance = p_attendance, attendance_at = now()
     where id = v_app.id
    returning attendance, attendance_at into v_app.attendance, v_app.attendance_at;
  end if;

  return jsonb_build_object('attendance', v_app.attendance, 'attendance_at', v_app.attendance_at);
end $$;

revoke all on function public.set_attendance(uuid, text) from public, anon;
grant execute on function public.set_attendance(uuid, text) to authenticated, service_role;

comment on function public.attendance_change_deadline() is
  'Until when a hacker who said they can''t make it can switch back to coming, from the portal (set_attendance). A hacker''s own applications.rsvp_deadline, when set, replaces it.';
