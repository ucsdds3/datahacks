-- Unsent application answers are saved to the applicant's DataHacks account,
-- not the computer (Mohak, 2026-12-04). The hacker and mentor/judge forms kept
-- drafts in the browser's localStorage, and Sign out left them there, so on a
-- shared or library computer the next person could read someone's unsent
-- birthdate, phone, emergency contact and essays (security review). Now the
-- forms save to this table as people type, a draft opens on any device the
-- account signs in on, and Sign out deletes the browser's copy.
--
-- public.application_drafts   one row per account, event and form
--   user_id     the account (auth.users; deleted with it)
--   event_id    the event (deleted with it)
--   form        'hacker' or 'staff' (the mentor/judge form)
--   answers     the form's fields as typed: a JSON object under 64 KB
--   updated_at  set by the server on every save
--
-- Only the owner can read or change a draft. There is no organizer policy, no
-- anon grant, and tokens issued to OAuth clients (MCP, AI apps) are refused
-- too, so only the website's own sign-in reaches it. Organizer lists, counts,
-- CSVs, stats, public_event_stats, emails, decisions, MLH export, passes and
-- check-in all read applications, never this table, and no function reads it
-- (applications_clear_drafts below only deletes). Not applications rows with
-- status 'draft' on purpose: organizers see those (the console's Drafts tab and
-- counts), and public_event_stats counts their accounts.
--
-- A draft is never an application:
--   - Submitting is still an insert into applications, so
--     applications_require_open_event and every application check apply as
--     before. Nothing on the server turns a draft into an application, so a
--     draft for a closed event (allowed, and harmless) can't be submitted.
--   - When an account's application to an event goes in, its drafts for that
--     event are deleted in the same transaction: a failed submit keeps the
--     draft, a successful one leaves none behind.
--   - Once an account has applied to an event, it can't save a new draft for
--     it (say, from a second tab still open on the form).
--
-- New table, two trigger functions and their triggers; nothing else changes.

create table if not exists public.application_drafts (
  user_id    uuid not null references auth.users(id) on delete cascade,
  event_id   uuid not null references public.events(id) on delete cascade,
  form       text not null,
  answers    jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, event_id, form),
  constraint application_drafts_form_check check (form in ('hacker', 'staff')),
  constraint application_drafts_answers_check check (jsonb_typeof(answers) = 'object' and octet_length(answers::text) < 65536)
);

comment on table public.application_drafts is
  'Unsent application answers, readable only by their owner. Deleted when the application to that event goes in.';

alter table public.application_drafts enable row level security;

drop policy if exists application_drafts_select_own on public.application_drafts;
create policy application_drafts_select_own on public.application_drafts for select to authenticated
  using (user_id = auth.uid() and (auth.jwt() ->> 'client_id') is null);
drop policy if exists application_drafts_insert_own on public.application_drafts;
create policy application_drafts_insert_own on public.application_drafts for insert to authenticated
  with check (user_id = auth.uid() and (auth.jwt() ->> 'client_id') is null);
drop policy if exists application_drafts_update_own on public.application_drafts;
create policy application_drafts_update_own on public.application_drafts for update to authenticated
  using (user_id = auth.uid() and (auth.jwt() ->> 'client_id') is null)
  with check (user_id = auth.uid() and (auth.jwt() ->> 'client_id') is null);
drop policy if exists application_drafts_delete_own on public.application_drafts;
create policy application_drafts_delete_own on public.application_drafts for delete to authenticated
  using (user_id = auth.uid() and (auth.jwt() ->> 'client_id') is null);

-- Supabase grants new public tables to anon and authenticated by default.
revoke all on table public.application_drafts from public, anon, authenticated;
grant select, insert, update, delete on table public.application_drafts to authenticated;
grant all on table public.application_drafts to service_role;


-- On every save: the server's time, and no new draft once the account has
-- applied to the event. Security definer to see the application whatever the
-- caller can read.
create or replace function public.application_drafts_guard() returns trigger
  language plpgsql security definer
  set search_path to 'public'
as $$
begin
  if exists (select 1 from public.applications a
              where a.user_id = new.user_id and a.event_id = new.event_id and a.status <> 'draft') then
    raise exception 'This account has already applied to this event, so there''s no draft to save.'
      using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end $$;

revoke all on function public.application_drafts_guard() from public, anon, authenticated;
grant all on function public.application_drafts_guard() to service_role;

drop trigger if exists application_drafts_guard on public.application_drafts;
create trigger application_drafts_guard before insert or update on public.application_drafts
  for each row execute function public.application_drafts_guard();


-- An application that goes in (inserted, or a draft row submitted, or linked
-- to an account) takes its account's drafts for that event with it. One
-- application per account and event (applications_user_event_key), so both
-- forms' drafts go.
create or replace function public.applications_clear_drafts() returns trigger
  language plpgsql security definer
  set search_path to 'public'
as $$
begin
  if new.user_id is not null and new.status <> 'draft'
     and (tg_op = 'INSERT' or old.status = 'draft' or old.user_id is distinct from new.user_id) then
    delete from public.application_drafts d
     where d.user_id = new.user_id and d.event_id = new.event_id;
  end if;
  return null;
end $$;

revoke all on function public.applications_clear_drafts() from public, anon, authenticated;
grant all on function public.applications_clear_drafts() to service_role;

drop trigger if exists applications_clear_drafts on public.applications;
create trigger applications_clear_drafts after insert or update of status, user_id on public.applications
  for each row execute function public.applications_clear_drafts();
