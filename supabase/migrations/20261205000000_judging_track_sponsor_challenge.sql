-- Judges from a DataHacks sponsor judge that sponsor's challenge, not a track
-- (Mohak, 2026-12-04). The staff form's "Which track would you be interested in
-- judging?" gets a sixth answer, sponsor_challenge, so they aren't made to pick
-- one of the five tracks. A sponsor's judge link (/apply/mentor-judge/?sponsor=)
-- picks it for them, and anyone can still change it.
--
-- Widens one check; nothing else changes.

alter table public.applications drop constraint if exists applications_judging_track_check;
alter table public.applications add constraint applications_judging_track_check check (
  judging_track is null
  or judging_track = any (array['social_good', 'biotech_life_sciences', 'defense_cybersecurity', 'finance', 'entertainment', 'sponsor_challenge'])
);
