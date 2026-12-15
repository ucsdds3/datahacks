-- An accepted hacker can change their "are you coming?" answer either way until
-- the RSVP deadline (end of Sunday, December 20, 2026, Pacific; the same moment
-- as TIMELINE.rsvpDeadline in the site). Before this, "can't make it" was final
-- from the first press.
--
-- After the deadline it is as before: a first answer is still taken, confirmed
-- can still become declined, and someone who declined emails info@ds3.club to
-- come after all (an organizer clears the answer by hand, see *_hacker_rsvp.sql).

create or replace function public.attendance_change_deadline()
  returns timestamptz
  language sql immutable
  set search_path to ''
as $$ select timestamptz '2026-12-20 23:59:59-08' $$;

comment on function public.attendance_change_deadline() is
  'Until when a hacker who said they can''t make it can switch back to coming, from the portal (set_attendance).';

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
    if v_app.attendance = 'declined' and now() > public.attendance_change_deadline() then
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
revoke all on function public.attendance_change_deadline() from public, anon;
grant execute on function public.attendance_change_deadline() to authenticated, service_role;
