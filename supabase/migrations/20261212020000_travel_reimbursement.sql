-- Travel reimbursement: the most each accepted hacker can be reimbursed, decided by organizers and
-- told to the hacker in their acceptance email (Mohak, 2026-12-12).
--
-- Who can get one: a hacker who ticked "I need travel reimbursement" (wants_travel_stipend) and isn't at
-- UC San Diego. Everyone else is $0 and has no row anywhere below.
--
-- The amount is the organizer's override if they saved one, else a suggestion worked out here from the
-- application, so the console and the send-email function can't disagree:
--   Under 50 miles, 50–200 miles (Southern California)   $0
--   200–500 miles (Bay Area)                             $50
--   Over 500 miles                                       $50 if "where are you traveling from" or their
--                                                        city names California (the Bay Area is right at
--                                                        500 miles, and Albany, Newark and Richmond are
--                                                        Bay Area cities too); else $150 if it names the
--                                                        US East Coast; otherwise $100
--   From outside the US                                  $150
--
-- Organizer-only, like `decision`: overrides live in their own table that the API roles can't touch at
-- all (no grants, no policies), and everything goes through functions that check is_event_staff.
--   travel_reimbursements(event)                      organizers: [{id, suggested, override, effective}]
--   set_travel_reimbursement(event, application, n)   organizers: save an override, or null to go back
--                                                     to the suggestion
--   travel_reimbursement_rows(event, ids)             service role only (send-email reads amounts itself)
-- Additive: one new table and new functions; nothing existing changes.

create table if not exists public.travel_reimbursement_overrides (
  application_id uuid primary key references public.applications(id) on delete cascade,
  -- Whole dollars. 0 is "None", decided by an organizer (not the same as no row).
  amount         integer not null check (amount between 0 and 1000),
  set_by         uuid references auth.users(id) on delete set null,
  set_at         timestamptz not null default now()
);

alter table public.travel_reimbursement_overrides enable row level security;
revoke all on table public.travel_reimbursement_overrides from public, anon, authenticated;
grant all on table public.travel_reimbursement_overrides to service_role;


-- Whether free text ("Boston, MA", "east coast", "NYC") clearly names the US East Coast: one of the
-- Atlantic states (Maine to Florida, with Vermont, Pennsylvania, West Virginia and DC), spelled out; a
-- two-letter code for one, in capitals as its own word; "East Coast" or "New England"; or one of its
-- big cities and college towns. Cities that share a name with one elsewhere (Portland, Columbia,
-- Rochester, Athens) are left out, and "Washington" alone is the state. Anything it doesn't
-- recognise is false, so a miss suggests the lower amount and an organizer can raise it.
-- src/organizer/travel.ts isEastCoast is a copy for the console's ?preview; keep them the same.
create or replace function public.travel_is_east_coast(p_text text) returns boolean
  language sql immutable
  set search_path to ''
as $$
  select coalesce(
    public.public_stats_text_key(p_text) ~ ('\m(' ||
      'east coast|eastern seaboard|new england|' ||
      'maine|new hampshire|vermont|massachusetts|rhode island|connecticut|new york|new jersey|pennsylvania|' ||
      'delaware|maryland|virginia|north carolina|south carolina|georgia|florida|' ||
      'district of columbia|washington dc|washington d c|dc|nyc|' ||
      'boston|cambridge|amherst|providence|new haven|hartford|manhattan|brooklyn|queens|bronx|long island|' ||
      'ithaca|syracuse|buffalo|albany|newark|jersey city|princeton|new brunswick|philadelphia|pittsburgh|' ||
      'state college|baltimore|college park|richmond|charlottesville|blacksburg|raleigh|durham|chapel hill|' ||
      'charlotte|charleston|atlanta|savannah|miami|orlando|tampa|jacksonville|gainesville|tallahassee' ||
      ')\M')
    or p_text ~ '\m(ME|NH|VT|MA|RI|CT|NY|NJ|PA|DE|MD|VA|WV|NC|SC|GA|FL|DC)\M',
    false)
$$;

-- Whether free text names California: the state spelled out, "CA" in capitals as its own word, or
-- the Bay Area and Northern California's big cities. Someone this far away who is still in
-- California is suggested the Bay Area amount, whatever else their text looks like.
-- src/organizer/travel.ts isCalifornia is a copy for the console's ?preview; keep them the same.
create or replace function public.travel_is_california(p_text text) returns boolean
  language sql immutable
  set search_path to ''
as $$
  select coalesce(
    public.public_stats_text_key(p_text) ~ ('\m(' ||
      'california|bay area|norcal|san francisco|san jose|berkeley|oakland|sacramento|palo alto|stanford|' ||
      'santa clara|santa cruz|davis|sunnyvale|mountain view|cupertino|fremont' ||
      ')\M')
    or p_text ~ '\mCA\M',
    false)
$$;

