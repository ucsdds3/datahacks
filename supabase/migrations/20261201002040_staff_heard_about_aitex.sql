-- Mentor/judge applications' "How did you hear about DataHacks?" gets "AITEX"
-- (Mohak, 2026-11-30), before "Other". The staff list is STAFF_HEARD_ABOUT in
-- src/staff-portal/formOptions.ts; hackers' options are unchanged.
--
-- Additive: the same check, widened, so every saved application still passes.
-- Ships in the same PR as the form: supabase-deploy and the Pages deploy both
-- run on merge, so for the minute or two before this lands a submit naming
-- AITEX would fail the check.

alter table public.applications drop constraint if exists application_heard_about_check;
alter table public.applications add constraint application_heard_about_check check (heard_about is null
  or (cardinality(heard_about) <= 20
      and case when applicant_type = 'hacker'
            then heard_about <@ array[
              'DS3 club or event', 'Email newsletter', 'Friend or word of mouth', 'Instagram', 'LinkedIn',
              'Major League Hacking (MLH)', 'Past DataHacks', 'Professor or class', 'Tabling on campus', 'Other']::text[]
            else heard_about <@ array[
              'MLH email', 'DataHacks Direct Reach-Out', 'UCSD''s The Basement', 'DataHacks Industry Sponsor',
              'Association with UCSD', 'IEEE Member', 'Word of Mouth', 'AI/Online Search', 'AITEX', 'Other']::text[]
          end));
