-- The public live stats page (src/pages/Stats.tsx), round three (Mohak, 2026-11-30):
--
--   food, activities  what hackers suggested on the form (applications.suggested_food
--                     and suggested_activity, *_suggested_food_activity.sql), as counts
--                     per group: "Boba", "Smash Bros" and so on. The answers are free
--                     text, so each group is a keyword pattern, matched case-blind; one
--                     answer can count toward several groups ("boba and pizza"). Answers
--                     like "n/a" or "idk" don't count. Groups under 5 and answers that
--                     match no shown group are counted together as "Other". The answers
--                     themselves never leave the database: counts only, as before.
--   accounts          now also counts an organizer who has an application to this
--                     event, so every application's person is one of the accounts and
--                     the page's hacker and mentor/judge bars (hackers, mentors_judges)
--                     never come out bigger than it. Organizers without one still
--                     don't count, nor do test accounts.
--
-- Everything else public_event_stats(code) returns is unchanged, accounts_submitted
-- included (the page before this one reads it). Same security definer, empty
-- search_path and grants as before.

-- Counts of p_values per group, the biggest p_top groups with 5 or more, then
-- "Other" (answers that match none of those, when there are 5 or more). p_tags maps
-- each group's label to a Postgres regular expression ([[:<:]] / [[:>:]] are word
-- edges).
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
  ), rest as (
    select count(*)::integer as n
      from answers a
     where not exists (select 1 from hits h join shown s on s.label = h.label where h.id = a.id)
  )
  select coalesce((select jsonb_agg(jsonb_build_object('label', label, 'count', n) order by r) from shown), '[]'::jsonb)
      || (select case when n >= 5 then jsonb_build_array(jsonb_build_object('label', 'Other', 'count', n)) else '[]'::jsonb end
            from rest)
$$;

revoke all on function public.public_stats_tags(text[], jsonb, integer) from public, anon, authenticated;
grant execute on function public.public_stats_tags(text[], jsonb, integer) to service_role;


create or replace function public.public_event_stats(p_code text) returns jsonb
  language plpgsql stable security definer
  set search_path to ''
as $$
declare
  v_event uuid;
  v_start timestamptz;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_result jsonb;
