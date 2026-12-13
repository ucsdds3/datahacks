-- Accepted hackers tell us whether they're coming, so organizers know the
-- headcount (Mohak, 2026-12-04). An accepted hacker's portal home asks "Are you
-- coming to DataHacks?" with "I'll be there" and "I can't make it"
-- (src/staff-portal/AttendanceCard.tsx).
--
-- applications.attendance      'confirmed' (coming), 'declined' (can't make it),
--                              or null (no answer yet)
-- applications.attendance_at   when they gave that answer (the server's clock)
--
-- Who can set them:
--   - the hacker, through set_attendance(event, answer): only on their own
--     hacker application for that event, only once it's been released to them
--     as accepted (status = 'accepted'; the staged decision isn't looked at, so
--     the answer can't hint at an unreleased change), and only from their own
--     sign-in: a token issued to an OAuth client (an AI app) can't answer for
--     them, as in is_event_staff. Confirmed can switch to declined; declined is
--     final from their side, and the portal tells them to email us;
--   - nobody else through the API, organizers included
--     (applications_guard_attendance, like received_emailed_at): the answer is
--     the hacker's to give;
--   - the SQL editor / service role, to fix data by hand. When someone who
--     declined emails to say they're coming after all:
--       update public.applications set attendance = null, attendance_at = null
--        where id = '<application id>';
--     (they can then answer again on the portal).
--
-- Nothing else happens on an answer: no email is sent, and a decline doesn't
-- change the decision, roles, the check-in roster, passes or the waitlist.
-- Organizers see the answers in the console's hackers table (Accepted tab) and
-- free up a declined spot by hand.
--
-- Reading: SELECT on applications is granted column by column
-- (20261109180000_decisions_private.sql). These two go to authenticated only.
-- Row-level security already limits rows to the applicant's own and the event's
-- organizers (is_event_staff), and anon never has a row, so anon gets no grant.
--
-- Additive: two nullable columns with a check, a guard trigger and one function.

alter table public.applications
  add column if not exists attendance text,
  add column if not exists attendance_at timestamptz;

-- An answer always has its time; no answer has neither. Every existing row is null.
alter table public.applications drop constraint if exists application_attendance_check;
alter table public.applications add constraint application_attendance_check check (
  (attendance is null and attendance_at is null)
  or (attendance in ('confirmed', 'declined') and attendance_at is not null));

comment on column public.applications.attendance is
  'Accepted hackers: "Are you coming?" from the portal. confirmed, declined, or null for no answer. Set through set_attendance().';
comment on column public.applications.attendance_at is
  'When the hacker gave their attendance answer (server time). Null with no answer.';

grant select (attendance, attendance_at) on table public.applications to authenticated;


-- Nobody writes them through the API. Not security definer, on purpose:
-- current_user is the caller's API role (anon / authenticated), as in
-- applications_guard_received_email. set_attendance (security definer) and the
-- SQL editor run as the owner and are let through.
create or replace function public.applications_guard_attendance() returns trigger
  language plpgsql
  set search_path to 'public'
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.attendance    := null;
      new.attendance_at := null;
    else
      new.attendance    := old.attendance;
      new.attendance_at := old.attendance_at;
    end if;
  end if;
  return new;
end $$;

revoke all on function public.applications_guard_attendance() from public, anon;
grant execute on function public.applications_guard_attendance() to authenticated, service_role;

drop trigger if exists applications_guard_attendance on public.applications;
create trigger applications_guard_attendance before insert or update on public.applications
  for each row execute function public.applications_guard_attendance();


-- The portal card: p_attendance is 'confirmed' or 'declined', for the signed-in
-- person's own hacker application at the event. Returns the answer on file and
-- when it was given. Giving the same answer again changes nothing (the first
-- time is kept).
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
    if v_app.attendance = 'declined' then
      raise exception 'You''ve already told us you can''t make it.';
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
