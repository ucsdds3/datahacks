-- Organizers can withdraw an application without sending a rejection, and edit
-- an application's details from the console (Mohak, 2026-12-04).
--
-- 1. Withdrawn is a status of its own: applications.status = 'withdrawn'.
--    withdraw_application(event, id, reason) sets it and keeps the status it
--    had in withdrawn_from_status; restore_application(event, id) puts that
--    back. Organizers of the application's event only. New columns:
--      withdrawn_at            when (set exactly when status = 'withdrawn')
--      withdrawn_by            which organizer
--      withdraw_reason         optional, one line, at most 500 characters
--      withdrawn_from_status   the status a restore goes back to
--    Since it's a status, everything that goes by status already leaves them
--    out: accepted-only roles (promote_accepted takes the role away, and gives
--    it back on a restore), the check-in roster (upsert_attendee drops the row
--    unless they've checked in, and a restore makes a new row with a new
--    code, as re-accepting does), the mentor roster, the event-day waitlist,
--    the "we've received your application" email, decision emails and passes.
--    Recreated with one change each:
--      stage_decisions     a withdrawn application comes back in a new
--                          "withdrawn" list (like "drafts") and keeps its decision
--      release_decisions   never releases a withdrawn application, so a staged
--                          decision waits until it's restored
--      applications_mlh_consent  a restore to submitted isn't a new submission,
--                          so it doesn't need MLH's checkboxes
--
-- 2. Organizer edits. The "applications staff update" policy let an organizer
--    change any column through the API, email, user_id and resume_path
--    included: setting an unlinked application's email to someone else's
--    address and accepting it linked that person's account (promote_accepted).
--    applications_withdraw_and_edit_guard now refuses, for API requests:
--      - any change to user_id;
--      - from anyone but the applicant (so, an organizer): email, event_id,
--        resume_path, status, decision, decision_released_at,
--        decision_emailed_at, decided_by, decided_at, decision_version,
--        created_at, submitted_at.
--    Decisions keep going through stage_decisions and release_decisions, and
--    withdrawing through the functions above. They run as the function's
--    owner, like the service role and the SQL editor, which aren't limited.
--    An organizer's change stamps edited_at and edited_by (not when it only
--    touches the event-day waitlist columns the Day-of page writes).
--    withdrawn_* and edited_* can't be written through the API at all.
--
-- 3. SELECT is granted column by column (20261109180000_decisions_private.sql).
--    withdrawn_at and edited_at get it like every column; withdrawn_by,
--    withdraw_reason, withdrawn_from_status and edited_by don't, since an
--    applicant can read their own row. Organizers read them through
--    withdrawals_and_edits(event).
--
-- Additive: nullable columns, a wider status check, two new checks, new
-- functions and a trigger, and the three functions above recreated.

-- 1. Columns ------------------------------------------------------------------

alter table public.applications
  add column if not exists withdrawn_at timestamptz,
  add column if not exists withdrawn_by uuid references auth.users(id) on delete set null,
  add column if not exists withdraw_reason text,
  add column if not exists withdrawn_from_status text,
  add column if not exists edited_at timestamptz,
  add column if not exists edited_by uuid references auth.users(id) on delete set null;

alter table public.applications drop constraint if exists application_status_check;
alter table public.applications add constraint application_status_check check (status in
  ('draft', 'submitted', 'accepted', 'waitlisted', 'rejected', 'withdrawn'));

-- Withdrawn exactly when withdrawn_at is set, always with a status to go back to.
alter table public.applications drop constraint if exists application_withdrawn_check;
alter table public.applications add constraint application_withdrawn_check check (
  case when status = 'withdrawn'
       then withdrawn_at is not null and withdrawn_from_status is not null
            and withdrawn_from_status in ('draft', 'submitted', 'accepted', 'waitlisted', 'rejected')
       else withdrawn_at is null and withdrawn_by is null and withdraw_reason is null and withdrawn_from_status is null
  end);

