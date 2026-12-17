-- Travel reimbursement: organizers can make an exception for any hacker (Mohak, 2026-12-16).
--
-- Until now only a hacker who ticked "I need travel reimbursement" and isn't at UC San Diego could
-- get an amount, and set_travel_reimbursement refused anyone else. Organizers now give one to any
-- hacker they choose (a UCSD student, or someone who answered "No"). Such an amount is saved as an
-- exception, and an exception above $0 counts whatever the application says. Everything that reads
-- through travel_reimbursement_rows follows: the console's dropdown and counts, the send-email
-- function's {{travel}} line, and my_travel_reimbursement (the portal's Travel page).
--
-- Unchanged on purpose:
--   - An amount saved for someone who could be reimbursed is not an exception, so it still stops
--     counting if they later can't be (their school is corrected to UCSD, say).
--   - Nothing is ever suggested for an exception: the suggestion stays 0.
--   - Saving $0 (or no amount) for someone who can't otherwise be reimbursed removes the exception,
--     so they drop off the list again and are never sent "we weren't able to offer you travel
--     reimbursement" for something they didn't ask for.
--   - Only hackers: a mentor or judge application is still refused.

alter table public.travel_reimbursement_overrides
  add column if not exists exception boolean not null default false;

comment on column public.travel_reimbursement_overrides.exception is
  'Saved by an organizer for a hacker who could not otherwise be reimbursed (UCSD, or did not ask). Counts whatever the application says.';

-- One row per application at the event that can be reimbursed, or has an exception above $0
-- (optionally only p_ids). Not for the API: travel_reimbursements (organizers), my_travel_reimbursement
-- and the send-email function (service role) read through it.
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
     and (public.travel_reimbursement_eligible(a.applicant_type, a.school, a.wants_travel_stipend)
          or (a.applicant_type = 'hacker' and o.exception and o.amount > 0))
$$;

revoke all on function public.travel_reimbursement_rows(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.travel_reimbursement_rows(uuid, uuid[]) to service_role;

-- Organizers: save the most a hacker can be reimbursed. For someone who can't otherwise be
-- reimbursed the amount is saved as an exception, and $0 or null removes it. Returns the
-- application's {id, suggested, override, effective}; for someone off the list that's all zeros.
create or replace function public.set_travel_reimbursement(
  p_event_id uuid, p_application_id uuid, p_amount integer
) returns jsonb
  language plpgsql security definer
  set search_path to ''
as $$
declare
  a public.applications%rowtype;
  v_eligible boolean;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if p_amount is not null and (p_amount < 0 or p_amount > 1000) then
    raise exception 'The amount must be a whole number of dollars from 0 to 1000.' using errcode = 'invalid_parameter_value';
  end if;

  select * into a from public.applications where id = p_application_id and event_id = p_event_id for update;
  if not found then
    raise exception 'That application wasn''t found at this event.' using errcode = 'P0002';
  end if;
  if a.applicant_type is distinct from 'hacker' then
    raise exception 'Only hackers can get travel reimbursement.' using errcode = 'check_violation';
  end if;
  v_eligible := public.travel_reimbursement_eligible(a.applicant_type, a.school, a.wants_travel_stipend);

  if p_amount is null or (p_amount = 0 and not v_eligible) then
    delete from public.travel_reimbursement_overrides where application_id = a.id;
  else
    insert into public.travel_reimbursement_overrides (application_id, amount, set_by, set_at, exception)
    values (a.id, p_amount, auth.uid(), now(), not v_eligible)
    on conflict (application_id) do update
      set amount = excluded.amount, set_by = excluded.set_by, set_at = excluded.set_at, exception = excluded.exception;
  end if;

  return coalesce(
    (select jsonb_build_object('id', r.id, 'suggested', r.suggested, 'override', r.override, 'effective', r.effective)
       from public.travel_reimbursement_rows(p_event_id, array[a.id]) r),
    jsonb_build_object('id', a.id, 'suggested', 0, 'override', null, 'effective', 0));
end $$;

revoke all on function public.set_travel_reimbursement(uuid, uuid, integer) from public, anon;
grant execute on function public.set_travel_reimbursement(uuid, uuid, integer) to authenticated, service_role;

comment on function public.set_travel_reimbursement(uuid, uuid, integer) is
  'Organizers: save the most a hacker can be reimbursed (whole dollars; 0 is none). For a hacker who could not otherwise be reimbursed it is an exception, and 0 or null removes it.';
