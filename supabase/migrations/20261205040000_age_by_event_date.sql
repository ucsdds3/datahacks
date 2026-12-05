-- Hackers must be 18 by the event, not by the day they apply (Mohak,
-- 2026-12-04). ID is checked at the door against the event's first day
-- (is_18_plus_on, 20261105120000_checkin_log_scans.sql), but
-- application_birthdate_check refused anyone under 18 on the day they
-- applied, so someone turning 18 between applying and DataHacks 2027
-- (January 16, 2027) was wrongly refused.
--
-- A CHECK constraint can't read the events table, so the rule moves:
--   application_birthdate_check        keeps only the lower bound:
--                                      1900-01-01 or later.
--   applications_require_18_by_event   a trigger: birthdate + 18 years must
--                                      be on or before the first day of the
--                                      application's event, in Pacific time
--                                      (is_18_plus_on, so someone born on
--                                      Feb 29 turns 18 on Feb 28). An event
--                                      with no start date yet uses today
--                                      (Pacific), as the constraint did.
-- It refuses with a check violation written for people, which the form and
-- the MCP server show as is:
--   You need to be 18 or older by January 16, 2027.
--
-- Like the constraint, it applies to every request: applicants, organizers,
-- the service role and the SQL editor. It checks inserts and updates that
-- change the birthdate or the event. Other updates (decisions, check-in,
-- linking an account) are never refused, even if an event's start later moves
-- earlier; the check-in desk's "under 18" flag covers that case.
--
-- Rows already in aren't checked again; each was 18 on the day it applied,
-- before its event started. Safe to re-run.

create or replace function public.applications_require_18_by_event() returns trigger
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_start timestamptz;
begin
  if new.birthdate is null then
    return new;
  end if;

  -- Same birthdate, same event: nothing new to check.
  if tg_op = 'UPDATE'
     and new.birthdate is not distinct from old.birthdate
     and new.event_id is not distinct from old.event_id then
    return new;
  end if;

  select e.starts_at into v_start from public.events e where e.id = new.event_id;
  -- No event, or no start date yet: today.
  v_start := coalesce(v_start, now());

  if not public.is_18_plus_on(new.birthdate, v_start) then
    raise exception 'You need to be 18 or older by %.',
        to_char(v_start at time zone 'America/Los_Angeles', 'FMMonth FMDD, YYYY')
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

revoke all on function public.applications_require_18_by_event() from public, anon, authenticated;
grant all on function public.applications_require_18_by_event() to service_role;

drop trigger if exists applications_require_18_by_event on public.applications;
create trigger applications_require_18_by_event before insert or update of birthdate, event_id on public.applications
  for each row execute function public.applications_require_18_by_event();

-- Every row passed the old check, which was stricter, so this validates at once.
alter table public.applications
  drop constraint if exists application_birthdate_check,
  add constraint application_birthdate_check check (birthdate is null or birthdate >= date '1900-01-01');