-- UC San Diego however it's typed, as the console's isUcsd (src/organizer/stats.ts) reads it.
-- Non-UCSD hackers who asked are the only ones who can be reimbursed.
create or replace function public.travel_reimbursement_eligible(
  p_applicant_type text, p_school text, p_wants boolean
) returns boolean
  language sql immutable
  set search_path to ''
as $$
  select coalesce(p_applicant_type = 'hacker', false)
     and coalesce(p_wants, false)
     and coalesce(public.public_stats_school_key(p_school)
                  <> public.public_stats_school_key('University of California, San Diego'), true)
$$;

-- The suggested amount in whole dollars (the table at the top of this file). Distances are compared
-- by their letters and digits, so "200–500 miles" matches whichever dash it was saved with.
create or replace function public.travel_reimbursement_suggestion(
  p_applicant_type text, p_school text, p_wants boolean, p_distance text, p_region text, p_city text
) returns integer
  language sql immutable
  set search_path to ''
as $$
  select case
    when not public.travel_reimbursement_eligible(p_applicant_type, p_school, p_wants) then 0
    else case public.public_stats_text_key(coalesce(p_distance, ''))
      when 'from outside the us' then 150
      when 'over 500 miles' then
        case when public.travel_is_california(concat_ws(' ', p_region, p_city)) then 50
             when public.travel_is_east_coast(concat_ws(' ', p_region, p_city)) then 150
             else 100 end
      when '200 500 miles' then 50
      else 0
    end
  end
$$;

-- One row per application at the event that can be reimbursed (optionally only p_ids). Not for the
-- API: the organizer function below and the send-email function (service role) read through it.
create or replace function public.travel_reimbursement_rows(p_event_id uuid, p_ids uuid[] default null)
  returns table(id uuid, suggested integer, override integer, effective integer)
  language sql stable
  set search_path to ''
as $$
  select a.id, s.suggested, o.amount, coalesce(o.amount, s.suggested)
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

revoke all on function public.travel_is_east_coast(text) from public, anon, authenticated;
revoke all on function public.travel_is_california(text) from public, anon, authenticated;
revoke all on function public.travel_reimbursement_eligible(text, text, boolean) from public, anon, authenticated;
revoke all on function public.travel_reimbursement_suggestion(text, text, boolean, text, text, text) from public, anon, authenticated;
revoke all on function public.travel_reimbursement_rows(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.travel_is_east_coast(text) to service_role;
grant execute on function public.travel_is_california(text) to service_role;
grant execute on function public.travel_reimbursement_eligible(text, text, boolean) to service_role;
grant execute on function public.travel_reimbursement_suggestion(text, text, boolean, text, text, text) to service_role;
grant execute on function public.travel_reimbursement_rows(uuid, uuid[]) to service_role;


-- Organizers' read, for the hackers table's counter and the review drawer. Only applications that can
-- be reimbursed; anyone missing is $0. One jsonb value, so the API's 1,000-row cap doesn't apply.
create or replace function public.travel_reimbursements(p_event_id uuid) returns jsonb
  language plpgsql stable security definer
  set search_path to ''
as $$
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', r.id, 'suggested', r.suggested, 'override', r.override, 'effective', r.effective) order by r.id)
      from public.travel_reimbursement_rows(p_event_id) r
  ), '[]'::jsonb);
end $$;

revoke all on function public.travel_reimbursements(uuid) from public, anon;
grant execute on function public.travel_reimbursements(uuid) to authenticated, service_role;


-- Saves an organizer's amount for one application (whole dollars, 0 for none), or with null removes
-- it so the suggestion applies again. Returns the application's {id, suggested, override, effective}.
create or replace function public.set_travel_reimbursement(
  p_event_id uuid, p_application_id uuid, p_amount integer
) returns jsonb
  language plpgsql security definer
  set search_path to ''
as $$
declare
  a public.applications%rowtype;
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
  if not public.travel_reimbursement_eligible(a.applicant_type, a.school, a.wants_travel_stipend) then
    raise exception 'Only hackers from outside UC San Diego who asked for travel reimbursement can get one.'
      using errcode = 'check_violation';
  end if;

  if p_amount is null then
    delete from public.travel_reimbursement_overrides where application_id = a.id;
  else
    insert into public.travel_reimbursement_overrides (application_id, amount, set_by, set_at)
    values (a.id, p_amount, auth.uid(), now())
    on conflict (application_id) do update
      set amount = excluded.amount, set_by = excluded.set_by, set_at = excluded.set_at;
  end if;

  return (
    select jsonb_build_object('id', r.id, 'suggested', r.suggested, 'override', r.override, 'effective', r.effective)
      from public.travel_reimbursement_rows(p_event_id, array[a.id]) r
  );
end $$;

revoke all on function public.set_travel_reimbursement(uuid, uuid, integer) from public, anon;
grant execute on function public.set_travel_reimbursement(uuid, uuid, integer) to authenticated, service_role;
