-- An accepted hacker can read their own travel reimbursement amount (Mohak, 2026-12-14), so the
-- portal can show them a Travel page that says "up to $N".
--
-- my_travel_reimbursement(event)   the caller's own amount in whole dollars, or null.
--
-- It answers with an amount only when all of this is true of the caller's own application at the
-- event: it's a hacker application; its decision has been released as accepted (status 'accepted':
-- a status only changes when decisions are released, so a staged decision shows nothing); they can
-- be reimbursed (asked for it, not UC San Diego); and an organizer saved an amount above $0 for it.
-- Anything else is null: waitlisted, rejected, withdrawn, under review, no saved amount, a saved $0,
-- no application, or not signed in. It takes no application or user id, so there is nobody else's
-- amount to ask for. The suggestion is never returned.
--
-- Additive: one new function. The overrides table stays closed to the API roles.

create or replace function public.my_travel_reimbursement(p_event_id uuid) returns integer
  language sql stable security definer
  set search_path to ''
as $$
  select r.override
    from public.applications a
    cross join lateral public.travel_reimbursement_rows(a.event_id, array[a.id]) r
   where auth.uid() is not null
     and a.user_id = auth.uid()
     and a.event_id = p_event_id
     and a.applicant_type = 'hacker'
     and a.status = 'accepted'
     and r.override > 0
   order by a.submitted_at desc nulls last
   limit 1
$$;

revoke all on function public.my_travel_reimbursement(uuid) from public, anon;
grant execute on function public.my_travel_reimbursement(uuid) to authenticated, service_role;
