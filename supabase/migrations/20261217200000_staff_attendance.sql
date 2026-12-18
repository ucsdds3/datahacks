-- Accepted mentors and judges tell us whether they're coming, like hackers do
-- (Mohak, 2026-12-17). Their portal home asks "Are you still coming to judge?"
-- (mentors: to mentor; mentor-and-judge: to mentor Saturday and judge Sunday)
-- with "I'll be there" and "I can't make it" (src/staff-portal/AttendanceCard.tsx).
--
-- The answer goes in the same columns as hackers' (applications.attendance and
-- attendance_at, *_hacker_rsvp.sql), with the same guard: nobody writes them
-- through the API, organizers included. Reading is as before: the applicant's
-- own row and the event's organizers (row-level security).
--
-- set_staff_attendance(event, answer) is set_attendance for mentor, judge and
-- hybrid applications. The one difference: there's no RSVP deadline for them,
-- so they can change their answer either way at any time. A hybrid answers once
-- for both days; one who can make only one of them emails us.
--
-- Nothing else happens on an answer: no email is sent, and a decline doesn't
-- change the decision, roles, the check-in roster or passes.
--
-- Additive: one new function, and the column comments now say staff answer too.

comment on column public.applications.attendance is
  'Accepted applicants: "Are you coming?" from the portal. confirmed, declined, or null for no answer. Hackers set it through set_attendance(), mentors and judges through set_staff_attendance().';
comment on column public.applications.attendance_at is
  'When the applicant gave their attendance answer (server time). Null with no answer.';

create or replace function public.set_staff_attendance(p_event_id uuid, p_attendance text)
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
   where user_id = auth.uid() and event_id = p_event_id and applicant_type in ('mentor', 'judge', 'hybrid')
   for update;
  if not found then
    raise exception 'You don''t have a mentor or judge application for this event.';
  end if;
  -- status is the decision as released to them (decisions_private).
  if v_app.status is distinct from 'accepted' then
    raise exception 'Only accepted mentors and judges can tell us if they''re coming.';
  end if;

  -- Giving the same answer again changes nothing (the first time is kept).
  if v_app.attendance is distinct from p_attendance then
    update public.applications
       set attendance = p_attendance, attendance_at = now()
     where id = v_app.id
    returning attendance, attendance_at into v_app.attendance, v_app.attendance_at;
  end if;

  return jsonb_build_object('attendance', v_app.attendance, 'attendance_at', v_app.attendance_at);
end $$;

revoke all on function public.set_staff_attendance(uuid, text) from public, anon;
grant execute on function public.set_staff_attendance(uuid, text) to authenticated, service_role;
