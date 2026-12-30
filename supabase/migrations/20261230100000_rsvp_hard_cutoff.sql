-- A hard RSVP cutoff (Mohak, 2026-12-30): an accepted hacker who hasn't told us
-- they're coming by their own deadline (applications.rsvp_deadline) loses the
-- spot. DH27's is Wednesday, January 6, 11:59:59 PM Pacific, so answers lock at
-- 12:00 AM Thursday, January 7.
--
-- What changes in set_attendance, for a hacker with their own deadline only:
--   - past it, a first "coming" is refused (before, a first answer was always taken);
--   - "can't make it" is still taken, so a spot can still be handed back;
--   - someone who already said they're coming keeps their spot.
-- Hackers on the global deadline (rsvp_deadline null) are unchanged, so nobody
-- accepted later is locked out before an organizer gives them a date.
-- Nothing is emailed, and the application's status doesn't change.
--
-- Additive: set_attendance is recreated from *_rsvp_deadline_override.sql with one more check.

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
    -- The hard cutoff: no answer by their own deadline, and the spot is gone.
    if v_app.attendance is null and p_attendance = 'confirmed'
       and v_app.rsvp_deadline is not null and now() > v_app.rsvp_deadline then
      raise exception 'The RSVP deadline has passed, so your spot has gone to someone on the waitlist.';
    end if;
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

comment on column public.applications.rsvp_deadline is
  'Hackers: their own RSVP deadline, set by an organizer through set_rsvp_deadline(). Null: the global one, attendance_change_deadline(). A hard cutoff: past it, a hacker who never answered can no longer say they''re coming (*_rsvp_hard_cutoff.sql).';