alter table public.applications drop constraint if exists application_withdraw_reason_check;
alter table public.applications add constraint application_withdraw_reason_check check (withdraw_reason is null
  or (char_length(withdraw_reason) <= 500 and withdraw_reason !~ '[\x01-\x1f\x7f]'));

comment on column public.applications.withdrawn_at is
  'When an organizer withdrew the application (status withdrawn). Set by withdraw_application only.';
comment on column public.applications.withdrawn_by is
  'The organizer who withdrew it. Organizers read it through withdrawals_and_edits.';
comment on column public.applications.withdraw_reason is
  'Optional note from the organizer who withdrew it. Organizers only (withdrawals_and_edits).';
comment on column public.applications.withdrawn_from_status is
  'The status before it was withdrawn; restore_application puts it back.';
comment on column public.applications.edited_at is
  'When an organizer last changed the application through the API.';
comment on column public.applications.edited_by is
  'The organizer who last changed it. Organizers read it through withdrawals_and_edits.';

grant select (withdrawn_at, edited_at) on table public.applications to anon, authenticated;


-- 2. The guard ------------------------------------------------------------------

-- Not security definer, on purpose: current_user is the caller's API role, as
-- in applications_guard_waitlist. Inside security-definer functions it's the
-- function's owner, and those are let through. Named to run after the other
-- BEFORE triggers (they fire in name order), so it sees the row they settled.
create or replace function public.applications_withdraw_and_edit_guard() returns trigger
  language plpgsql
  set search_path to 'public'
as $$
declare
  -- What the Day-of page writes as it offers spots: not an edit of the application.
  v_not_edits constant text[] := array['waitlist_opt_in_at', 'waitlist_offered_at', 'waitlist_offer_expires_at',
                                       'waitlist_offer_emailed_at', 'no_show_at', 'updated_at', 'edited_at', 'edited_by'];
begin
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.withdrawn_at          := null;
    new.withdrawn_by          := null;
    new.withdraw_reason       := null;
    new.withdrawn_from_status := null;
    new.edited_at             := null;
    new.edited_by             := null;
    return new;
  end if;

  new.withdrawn_at          := old.withdrawn_at;
  new.withdrawn_by          := old.withdrawn_by;
  new.withdraw_reason       := old.withdraw_reason;
  new.withdrawn_from_status := old.withdrawn_from_status;
  new.edited_at             := old.edited_at;
  new.edited_by             := old.edited_by;

  -- Only signing up links an account (link_staff_applications, promote_accepted).
  if new.user_id is distinct from old.user_id then
    raise exception 'An application''s account can''t be changed.' using errcode = 'insufficient_privilege';
  end if;

  -- The applicant's own row: row-level security limits them to their draft,
  -- and the other guards keep the rest.
  if auth.uid() is not null and old.user_id = auth.uid() then
    return new;
  end if;

  -- Anyone else reaching a row here is an organizer of its event (RLS).
  if new.email is distinct from old.email
     or new.event_id is distinct from old.event_id
     or new.resume_path is distinct from old.resume_path
     or new.status is distinct from old.status
     or new.decision is distinct from old.decision
     or new.decision_released_at is distinct from old.decision_released_at
     or new.decision_emailed_at is distinct from old.decision_emailed_at
     or new.decided_by is distinct from old.decided_by
     or new.decided_at is distinct from old.decided_at
     or new.decision_version is distinct from old.decision_version
     or new.created_at is distinct from old.created_at
     or new.submitted_at is distinct from old.submitted_at then
    raise exception 'Organizers can''t change an application''s email, account, event, resume, status or decision directly.'
      using errcode = 'insufficient_privilege';
  end if;

  if (to_jsonb(new) - v_not_edits) is distinct from (to_jsonb(old) - v_not_edits) then
    new.edited_at := now();
    new.edited_by := auth.uid();
  end if;
  return new;
end $$;

revoke all on function public.applications_withdraw_and_edit_guard() from public, anon;
grant execute on function public.applications_withdraw_and_edit_guard() to authenticated, service_role;

