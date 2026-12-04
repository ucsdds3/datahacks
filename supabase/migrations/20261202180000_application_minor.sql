-- Hacker applications ask for a minor, optional (Mohak, 2026-12-02):
--
-- applications.minor   "Minor", one line as typed; null when they left it blank
--
-- The hacker form and the MCP hacker tool ask it and never require it. Nullable,
-- not required by the database: mentors, judges, everyone who applied before this
-- and anyone without a minor have none. Not on the public stats page.
--
-- Like major (application_checks): at most 200 characters, comfortably above the
-- form's 150 (MAX_LENGTH.short in src/lib/applicantInput.ts), and no control
-- characters. Every existing row is null, so the check passes.
--
-- Additive: one nullable column with its check, plus the column SELECT grant every
-- applications column needs since decisions_private.

alter table public.applications
  add column if not exists minor text;

alter table public.applications drop constraint if exists application_minor_check;
alter table public.applications add constraint application_minor_check check (minor is null
  or (char_length(minor) <= 200 and minor !~ '[\x01-\x1f\x7f]'));

comment on column public.applications.minor is
  'Hackers: their minor, as typed. Optional on the form; null when blank, for mentors/judges and older rows.';

grant select (minor) on table public.applications to anon, authenticated;