begin
  select e.id, e.applications_open_at into v_event, v_start
    from public.events e
   where e.stats_public
     and e.code is not null
     and upper(e.code) = upper(btrim(coalesce(p_code, '')));

  if v_event is null then
    raise exception 'There are no public stats for that event.' using errcode = 'P0002';
  end if;

  -- The cycle starts when applications open, or failing that with the event's first application.
  if v_start is null then
    select min(coalesce(a.submitted_at, a.created_at)) into v_start
      from public.applications a
     where a.event_id = v_event;
  end if;

  with submitted as (
    select a.applicant_type, a.school, a.major, a.level_of_study, a.graduation_year,
           a.hackathon_experience, a.attended_before, a.country_of_residence,
           a.suggested_food, a.suggested_activity,
           (coalesce(a.submitted_at, a.created_at) at time zone 'America/Los_Angeles')::date as day
      from public.applications a
     where a.event_id = v_event
       and a.status <> 'draft'
  ), hackers as (
    select * from submitted where applicant_type = 'hacker'
  ), days as (
    select d::date as day
      from generate_series((select min(day) from hackers)::timestamp,
                           greatest((select max(day) from hackers), v_today)::timestamp, interval '1 day') as d
  ), per_day as (
    select days.day, count(h.day)::integer as n
      from days
      left join hackers h on h.day = days.day
     group by days.day
  ), accounts as (
    select u.id
      from auth.users u
     where (u.created_at >= v_start
            or u.last_sign_in_at >= v_start
            or exists (select 1 from public.applications a where a.event_id = v_event and a.user_id = u.id))
       and (not exists (select 1 from public.event_roles r where r.user_id = u.id and r.role = 'organizer')
            or exists (select 1 from public.applications a where a.event_id = v_event and a.user_id = u.id))
       and lower(btrim(coalesce(u.email, ''))) not like '%@example.com'
       and lower(btrim(coalesce(u.email, ''))) not like '%@loadtest.example.com'
  )
  select jsonb_build_object(
    'event', (select e.code from public.events e where e.id = v_event),
    'generated_at', now(),
    'hackers', (select count(*) from hackers),
    'schools', (select count(distinct lower(btrim(school))) from hackers where btrim(coalesce(school, '')) <> ''),
    'first_time', (select count(*) from hackers where hackathon_experience = 'This will be my first'),
    'attended_before', (select count(*) from hackers where attended_before),
    'countries', (select count(distinct lower(btrim(country_of_residence))) from hackers where btrim(coalesce(country_of_residence, '')) <> ''),
    'mentors_judges', (select count(*) from submitted where applicant_type in ('mentor', 'judge', 'hybrid')),
    'accounts', (select count(*) from accounts),
    'accounts_submitted', (select count(*) from accounts u
                            where exists (select 1 from public.applications a
                                           where a.event_id = v_event and a.user_id = u.id and a.status <> 'draft')),
    'top_schools', public.public_stats_buckets((select array_agg(school) from hackers), 10),
    'levels', public.public_stats_buckets((select array_agg(level_of_study) from hackers), 20),
    'majors', public.public_stats_buckets((select array_agg(major) from hackers), 10),
    'graduation_years', public.public_stats_buckets((select array_agg(graduation_year) from hackers), 20),
    'food', public.public_stats_tags((select array_agg(suggested_food) from hackers), '{
        "Boba": "boba|bubble ?tea|milk ?tea|hey ?tea|tiger sugar|sharetea|chagee|yuntea|labora|wushiland|omomo|tapioca|kung fu tea|gong cha|presotea",
        "Pizza": "pizza",
        "Chipotle": "chipotle",
        "Tacos & burritos": "taco|burrito|quesadilla|nacho|mexican|carne asada|birria|tamale|chilaquiles",
        "Poke bowls": "pok[eé][[:>:]]|pok[eé] ?bowl",
        "Sushi": "sushi|onigiri|musubi",
        "Mediterranean & shawarma": "shawarma|[[:<:]]cava[[:>:]]|falafel|gyro|mediterranean|hummus|kebab|halal",
        "Indian food": "biri?y?ani|samosa|indian|curry|tikka|naan|dosa|paneer|butter chicken|pani ?puri|desi|chaat",
        "Chicken & wings": "fried chicken|hot chicken|wings|raising cane|[[:<:]]canes[[:>:]]|chick-?fil-?a|chick fi|popeyes|tenders|nuggets|kfc|karaa?ge|jollibee|chickenjoy|[[:<:]]bhc[[:>:]]|wingstop",
        "Burgers": "burger|in[ -]?n[ -]?out|shake shack|sliders",
        "Sandwiches": "sandw|banh mi|subway|[[:<:]]ike.?s[[:>:]]|[[:<:]]subs?[[:>:]]|hoagie|panini|uncrustable",
        "Dumplings": "dumpling|[[:<:]]bao[[:>:]]|potsticker|dim sum|xiao long|[[:<:]]xlb[[:>:]]|gyoza|pelmeni|[[:<:]]momos?[[:>:]]",
        "Chinese food": "chinese|hot ?pot|fried rice|din tai fung|orange chicken|chow mein",
        "Panda Express": "panda",
        "Noodles & ramen": "ramen|noodle|[[:<:]]pho[[:>:]]|pad thai|udon|lo mein",
        "Pasta": "pasta|mac (and|n|&) cheese|spaghetti|lasagna|alfredo",
        "Matcha": "matcha",
        "Coffee": "coffee|latte|espresso|starbucks|cold brew|dunkin|philz",
        "Energy drinks": "red ?bull|celsius|monster|energy drink|alani|ghost energy|[[:<:]]bang[[:>:]]",
        "Drinks & soda": "coke|soda|sprite|electrolyte|gatorade|smoothie|juice|lemonade|liquid iv|chocolate milk|hot chocolate",
        "Desserts": "cookie|pizookie|ice ?cream|dessert|[[:<:]]cakes?[[:>:]]|cupcake|donut|doughnut|brownie|crumbl|churro|mochi|somi|crepe|froyo|frozen yog|baklava|banana bread|pastr|gelato",
        "Açaí bowls": "a[cç]a[ií]",
        "Breakfast": "pancake|french toast|breakfast|bagel|waffle|croissant",
        "Fruit": "fruit|mango|strawberr|watermelon|[[:<:]]grapes?[[:>:]]|[[:<:]]apples?[[:>:]]|berries",
        "Snacks & chips": "chips|snack|takis|cheetos|candy|popcorn|pretzel|doritos|hot fries|trail mix|granola",
        "Korean food": "korean|kbbq|bibimbap|tteok|bulgogi|kimchi|corn ?dog",
        "Thai food": "thai"
      }'::jsonb, 15),
    'activities', public.public_stats_tags((select array_agg(suggested_activity) from hackers), '{
        "Smash Bros": "smash",
        "Mario Kart": "mario ?kart",
        "Poker": "poker",
        "Karaoke": "karaoke",
        "Run & races": "[[:<:]][0-9]+ ?k[[:>:]]|marathon|[[:<:]]run|sprint|[[:<:]]races?[[:>:]]|relay|[[:<:]]mile[[:>:]]",
        "Chess": "chess",
        "Board & card games": "board ?game|card ?game|mahjong|[[:<:]]uno[[:>:]]|catan|monopoly|spoons|exploding kittens|blackjack|[[:<:]]cards[[:>:]]|sudoku|bingo|housie",
        "Party games": "impost[eo]r|among us|pictionary|charades|mafia|werewolf|salem|skribbl|party game",
        "Other video games": "fifa|clash|brawl stars|league|valorant|fortnite|krillion|puffer|[[:<:]]gta|mario party|jackbox|roblox|minecraft|rocket league|overwatch|tekken|street fighter|gang beasts|video ?game|call of duty|geoguessr|dead by daylight|speedrun|minesweeper|[[:<:]]ddr[[:>:]]|tetris|nintendo",
        "Basketball": "basketball|half ?court|three ?point|[[:<:]]3 ?pt",
        "Pickleball": "pickle ?ball",
        "Ping pong & foosball": "ping ?pong|table tennis|foosball|air hockey",
        "Trivia & quizzes": "trivia|jeopardy|kahoot|quiz|fermi",
        "Eating contests": "eating (contest|competition|challenge)|hot ?dog eating|pie eating|hot ones",
        "Movie night": "movie|[[:<:]]films?[[:>:]]",
        "Hikes & beach": "hike|hiking|bonfire|beach",
        "Scavenger hunt": "scavenger|treasure hunt",
        "Workshops & talks": "workshop|arduino|esp32|lightning talk|[[:<:]]class(es)?[[:>:]]|live coding|[[:<:]]panel",
        "Arts & crafts": "slime|paint|bracelet|[[:<:]]crafts?[[:>:]]|crafting|drawing|pottery|origami|tie ?dye|knit|crochet|lego",
        "Sports": "soccer|volleyball|spikeball|badminton|frisbee|dodgeball|tug of war|football|sports|golf|bouldering|climbing|[[:<:]]tag[[:>:]]",
        "Fitness challenges": "push ?-?ups?|pull ?-?ups?|dead ?hang|yoga|plank|workout",
        "Coding contests": "coding (contest|competition|challenge)|speed coding|typing|debug|leetcode|code golf|competitive programming|cursed ui",
        "Raffles": "raffle|giveaway",
        "Speed networking": "speed dating|speed friending|networking|ice ?break|get to know",
        "Music & talent show": "[[:<:]]dj[[:>:]]|rave|mosh|playlist|music|concert|air guitar|talent show"
      }'::jsonb, 15),
    'per_day', coalesce((
      select jsonb_agg(jsonb_build_object('date', to_char(day, 'YYYY-MM-DD'), 'count', n, 'total', total) order by day)
        from (select day, n, sum(n) over (order by day)::integer as total from per_day) running
    ), '[]'::jsonb)
  ) into v_result;

  return v_result;
end $$;

revoke all on function public.public_event_stats(text) from public, anon, authenticated;
grant execute on function public.public_event_stats(text) to anon, authenticated, service_role;
