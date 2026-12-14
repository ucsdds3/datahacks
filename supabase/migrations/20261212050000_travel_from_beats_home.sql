-- Travel reimbursement suggestion: where someone says they're traveling from now comes before the
-- city they live in. A Purdue student flying in from West Lafayette, IN whose home is in New Jersey
-- was suggested the East Coast's $150 (Mohak, 2026-12-12). The city of residence is still used, but
-- only when the "traveling from" answer names no place this file recognises ("my parents' house").

-- Whether free text names a US state other than California and the East Coast ones (those have
-- their own functions): spelled out, or its two-letter code in capitals as its own word.
create or replace function public.travel_names_other_state(p_text text) returns boolean
  language sql immutable
  set search_path to ''
as $$
  select coalesce(
    public.public_stats_text_key(p_text) ~ '\m(alabama|alaska|arizona|arkansas|colorado|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new mexico|north dakota|ohio|oklahoma|oregon|south dakota|tennessee|texas|utah|washington|wisconsin|wyoming)\M'
    or p_text ~ '\m(AL|AK|AZ|AR|CO|HI|ID|IL|IN|IA|KS|KY|LA|MI|MN|MS|MO|MT|NE|NV|NM|ND|OH|OK|OR|SD|TN|TX|UT|WA|WI|WY)\M',
    false)
$$;

revoke all on function public.travel_names_other_state(text) from public, anon, authenticated;
grant execute on function public.travel_names_other_state(text) to service_role;

-- Same amounts as 20261212040000_travel_named_place_wins.sql; only which text is read changes.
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
        case when public.travel_is_california(f.place) then 50
             when public.travel_is_east_coast(f.place) then 150
             else 100 end
      when '200 500 miles' then
        case when public.travel_is_california(f.place) then 50
             when public.travel_is_east_coast(f.place) then 150
             else 50 end
      else 0
    end
  end
  from (select case
          when public.travel_is_california(p_region) or public.travel_is_east_coast(p_region)
            or public.travel_names_other_state(p_region) then p_region
          else concat_ws(' ', p_region, p_city)
        end as place) f
$$;

revoke all on function public.travel_reimbursement_suggestion(text, text, boolean, text, text, text) from public, anon, authenticated;
grant execute on function public.travel_reimbursement_suggestion(text, text, boolean, text, text, text) to service_role;
