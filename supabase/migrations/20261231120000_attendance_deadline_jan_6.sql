-- The RSVP deadline moved from end of Wednesday, December 23, 2026 to end of
-- Wednesday, January 6, 2027 (Pacific). Same moment as TIMELINE.rsvpDeadline in the site.
--
-- It is everyone's fallback: a hacker without their own applications.rsvp_deadline
-- is held to this one, and the portal shows it to them. Left on December 23, a
-- hacker accepted later without a deadline of their own was told to answer by a
-- date that had already passed. Until this moment an accepted hacker can change
-- their "are you coming?" answer either way.

create or replace function public.attendance_change_deadline()
  returns timestamptz
  language sql immutable
  set search_path to ''
as $$ select timestamptz '2027-01-06 23:59:59-08' $$;