drop trigger if exists applications_withdraw_and_edit_guard on public.applications;
create trigger applications_withdraw_and_edit_guard before insert or update on public.applications
  for each row execute function public.applications_withdraw_and_edit_guard();


-- 3. Withdraw, restore and the organizers' read ---------------------------------

-- Withdraws one application. Nobody is emailed. Withdrawing one that's already
-- withdrawn changes nothing (the first reason stays). Returns
-- { id, status, withdrawn_at, already }.
create or replace function public.withdraw_application(p_event_id uuid, p_application_id uuid, p_reason text default null)
  returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  a        public.applications%rowtype;
  v_reason text := nullif(btrim(regexp_replace(coalesce(p_reason, ''), '[\x01-\x1f\x7f]+', ' ', 'g')), '');
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if char_length(v_reason) > 500 then
    raise exception 'Keep the reason to 500 characters.' using errcode = 'invalid_parameter_value';
  end if;

  select * into a from public.applications where id = p_application_id and event_id = p_event_id for update;
  if not found or not public.is_event_staff(a.event_id) then
    raise exception 'That application isn''t at this event.' using errcode = 'no_data_found';
  end if;
  if a.status = 'withdrawn' then
    return jsonb_build_object('id', a.id, 'status', a.status, 'withdrawn_at', a.withdrawn_at, 'already', true);
  end if;

  update public.applications
     set status = 'withdrawn',
         withdrawn_from_status = a.status,
         withdrawn_at = now(),
         withdrawn_by = auth.uid(),
         withdraw_reason = v_reason
   where id = a.id
  returning * into a;
  return jsonb_build_object('id', a.id, 'status', a.status, 'withdrawn_at', a.withdrawn_at, 'already', false);
end $$;

-- Puts a withdrawn application back to the status it had. The usual triggers
-- do the rest (an acceptance gets its role and a check-in code again). One
-- that isn't withdrawn is left alone. Returns { id, status, already }.
create or replace function public.restore_application(p_event_id uuid, p_application_id uuid)
  returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  a public.applications%rowtype;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;

  select * into a from public.applications where id = p_application_id and event_id = p_event_id for update;
  if not found or not public.is_event_staff(a.event_id) then
    raise exception 'That application isn''t at this event.' using errcode = 'no_data_found';
  end if;
  if a.status is distinct from 'withdrawn' then
    return jsonb_build_object('id', a.id, 'status', a.status, 'already', true);
  end if;

  update public.applications
     set status = a.withdrawn_from_status,
         withdrawn_from_status = null,
         withdrawn_at = null,
         withdrawn_by = null,
         withdraw_reason = null
   where id = a.id
  returning * into a;
  return jsonb_build_object('id', a.id, 'status', a.status, 'already', false);
end $$;

-- Who withdrew or last edited each application, and why it was withdrawn:
-- the columns applicants can't read. Only rows with either. One jsonb value,
-- so the API's 1,000-row cap doesn't apply.
create or replace function public.withdrawals_and_edits(p_event_id uuid) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', a.id,
             'withdrawn_at', a.withdrawn_at,
             'withdrawn_by', lower(w.email),
             'withdraw_reason', a.withdraw_reason,
             'withdrawn_from_status', a.withdrawn_from_status,
             'edited_at', a.edited_at,
             'edited_by', lower(e.email)) order by a.id)
      from public.applications a
      left join auth.users w on w.id = a.withdrawn_by
      left join auth.users e on e.id = a.edited_by
     where a.event_id = p_event_id
       and (a.withdrawn_at is not null or a.edited_at is not null)
  ), '[]'::jsonb);
end $$;

