-- lookup_not_on_roster told the check-in desk that a withdrawn application was
-- "not_submitted" (a draft): the function predates the withdrawn status
-- (20261205020000_withdraw_and_edit.sql), so 'withdrawn' fell through to the
-- last case. The desk then read "application not submitted" for someone an
-- organizer had withdrawn.
--
-- Recreated with one new reason, 'withdrawn'; everything else is unchanged.
-- accept_walk_in already refuses a withdrawn application (not_eligible), and
-- a withdrawn person who had checked in still answers already_checked_in.
-- The check-in app shows a reason it doesn't know as a plain "Not on roster".
--
-- Safe to re-run.

create or replace function public.lookup_not_on_roster(p_event_id uuid, p_code_or_email text) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
declare
  v_q     text := btrim(coalesce(p_code_or_email, ''));
  v_app   public.applications%rowtype;
  v_att   public.attendees%rowtype;
  v_other text;
  v_reason text;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  if v_q = '' then
    raise exception 'Enter a check-in code or an email address.';
  end if;

  if position('@' in v_q) = 0 then
    -- A check-in code.
    select * into v_att from public.attendees where event_id = p_event_id and code = upper(v_q);
    if not found then
      select e.name into v_other from public.attendees t join public.events e on e.id = t.event_id
       where upper(t.code) = upper(v_q) limit 1;
      return jsonb_build_object('reason', case when v_other is null then 'unknown_code' else 'wrong_event' end,
                                'event_name', v_other);
    end if;
    select * into v_app from public.applications where id = v_att.application_id;
  else
    -- An email: the application's own, or the account's.
    select a.* into v_app
      from public.applications a
      left join public.profiles p on p.id = a.user_id
     where a.event_id = p_event_id
       and lower(v_q) in (lower(btrim(a.email)), lower(p.email))
     order by (a.applicant_type = 'hacker') desc, a.created_at
     limit 1;
    if not found then
      select e.name into v_other
        from public.applications a
        left join public.profiles p on p.id = a.user_id
        join public.events e on e.id = a.event_id
       where a.event_id <> p_event_id and lower(v_q) in (lower(btrim(a.email)), lower(p.email))
       order by e.starts_at desc nulls last
       limit 1;
      return jsonb_build_object('reason', case when v_other is null then 'never_applied' else 'wrong_event' end,
                                'event_name', v_other);
    end if;
    select * into v_att from public.attendees where application_id = v_app.id;
  end if;

  v_reason := case
    when v_att.checked_in_at is not null then 'already_checked_in'
    when v_app.id is null then 'on_roster'
    when v_app.status = 'accepted' and v_app.no_show_at is not null then 'no_show'
    when v_app.status = 'accepted' then 'on_roster'
    when v_app.status = 'waitlisted' then 'waitlisted'
    when v_app.status = 'rejected' then 'rejected'
    when v_app.status = 'withdrawn' then 'withdrawn'
    when v_app.status = 'submitted' then 'not_decided'
    else 'not_submitted'
  end;

  return jsonb_build_object(
    'reason', v_reason,
    'name', coalesce(nullif(btrim(concat_ws(' ', v_app.first_name, v_app.last_name)), ''), v_att.name, 'Unknown'),
    'status', v_app.status,
    'applicant_type', v_app.applicant_type,
    'application_id', v_app.id,
    'code', v_att.code,
    'opted_in', v_app.waitlist_opt_in_at is not null,
    'offered_at', v_app.waitlist_offered_at,
    'offer_expires_at', v_app.waitlist_offer_expires_at);
end $$;

revoke all on function public.lookup_not_on_roster(uuid, text) from public, anon;
grant execute on function public.lookup_not_on_roster(uuid, text) to authenticated, service_role;
