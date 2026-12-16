-- The RSVP deadline moved from December 20 to end of Wednesday, December 23, 2026
-- (Pacific): until then an accepted hacker can change their "are you coming?"
-- answer either way. Same moment as TIMELINE.rsvpDeadline in the site.

create or replace function public.attendance_change_deadline()
  returns timestamptz
  language sql immutable
  set search_path to ''
as $$ select timestamptz '2026-12-23 23:59:59-08' $$;