revoke all on function public.withdraw_application(uuid, uuid, text) from public, anon;
revoke all on function public.restore_application(uuid, uuid) from public, anon;
revoke all on function public.withdrawals_and_edits(uuid) from public, anon;
grant execute on function public.withdraw_application(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.restore_application(uuid, uuid) to authenticated, service_role;
grant execute on function public.withdrawals_and_edits(uuid) to authenticated, service_role;


-- 4. Decisions skip withdrawn applications ---------------------------------------

-- As in 20261109180000_decisions_private.sql, plus: a withdrawn application
-- comes back in "withdrawn" and keeps its decision (cleared or not).
create or replace function public.stage_decisions(
  p_event_id uuid, p_ids uuid[], p_decision text, p_versions integer[] default null
) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_updated   jsonb := '[]'::jsonb;
  v_conflicts jsonb := '[]'::jsonb;
  v_drafts    jsonb := '[]'::jsonb;
  v_withdrawn jsonb := '[]'::jsonb;
  v_missing   jsonb := '[]'::jsonb;
  x           record;
  a           public.applications%rowtype;
  v_by        text;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if p_decision is not null and p_decision not in ('accepted', 'waitlisted', 'rejected') then
    raise exception 'Unknown decision "%".', p_decision using errcode = 'invalid_parameter_value';
  end if;
  if p_versions is not null and cardinality(p_versions) <> cardinality(p_ids) then
    raise exception 'Send one version per application.' using errcode = 'invalid_parameter_value';
  end if;
  if cardinality(p_ids) > 1000 then
    raise exception 'At most 1,000 applications at a time.' using errcode = 'invalid_parameter_value';
  end if;

  -- In id order, so two organizers' bulk changes lock rows in the same order.
  for x in
    select distinct on (u.id) u.id, u.v
      from unnest(p_ids, coalesce(p_versions, array[]::integer[])) as u(id, v)
     where u.id is not null
     order by u.id
  loop
    select * into a from public.applications where id = x.id and event_id = p_event_id for update;
    if not found then
      v_missing := v_missing || to_jsonb(x.id);
    elsif a.status = 'withdrawn' then
      v_withdrawn := v_withdrawn || to_jsonb(x.id);
    elsif a.status = 'draft' and p_decision is not null then
      v_drafts := v_drafts || to_jsonb(x.id);
    elsif x.v is not null and a.decision_version <> x.v then
      select lower(email) into v_by from auth.users where id = a.decided_by;
      v_conflicts := v_conflicts || jsonb_build_object(
        'id', a.id, 'decision', a.decision, 'decided_by', v_by,
        'decided_at', a.decided_at, 'version', a.decision_version);
    elsif a.decision is not distinct from p_decision then
      v_updated := v_updated || jsonb_build_object('id', a.id, 'version', a.decision_version);
    else
      update public.applications set decision = p_decision where id = a.id
        returning * into a;
      v_updated := v_updated || jsonb_build_object('id', a.id, 'version', a.decision_version);
    end if;
  end loop;

  return jsonb_build_object('updated', v_updated, 'conflicts', v_conflicts, 'drafts', v_drafts,
                            'withdrawn', v_withdrawn, 'missing', v_missing);
end $$;

revoke all on function public.stage_decisions(uuid, uuid[], text, integer[]) from public, anon;
grant execute on function public.stage_decisions(uuid, uuid[], text, integer[]) to authenticated, service_role;

-- As in 20261109180000_decisions_private.sql, plus: never a withdrawn application.
create or replace function public.release_decisions(
  p_event_id uuid, p_ids uuid[] default null, p_versions integer[] default null
) returns table(application_id uuid, email text, first_name text, applicant_type text, status text)
  language plpgsql security definer
  set search_path to 'public'
as $$
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if p_ids is not null and p_versions is not null and cardinality(p_versions) <> cardinality(p_ids) then
    raise exception 'Send one version per application.' using errcode = 'invalid_parameter_value';
  end if;

  return query
  with wanted as (
    select u.id, u.v
      from unnest(coalesce(p_ids, array[]::uuid[]), coalesce(p_versions, array[]::integer[])) as u(id, v)
  ),
  released as (
    update public.applications a
       set status = a.decision,
           decision_released_at = now(),
           decision_emailed_at = null
     where a.event_id = p_event_id
       and a.decision is not null
       and a.status is distinct from a.decision
       and a.status not in ('draft', 'withdrawn')
       and (p_ids is null or exists (
             select 1 from wanted w
              where w.id = a.id and (w.v is null or w.v = a.decision_version)))
    returning a.id, a.email, a.first_name, a.applicant_type, a.status, a.user_id
  )
  select r.id, coalesce(nullif(btrim(r.email), ''), p.email), r.first_name, r.applicant_type, r.status
    from released r
    left join public.profiles p on p.id = r.user_id;
end;
$$;

revoke all on function public.release_decisions(uuid, uuid[], integer[]) from public, anon;
grant execute on function public.release_decisions(uuid, uuid[], integer[]) to authenticated, service_role;


-- 5. A restore isn't a new submission (MLH) ---------------------------------------

-- As in 20261109230000_mlh_consent.sql, except the switch's check skips a
-- withdrawn application put back to submitted (restore_application): it was
-- submitted before, and hackers who applied before MLH aren't blocked.
create or replace function public.applications_mlh_consent() returns trigger
  language plpgsql
  set search_path to 'public'
as $$
declare
  v_api boolean := current_user in ('anon', 'authenticated');
begin
  new.mlh_code_of_conduct := coalesce(new.mlh_code_of_conduct, false);
  new.mlh_data_sharing    := coalesce(new.mlh_data_sharing, false);
  new.mlh_emails_opt_in   := coalesce(new.mlh_emails_opt_in, false);

  -- Only the applicant gives consent. Anyone else's API request keeps what's there.
  if v_api and auth.uid() is distinct from new.user_id then
    if tg_op = 'INSERT' then
      new.mlh_code_of_conduct := false;
      new.mlh_data_sharing    := false;
      new.mlh_emails_opt_in   := false;
    else
      new.mlh_code_of_conduct := old.mlh_code_of_conduct;
      new.mlh_data_sharing    := old.mlh_data_sharing;
      new.mlh_emails_opt_in   := old.mlh_emails_opt_in;
    end if;
  end if;

  -- When each was given: cleared when withdrawn (a draft unticked, or the
  -- emails opt-out). For API requests, the server's clock, kept once given.
  -- Without an API role (SQL editor, service role, agree_to_mlh) a time that's
  -- there is kept or can be corrected by hand; a missing one is now().
  new.mlh_code_of_conduct_at := case
    when not new.mlh_code_of_conduct then null
    when v_api and tg_op = 'UPDATE' and old.mlh_code_of_conduct then old.mlh_code_of_conduct_at
    when v_api then now()
    else coalesce(new.mlh_code_of_conduct_at, now()) end;
  new.mlh_data_sharing_at := case
    when not new.mlh_data_sharing then null
    when v_api and tg_op = 'UPDATE' and old.mlh_data_sharing then old.mlh_data_sharing_at
    when v_api then now()
    else coalesce(new.mlh_data_sharing_at, now()) end;
  new.mlh_emails_opt_in_at := case
    when not new.mlh_emails_opt_in then null
    when v_api and tg_op = 'UPDATE' and old.mlh_emails_opt_in then old.mlh_emails_opt_in_at
    when v_api then now()
    else coalesce(new.mlh_emails_opt_in_at, now()) end;

  -- The switch: submitting a hacker application needs both required agreements.
  if new.applicant_type = 'hacker'
     and new.status = 'submitted'
     and (tg_op = 'INSERT' or old.status not in ('submitted', 'withdrawn'))
     and not (new.mlh_code_of_conduct and new.mlh_data_sharing)
     and exists (select 1 from public.events e where e.id = new.event_id and e.mlh_required) then
    raise exception 'To apply, agree to the MLH Code of Conduct and to sharing your application with MLH (the MLH checkboxes).'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

revoke all on function public.applications_mlh_consent() from public, anon;
grant execute on function public.applications_mlh_consent() to authenticated, service_role;
