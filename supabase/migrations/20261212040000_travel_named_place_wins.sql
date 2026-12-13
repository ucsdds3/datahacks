-- Travel reimbursement suggestion: the place someone names now counts for the "200–500 miles" answer
-- too. A hacker flying in from Pittsburgh picked "200–500 miles" and was suggested the Bay Area's $50
-- (Mohak, 2026-12-12): people misjudge the distance, but they do say where they're coming from.
--
--   Under 50 miles, 50–200 miles    $0
--   200–500 miles                   $50, or $150 if their text names the US East Coast (and not California)
--   Over 500 miles                  $50 if it names California, else $150 for the East Coast, otherwise $100
--   From outside the US             $150
--
-- Same function as in 20261212020000_travel_reimbursement.sql with that one extra case; nothing else
-- changes, and amounts an organizer already saved are untouched.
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
      when '200 500 miles' then
        case when public.travel_is_california(concat_ws(' ', p_region, p_city)) then 50
             when public.travel_is_east_coast(concat_ws(' ', p_region, p_city)) then 150
             else 50 end
      else 0
    end
  end
$$;

revoke all on function public.travel_reimbursement_suggestion(text, text, boolean, text, text, text) from public, anon, authenticated;
grant execute on function public.travel_reimbursement_suggestion(text, text, boolean, text, text, text) to service_role;
