-- Waivers recorded from DocuSign's "Completed" emails (Mohak, 2026-12-13).
--
-- The PowerForm doesn't tell us who signed, and the campus DocuSign account
-- gives us no API or webhook. DocuSign does email the form's owner a
-- "Completed: ..." notice for every signature, and the template's subject now
-- carries the signer's name and email. A small script in that mailbox
-- (scripts/waiver-inbox/Code.gs) reads those notices and calls
--
--   record_waiver_from_inbox(token, event code, signer email, signed at, note)
--
-- which records the waiver for the one accepted person at that event with that
-- email (application email or login email, any case). The email is the one
-- DocuSign verified by code before signing (Email Validation on the PowerForm).
--
-- The function is callable with the site's public key, so it checks a secret
-- token first: only its SHA-256 is stored (waiver_inbox_keys, readable by
-- nobody), and the token is 256 random bits, so the hash below is safe to
-- publish. To rotate: delete the row and insert a new hash.
--
-- It answers only a status word, never anything about the person. A person who
-- already has a waiver keeps the first one. The CSV import and the desk mark
-- keep working unchanged.
--
-- Additive: one table, one widened check, one function. Safe to re-run.

create table if not exists public.waiver_inbox_keys (
  token_sha256 text primary key check (token_sha256 ~ '^[0-9a-f]{64}$'),
  label        text not null,
  created_at   timestamptz not null default now()
);
comment on table public.waiver_inbox_keys is
  'SHA-256 of each secret that may call record_waiver_from_inbox. No one can read it through the API.';
alter table public.waiver_inbox_keys enable row level security;
revoke all on table public.waiver_inbox_keys from public, anon, authenticated;
grant all on table public.waiver_inbox_keys to service_role;

insert into public.waiver_inbox_keys (token_sha256, label)
values ('189e60b5cab9a49f295c5dbfbd4a6d3cd8afe082c45c23021b46be6fdc1b0a10', 'DocuSign completion emails, owner mailbox script')
on conflict do nothing;

alter table public.waivers drop constraint if exists waivers_source_check;
alter table public.waivers add constraint waivers_source_check
  check (source in ('docusign_embedded', 'docusign_import', 'docusign_inbox', 'manual'));
comment on column public.waivers.source is
  'docusign_embedded (edge function), docusign_import (PowerForm CSV import), docusign_inbox (DocuSign''s completion email), manual (desk saw the completion email).';

create or replace function public.record_waiver_from_inbox(
  p_token text, p_event_code text, p_email text, p_signed_at timestamptz default null, p_note text default null
) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_event  uuid;
  v_email  text := lower(btrim(coalesce(p_email, '')));
  v_signed timestamptz := least(coalesce(p_signed_at, now()), now());
  v_note   text := nullif(left(btrim(coalesce(p_note, '')), 500), '');
  v_users  uuid[];
  v_rows   int;
begin
  if p_token is null or char_length(p_token) < 32 or not exists (
    select 1 from public.waiver_inbox_keys
     where token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
  ) then
    raise exception 'Not authorized' using errcode = '42501';
  end if;

  select id into v_event from public.events where upper(code) = upper(btrim(coalesce(p_event_code, '')));
  if v_event is null then
    return jsonb_build_object('status', 'no_event');
  end if;
  if v_email = '' or char_length(v_email) > 320 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    return jsonb_build_object('status', 'bad_email');
  end if;

  -- Everyone accepted at this event, with a portal account, who uses this email.
  select array_agg(distinct a.user_id) into v_users
    from public.applications a
    left join public.profiles p on p.id = a.user_id
   where a.event_id = v_event
     and a.status = 'accepted'
     and a.user_id is not null
     and (lower(a.email) = v_email or lower(p.email) = v_email);

  if v_users is null then
    return jsonb_build_object('status', 'no_match');
  end if;
  if array_length(v_users, 1) > 1 then
    return jsonb_build_object('status', 'ambiguous');
  end if;

  insert into public.waivers (event_id, user_id, signed_at, envelope_id, source, recorded_by, note)
  values (v_event, v_users[1], v_signed, null, 'docusign_inbox', null, v_note)
  on conflict (event_id, user_id) do nothing;
  get diagnostics v_rows = row_count;
  return jsonb_build_object('status', case when v_rows > 0 then 'recorded' else 'already_on_file' end);
end $$;

revoke all on function public.record_waiver_from_inbox(text, text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.record_waiver_from_inbox(text, text, text, timestamptz, text) to anon, authenticated, service_role;
