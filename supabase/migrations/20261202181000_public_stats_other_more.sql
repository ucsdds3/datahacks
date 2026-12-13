-- The public live stats page can open "Other" (Mohak and Ansh, 2026-12-02).
--
-- public_stats_buckets (schools, levels, majors, graduation years) and
-- public_stats_tags (food, activities) still name only groups of 5 or more and
-- show the biggest p_top of them. Their "Other" entry now also carries:
--
--   more  the groups of 5 or more that didn't make the top p_top, biggest first
--   rest  what's left in "Other" once those are named: answers in groups under 5
--         (buckets), or answers that fit none of the named groups (tags)
--
-- Both only when there's something in `more`; otherwise "Other" is unchanged.
-- A group under 5 is still never named, so nothing about one person comes out.
-- Organizers see every answer on their own stats page.

create or replace function public.public_stats_buckets(p_values text[], p_top integer) returns jsonb
  language sql immutable
  set search_path to ''
as $$
  with answers as (
    select btrim(v) as label
      from unnest(p_values) as v
     where btrim(coalesce(v, '')) <> ''
  ), grouped as (
    select lower(label) as k, count(*)::integer as n, mode() within group (order by label) as label
      from answers
     group by lower(label)
  ), ranked as (
    select k, n, label, row_number() over (order by (k <> 'other' and n >= 5) desc, n desc, label) as r
      from grouped
  ), shown as (
    select n, label, r from ranked where k <> 'other' and n >= 5 and r <= p_top
  ), more as (
    select n, label, r from ranked where k <> 'other' and n >= 5 and r > p_top
  ), folded as (
    select coalesce(sum(n), 0)::integer as n
      from ranked
     where not (k <> 'other' and n >= 5 and r <= p_top)
  )
  select coalesce((select jsonb_agg(jsonb_build_object('label', label, 'count', n) order by r) from shown), '[]'::jsonb)
      || (select case when f.n >= 5 then jsonb_build_array(
                   jsonb_build_object('label', 'Other', 'count', f.n)
                   || case when exists (select 1 from more) then jsonb_build_object(
                        'more', (select jsonb_agg(jsonb_build_object('label', label, 'count', n) order by r) from more),
                        'rest', f.n - (select sum(n) from more)::integer)
                      else '{}'::jsonb end)
                 else '[]'::jsonb end
            from folded f)
$$;

revoke all on function public.public_stats_buckets(text[], integer) from public, anon, authenticated;
grant execute on function public.public_stats_buckets(text[], integer) to service_role;


create or replace function public.public_stats_tags(p_values text[], p_tags jsonb, p_top integer) returns jsonb
  language sql immutable
  set search_path to ''
as $$
  with answers as (
    select row_number() over () as id, btrim(v) as v
      from unnest(p_values) as v
     where btrim(coalesce(v, '')) <> ''
       and btrim(v) !~* '^(n/?a|none|no|nope|nothing|idk|no clue|not sure|-+|\.+)[.! ]*$'
  ), tags as (
    select t.key as label, t.value as pattern from jsonb_each_text(p_tags) as t
  ), hits as (
    select a.id, t.label from answers a join tags t on a.v ~* t.pattern
  ), ranked as (
    select label, count(distinct id)::integer as n,
           row_number() over (order by count(distinct id) desc, label) as r
      from hits
     group by label
    having count(distinct id) >= 5
  ), shown as (
    select label, n, r from ranked where r <= p_top
  ), more as (
    select label, n, r from ranked where r > p_top
  ), other as (
    select count(*)::integer as n
      from answers a
     where not exists (select 1 from hits h join shown s on s.label = h.label where h.id = a.id)
  ), rest as (
    select count(*)::integer as n
      from answers a
     where not exists (select 1 from hits h join ranked g on g.label = h.label where h.id = a.id)
  )
  select coalesce((select jsonb_agg(jsonb_build_object('label', label, 'count', n) order by r) from shown), '[]'::jsonb)
      || (select case when o.n >= 5 then jsonb_build_array(
                   jsonb_build_object('label', 'Other', 'count', o.n)
                   || case when exists (select 1 from more) then jsonb_build_object(
                        'more', (select jsonb_agg(jsonb_build_object('label', label, 'count', n) order by r) from more),
                        'rest', (select n from rest))
                      else '{}'::jsonb end)
                 else '[]'::jsonb end
            from other o)
$$;

revoke all on function public.public_stats_tags(text[], jsonb, integer) from public, anon, authenticated;
grant execute on function public.public_stats_tags(text[], jsonb, integer) to service_role;
