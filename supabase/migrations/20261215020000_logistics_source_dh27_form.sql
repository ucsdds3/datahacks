-- A third place hackers' event details can come from (Mohak, 2026-12-13):
--
-- applications.logistics_source   'dh27_form': the "DataHacks 2027: Event Details"
--                                 Google Form, sent to people who applied before
--                                 the application asked these itself
--                                 (scripts/import/dh27-form-logistics.mjs)
--
-- next to 'dh26_import' (last year's form) and 'applicant' (answered in the
-- portal). The import can't mark its rows until the check allows the value.
-- No existing row has it, so the check passes.
--
-- Widens one check; nothing else changes.

alter table public.applications drop constraint if exists application_logistics_source_check;
alter table public.applications add constraint application_logistics_source_check check (logistics_source is null
  or logistics_source in ('dh26_import', 'applicant', 'dh27_form'));

comment on column public.applications.logistics_source is
  'Where the logistics columns came from: dh26_import (last year''s form, prefilled), dh27_form (the DH27 event details Google Form) or applicant (answered in the portal).';
