-- Check-in with smart glasses (Mentra Live). The miniapp is
-- packages/glasses-checkin; the server half is supabase/functions/glasses-checkin.
--
-- An organizer adds a pair of glasses in the console (Day of → Glasses) and
-- gets a key, shown once. The glasses keep it and send each photo of a
-- check-in QR code to the glasses-checkin function, which reads the code and
-- calls glasses_check_in. That checks the person in through check_in_by_code
-- as the organizer who added the glasses, so the check-in log, "already
-- checked in" and retries all work as they do at the desk. Only a hash of the
-- key is kept.
--
-- A key stops working when its glasses are removed, when the organizer who
-- added them is no longer an organizer of the event, or a day after the event
-- ends.
--
--   add_glasses(event, name)          organizer: a new key -> { id, label, key }
--   glasses_list(event)               organizer: the event's glasses, newest first
--   remove_glasses(event, id)         organizer: its key stops working at once
--   glasses_hello(key)                service role: is the key live? -> { status, label, event_name }
--   glasses_check_in(key, code, id)   service role: check_in_by_code as the key's organizer

create table if not exists public.glasses (
  id           uuid primary key default gen_random_uuid(),
  event_id     uuid not null references public.events(id) on delete cascade,
  label        text not null check (char_length(label) between 1 and 40),
  key_sha256   text not null unique check (key_sha256 ~ '^[0-9a-f]{64}$'),
  added_by     uuid not null references public.profiles(id) on delete cascade,
  added_at     timestamptz not null default now(),
  last_used_at timestamptz,
  scans        integer not null default 0
);

comment on table public.glasses is
  'Smart glasses that can check people in (migration *_glasses_checkin.sql). Read and written only through the glasses functions.';

alter table public.glasses enable row level security;
revoke all on public.glasses from public, anon, authenticated;

create or replace function public.glasses_key_sha256(p_key text) returns text
  language sql immutable
  set search_path to 'public'
as $$
  select encode(sha256(convert_to(p_key, 'UTF8')), 'hex')
$$;

-- The live glasses for a key, or a row of nulls.
create or replace function public.glasses_for(p_key text) returns public.glasses
  language sql stable security definer
  set search_path to 'public'
as $$
  select g.*
    from public.glasses g
    join public.events e on e.id = g.event_id
   where p_key ~ '^dhg_[0-9a-f]{64}$'
     and g.key_sha256 = public.glasses_key_sha256(p_key)
     and (e.ends_at is null or now() < e.ends_at + interval '1 day')
$$;

create or replace function public.glasses_owner_is_organizer(g public.glasses) returns boolean
  language sql stable security definer
  set search_path to 'public'
as $$
  select exists (
    select 1 from public.event_roles er
     where er.event_id = g.event_id and er.user_id = g.added_by and er.role = 'organizer'
  )
$$;

create or replace function public.add_glasses(p_event_id uuid, p_label text default null) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  v_key   text := 'dhg_' || public.new_walk_in_token();
  v_label text := nullif(btrim(coalesce(p_label, '')), '');
  v_count int;
  g       public.glasses%rowtype;
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  perform pg_advisory_xact_lock(hashtext('glasses:' || p_event_id::text));
  select count(*) into v_count from public.glasses where event_id = p_event_id;
  if v_count >= 20 then
    raise exception 'An event can have 20 pairs of glasses at most. Remove one first.' using hint = 'limit';
  end if;
  v_label := coalesce(v_label, 'Glasses ' || (v_count + 1));
  if char_length(v_label) > 40 then
    raise exception 'Keep the name to 40 characters.' using hint = 'label';
  end if;
  insert into public.glasses (event_id, label, key_sha256, added_by)
  values (p_event_id, v_label, public.glasses_key_sha256(v_key), auth.uid())
  returning * into g;
  return jsonb_build_object('id', g.id, 'label', g.label, 'key', v_key);
end $$;

create or replace function public.glasses_list(p_event_id uuid) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', g.id, 'label', g.label, 'added_by_name', public.desk_name(g.added_by),
             'added_at', g.added_at, 'last_used_at', g.last_used_at, 'scans', g.scans)
           order by g.added_at desc)
      from public.glasses g
     where g.event_id = p_event_id
  ), '[]'::jsonb);
end $$;

create or replace function public.remove_glasses(p_event_id uuid, p_id uuid) returns boolean
  language plpgsql security definer
  set search_path to 'public'
as $$
begin
  if not public.is_event_staff(p_event_id) then
    raise exception 'Not authorized';
  end if;
  delete from public.glasses where id = p_id and event_id = p_event_id;
  return found;
end $$;

create or replace function public.glasses_hello(p_key text) returns jsonb
  language plpgsql stable security definer
  set search_path to 'public'
as $$
declare
  g public.glasses%rowtype := public.glasses_for(p_key);
begin
  if g.id is null then
    return jsonb_build_object('status', 'bad_key');
  end if;
  if not public.glasses_owner_is_organizer(g) then
    return jsonb_build_object('status', 'not_organizer');
  end if;
  return jsonb_build_object('status', 'ready', 'label', g.label,
                            'event_name', (select name from public.events where id = g.event_id));
end $$;

create or replace function public.glasses_check_in(p_key text, p_code text, p_scan_id text) returns jsonb
  language plpgsql security definer
  set search_path to 'public'
as $$
declare
  g        public.glasses%rowtype := public.glasses_for(p_key);
  v_claims text := current_setting('request.jwt.claims', true);
  v_sub    text := current_setting('request.jwt.claim.sub', true);
  v        jsonb;
begin
  if g.id is null then
    return jsonb_build_object('status', 'bad_key');
  end if;
  if not public.glasses_owner_is_organizer(g) then
    return jsonb_build_object('status', 'not_organizer');
  end if;

  -- check_in_by_code works for the signed-in organizer: for this one call, the
  -- request is the organizer who added the glasses.
  perform set_config('request.jwt.claims', jsonb_build_object('sub', g.added_by, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', g.added_by::text, true);
  v := public.check_in_by_code(g.event_id, p_code, null, p_scan_id, 'online');
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);

  update public.glasses set last_used_at = now(), scans = scans + 1 where id = g.id;
  return v || jsonb_build_object('glasses', g.label);
end $$;

revoke all on function public.glasses_key_sha256(text) from public, anon, authenticated;
revoke all on function public.glasses_for(text) from public, anon, authenticated;
revoke all on function public.glasses_owner_is_organizer(public.glasses) from public, anon, authenticated;
revoke all on function public.add_glasses(uuid, text) from public, anon;
revoke all on function public.glasses_list(uuid) from public, anon;
revoke all on function public.remove_glasses(uuid, uuid) from public, anon;
revoke all on function public.glasses_hello(text) from public, anon, authenticated;
revoke all on function public.glasses_check_in(text, text, text) from public, anon, authenticated;

grant execute on function public.add_glasses(uuid, text) to authenticated;
grant execute on function public.glasses_list(uuid) to authenticated;
grant execute on function public.remove_glasses(uuid, uuid) to authenticated;
grant execute on function public.glasses_hello(text) to service_role;
grant execute on function public.glasses_check_in(text, text, text) to service_role;
