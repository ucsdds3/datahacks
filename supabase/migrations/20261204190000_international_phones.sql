-- Applicants' own phone numbers can be from abroad (Mohak, 2026-12-04):
--
-- applications.phone   "(858) 534-2230" for US/Canadian numbers, or "+" and 7-15
--                      digits with no spaces (E.164) for any other country
--
-- application_checks only allowed the US format, so a +90 or +44 number was
-- refused and the form told people to email us instead. This takes the same two
-- shapes as application_emergency_contact_phone_check (hacker_logistics). The
-- portal stores international numbers with the spaces taken out (storedPhone in
-- src/staff-portal/formFields.tsx) and the MCP server's toPhone does the same.
-- Every existing row is US format or null, so the check passes.
--
-- Widens one check; nothing else changes.

alter table public.applications drop constraint if exists application_phone_check;
alter table public.applications add constraint application_phone_check check (phone is null
  or phone ~ '^(\(\d{3}\) \d{3}-\d{4}|\+\d{7,15})$');

comment on column public.applications.phone is
  'Applicant''s phone, "(858) 534-2230" or "+" and 7-15 digits (E.164) for numbers abroad.';
