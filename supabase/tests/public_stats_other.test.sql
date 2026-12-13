-- "Other" on the public live stats opens to the groups of 5+ past the top (migration *_public_stats_other_more.sql).
-- Run with supabase/tests/run.sh. Each check prints PASS or raises FAIL.
\set ON_ERROR_STOP on

create function pg_temp.expect(label text, got text, want text) returns void language plpgsql as $$
begin
  if got is not distinct from want then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %: got [%], want [%]', label, got, want; end if;
end $$;

create function pg_temp.rep(p_label text, p_n integer) returns text[] language sql as $$
  select array_agg(p_label) from generate_series(1, p_n)
$$;

-- Buckets: A 9, B 8, C 7, D 6 (all named-size), then E 2 and F 1 (never named).
create temporary table vals as select
  pg_temp.rep('A', 9) || pg_temp.rep('B', 8) || pg_temp.rep('c', 7) || pg_temp.rep('D', 6) || pg_temp.rep('E', 2) || array['F'] as v;

select pg_temp.expect('top 2: Other holds C and D by name, E and F as the rest',
  (select public.public_stats_buckets(v, 2)::text from vals),
  '[{"count": 9, "label": "A"}, {"count": 8, "label": "B"}, {"more": [{"count": 7, "label": "c"}, {"count": 6, "label": "D"}], "rest": 3, "count": 16, "label": "Other"}]');

select pg_temp.expect('everything named fits the top: Other as before, no more',
  (select public.public_stats_buckets(v || pg_temp.rep('G', 2), 10)::text from vals),
  '[{"count": 9, "label": "A"}, {"count": 8, "label": "B"}, {"count": 7, "label": "c"}, {"count": 6, "label": "D"}, {"count": 5, "label": "Other"}]');

select pg_temp.expect('no small groups at all: rest 0',
  (select public.public_stats_buckets(pg_temp.rep('A', 9) || pg_temp.rep('B', 8) || pg_temp.rep('C', 7), 1)::text),
  '[{"count": 9, "label": "A"}, {"more": [{"count": 8, "label": "B"}, {"count": 7, "label": "C"}], "rest": 0, "count": 15, "label": "Other"}]');

select pg_temp.expect('a group under 5 is never named, even in more',
  (select (public.public_stats_buckets(v, 1)::text ~ '"E"|"F"')::text from vals), 'false');

-- Tags: boba 6, pizza 5, sushi 5 (one answer is both pizza and sushi), 2 unmatched.
create function pg_temp.tags(p_values text[], p_top integer) returns text language sql as $$
  select public.public_stats_tags(p_values, '{"Boba": "boba", "Pizza": "pizza", "Sushi": "sushi"}'::jsonb, p_top)::text
$$;
select pg_temp.expect('tags: Other names the groups past the top; rest is what fits no group',
  pg_temp.tags(pg_temp.rep('boba', 6) || pg_temp.rep('pizza', 4) || pg_temp.rep('sushi', 4) || array['pizza and sushi', 'tacos', 'steak', 'n/a'], 1),
  '[{"count": 6, "label": "Boba"}, {"more": [{"count": 5, "label": "Pizza"}, {"count": 5, "label": "Sushi"}], "rest": 2, "count": 11, "label": "Other"}]');
select pg_temp.expect('tags: nothing past the top, Other as before',
  pg_temp.tags(pg_temp.rep('boba', 6) || array['tacos', 'steak', 'ramen', 'pho', 'curry'], 15),
  '[{"count": 6, "label": "Boba"}, {"count": 5, "label": "Other"}]');

select pg_temp.expect('still not callable by the API roles',
  (select (has_function_privilege('anon', 'public.public_stats_buckets(text[], integer)', 'execute')
        or has_function_privilege('anon', 'public.public_stats_tags(text[], jsonb, integer)', 'execute'))::text), 'false');
