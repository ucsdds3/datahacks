-- Travel reimbursement: only an amount an organizer set is ever promised (Mohak, 2026-12-14).
--
-- Until now the amount that counted was the organizer's, else the suggestion worked out from the
-- application, so an accepted hacker nobody had looked at was told the suggested amount in their
-- acceptance email. From here on, no saved amount means $0 (the email's "we weren't able to offer you
-- one" sentence). The suggestion stays, only as a hint next to the console's dropdown.
--
-- The amounts already planned must not move. The console used to save "no amount" when an organizer
-- picked the amount that equalled the suggestion, so some hackers who were deliberately given the
-- suggested amount have no saved row. So, in this order:
--
--   1. Freeze today's amounts. Every hacker application that is picked to be accepted (released:
--      status 'accepted'; or staged: decision 'accepted'; never a draft or a withdrawn one), that can
--      be reimbursed, has no saved amount and a suggestion above $0, gets a saved amount equal to that
--      suggestion (set_by null: nobody typed it). These are exactly the people the old rule gave the
--      suggestion to, so every accepted hacker's amount is the same before and after. Nobody else
--      gets a row: an applicant who is waitlisted, rejected or undecided today and accepted later
--      starts at $0 until an organizer sets an amount.
--   2. travel_reimbursement_rows: effective = the saved amount, else 0. `suggested` and `override`
--      are returned as before, so travel_reimbursements, set_travel_reimbursement and the
--      send-email function keep working unchanged.
--
-- Step 1 only runs while the old rule is still in place (it reads the function's own source), so
-- running this file again, now or later, saves nothing more.

do $$
begin
  if exists (
    select 1 from pg_catalog.pg_proc p
     where p.oid = to_regprocedure('public.travel_reimbursement_rows(uuid, uuid[])')
       and p.prosrc like '%coalesce(o.amount, s.suggested)%'
  ) then
    insert into public.travel_reimbursement_overrides (application_id, amount, set_by)
    select a.id, s.suggested, null
      from public.applications a
      cross join lateral (
        select public.travel_reimbursement_suggestion(
                 a.applicant_type, a.school, a.wants_travel_stipend, a.travel_distance, a.travel_region, a.city_of_residence
               ) as suggested
      ) s
     where a.applicant_type = 'hacker'
       and a.status not in ('draft', 'withdrawn')
       and (a.status = 'accepted' or a.decision = 'accepted')
       and public.travel_reimbursement_eligible(a.applicant_type, a.school, a.wants_travel_stipend)
       and s.suggested > 0
       and not exists (select 1 from public.travel_reimbursement_overrides o where o.application_id = a.id)
    on conflict (application_id) do nothing;
  end if;
end $$;

-- One row per application at the event that can be reimbursed (optionally only p_ids). Not for the
-- API: travel_reimbursements (organizers) and the send-email function (service role) read through it.
-- effective is what the hacker is promised: the amount an organizer saved, else nothing.
create or replace function public.travel_reimbursement_rows(p_event_id uuid, p_ids uuid[] default null)
  returns table(id uuid, suggested integer, override integer, effective integer)
  language sql stable
  set search_path to ''
as $$
  select a.id, s.suggested, o.amount, coalesce(o.amount, 0)
    from public.applications a
    cross join lateral (
      select public.travel_reimbursement_suggestion(
               a.applicant_type, a.school, a.wants_travel_stipend, a.travel_distance, a.travel_region, a.city_of_residence
             ) as suggested
    ) s
    left join public.travel_reimbursement_overrides o on o.application_id = a.id
   where a.event_id = p_event_id
     and (p_ids is null or a.id = any(p_ids))
     and public.travel_reimbursement_eligible(a.applicant_type, a.school, a.wants_travel_stipend)
$$;

revoke all on function public.travel_reimbursement_rows(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.travel_reimbursement_rows(uuid, uuid[]) to service_role;

comment on function public.set_travel_reimbursement(uuid, uuid, integer) is
  'Organizers: save the most a hacker can be reimbursed (whole dollars; 0 is none). Null removes the saved amount, which now also means $0.';
