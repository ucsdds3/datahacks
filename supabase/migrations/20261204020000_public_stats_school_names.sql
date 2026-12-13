-- The public live stats count each school once, however it's typed (Mohak, 2026-12-03): "UCSD", "UC San Diego"
-- and "University of California, San Diego" are one school, as on the organizer stats page.
--
-- public_stats_school_key(school) is the organizer page's schoolKey (src/organizer/stats.ts) in SQL: lowercase,
-- "&" as "and", anything but letters and digits as one space; a known nickname (NICKNAMES in
-- src/staff-portal/schoolSearch.ts, the ones that name one school) becomes that school; a leading "UC " or
-- "University of California at " reads as "University of California ". (Accents aren't folded here; the
-- organizer page folds them. Rare in school names.)
--
-- public_stats_school_name(key) is the list's name for a known school's key, so the bar reads "University of
-- California, San Diego" rather than whichever spelling is most common. Other schools keep their most common
-- spelling, as before.
--
-- public_event_stats: 'schools' counts distinct keys, and 'top_schools' groups by key. Everything else is
-- unchanged. Counts only, as before; the two helpers are service-role only like the others.

create or replace function public.public_stats_school_nicknames() returns jsonb
  language sql immutable
  set search_path to ''
as $$
  select '{
    "ucsd": "University of California, San Diego",
    "ucla": "University of California, Los Angeles",
    "ucb": "University of California, Berkeley",
    "cal": "University of California, Berkeley",
    "berkeley": "University of California, Berkeley",
    "uci": "University of California, Irvine",
    "ucsb": "University of California, Santa Barbara",
    "ucsc": "University of California, Santa Cruz",
    "ucd": "University of California, Davis",
    "ucr": "University of California, Riverside",
    "ucm": "University of California, Merced",
    "ucsf": "University of California, San Francisco",
    "sdsu": "San Diego State University",
    "usd": "University of San Diego",
    "sjsu": "San Jose State University",
    "sfsu": "San Francisco State University",
    "csulb": "California State University, Long Beach",
    "csuf": "California State University, Fullerton",
    "csun": "California State University, Northridge",
    "cpp": "California Polytechnic State University, Pomona",
    "slo": "California Polytechnic State University, San Luis Obispo",
    "usc": "University of Southern California",
    "caltech": "California Institute of Technology",
    "mit": "Massachusetts Institute of Technology",
    "cmu": "Carnegie Mellon University",
    "nyu": "New York University",
    "gt": "Georgia Institute of Technology",
    "georgia tech": "Georgia Institute of Technology",
    "gatech": "Georgia Institute of Technology",
    "umich": "University of Michigan",
    "uw": "University of Washington",
    "ut": "University of Texas at Austin",
    "ut austin": "University of Texas at Austin",
    "asu": "Arizona State University",
    "upenn": "University of Pennsylvania",
    "penn": "University of Pennsylvania",
    "ubc": "University of British Columbia",
    "uoft": "University of Toronto",
    "u of t": "University of Toronto",
    "mcgill": "McGill University",
    "waterloo": "University of Waterloo"
  }'::jsonb
$$;

create or replace function public.public_stats_text_key(p_text text) returns text
  language sql immutable
  set search_path to ''
as $$
  select btrim(regexp_replace(replace(lower(p_text), '&', ' and '), '[^a-z0-9]+', ' ', 'g'))
$$;

create or replace function public.public_stats_school_key(p_school text) returns text
  language sql immutable
  set search_path to ''
as $$
  with k as (select public.public_stats_text_key(p_school) as key)
  select coalesce(
           public.public_stats_text_key(public.public_stats_school_nicknames() ->> k.key),
           regexp_replace(regexp_replace(k.key, '^uc ', 'university of california '),
                          '^university of california at ', 'university of california '))
    from k
$$;

create or replace function public.public_stats_school_name(p_key text) returns text
  language sql immutable
  set search_path to ''
as $$
  select n.value
    from jsonb_each_text(public.public_stats_school_nicknames()) as n
   where public.public_stats_text_key(n.value) = p_key
   limit 1
$$;

revoke all on function public.public_stats_school_nicknames() from public, anon, authenticated;
revoke all on function public.public_stats_text_key(text) from public, anon, authenticated;
revoke all on function public.public_stats_school_key(text) from public, anon, authenticated;
revoke all on function public.public_stats_school_name(text) from public, anon, authenticated;
grant execute on function public.public_stats_school_nicknames() to service_role;
grant execute on function public.public_stats_text_key(text) to service_role;
grant execute on function public.public_stats_school_key(text) to service_role;
grant execute on function public.public_stats_school_name(text) to service_role;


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
    'schools', (select count(distinct public.public_stats_school_key(school)) from hackers where btrim(coalesce(school, '')) <> ''),
    'first_time', (select count(*) from hackers where hackathon_experience = 'This will be my first'),
    'attended_before', (select count(*) from hackers where attended_before),
    'countries', (select count(distinct lower(btrim(country_of_residence))) from hackers where btrim(coalesce(country_of_residence, '')) <> ''),
    'mentors_judges', (select count(*) from submitted where applicant_type in ('mentor', 'judge', 'hybrid')),
    'accounts', (select count(*) from accounts),
    'accounts_submitted', (select count(*) from accounts u
                            where exists (select 1 from public.applications a
                                           where a.event_id = v_event and a.user_id = u.id and a.status <> 'draft')),
    'top_schools', public.public_stats_buckets((
      -- Every spelling of a school under one name: the list's name for a known school, else its most common spelling.
      with typed as (
        select btrim(school) as v, public.public_stats_school_key(school) as k
          from hackers
         where btrim(coalesce(school, '')) <> ''
      ), named as (
        select k, coalesce(public.public_stats_school_name(k), mode() within group (order by v)) as label
          from typed
         group by k
      )
      select array_agg(named.label) from typed join named using (k)), 10),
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
