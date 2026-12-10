begin;

create table public.reading_streak_freeze (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled_from date not null,
  protected date[] not null default '{}',
  noticed date,
  count integer not null default 0,
  best integer not null default 0,
  active_until date,
  timezone text not null default 'UTC'
);
alter table public.reading_streak_freeze enable row level security;
revoke all on public.reading_streak_freeze from public, anon, authenticated;

-- У нас есть старые ключи дат без ведущего нуля.
create function public.reading_streak_date(value text)
returns date language plpgsql immutable set search_path = '' as $$
begin
  if value !~ '^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}$' then return null; end if;
  return make_date(split_part(value,'-',1)::int, split_part(value,'-',2)::int, split_part(value,'-',3)::int);
exception when datetime_field_overflow or invalid_datetime_format then return null;
end;
$$;
revoke all on function public.reading_streak_date(text) from public, anon, authenticated;

create function public.reading_streak_status(p_timezone text, p_notice boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  zone text;
  local_today date;
  freeze_row public.reading_streak_freeze%rowtype;
  st jsonb;
  legacy_last date;
  legacy_count integer := 0;
  best_count integer;
  run integer := 0;
  prev date;
  day date;
  missed date;
  week_start date;
  used_weeks date[];
  series_end date;
  show_notice boolean;
  read_yesterday boolean := false;
begin
  if owner_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select name into zone from pg_timezone_names where name = p_timezone limit 1;
  if zone is null then raise exception 'Invalid timezone' using errcode = '22023'; end if;
  local_today := (clock_timestamp() at time zone zone)::date;

  insert into public.reading_streak_freeze(user_id, enabled_from) values (owner_id, local_today - 1)
  on conflict (user_id) do nothing;
  -- Один владелец одновременно изменяет даты защиты и получает разовое сообщение.
  select * into freeze_row from public.reading_streak_freeze where user_id = owner_id for update;

  local_today := (clock_timestamp() at time zone zone)::date;
  select data -> 'streak' into st from public.user_state where user_id = owner_id;
  legacy_last := public.reading_streak_date(st->>'last');
  if coalesce(st->>'count','') ~ '^[0-9]{1,6}$' then legacy_count := least((st->>'count')::int, 36600); end if;
  best_count := freeze_row.best;
  if coalesce(st->>'best','') ~ '^[0-9]{1,6}$' then best_count := greatest(best_count, (st->>'best')::int); end if;
  select coalesce(array_agg(d - (extract(isodow from d)::int - 1)), '{}')
    into used_weeks from unnest(freeze_row.protected) as a(d);

  -- Сегодня обрабатывается и при незавершённой цели, чтобы защитить вчерашний пропуск.
  for day in
    select distinct d from (
      select public.reading_streak_date(value) as d
        from jsonb_array_elements_text(case when jsonb_typeof(st->'days') = 'array' then st->'days' else '[]'::jsonb end)
      union all
      select public.reading_streak_date(key)
        from jsonb_each(case when jsonb_typeof(st->'activity') = 'object' then st->'activity' else '{}'::jsonb end)
        where value->'done' = 'true'::jsonb
      union all
      select legacy_last - n from generate_series(0, greatest(1, legacy_count) - 1) as a(n)
        where legacy_last is not null and jsonb_typeof(st->'days') is distinct from 'array'
    ) as completed where d <= local_today
    order by d
  loop
    if day = prev + 2 then
      missed := prev + 1;
      week_start := missed - (extract(isodow from missed)::int - 1);
      if missed >= freeze_row.enabled_from and not (week_start = any(used_weeks)) then
        freeze_row.protected := array_append(freeze_row.protected, missed);
        used_weeks := array_append(used_weeks, week_start);
      end if;
    end if;
    if day = prev + 1 or (day = prev + 2 and (prev + 1) = any(freeze_row.protected)) then
      run := run + 1;
    else
      run := 1;
    end if;
    if day = local_today - 1 then read_yesterday := true; end if;
    best_count := greatest(best_count, run);
    prev := day;
  end loop;

  if prev = local_today - 2 then
    missed := prev + 1;
    week_start := missed - (extract(isodow from missed)::int - 1);
    if missed >= freeze_row.enabled_from and not (week_start = any(used_weeks)) then
      freeze_row.protected := array_append(freeze_row.protected, missed);
      used_weeks := array_append(used_weeks, week_start);
    end if;
  end if;
  series_end := prev + 1 + case when (prev + 1) = any(freeze_row.protected) then 1 else 0 end;
  show_notice := coalesce(p_notice and (local_today - 1) = any(freeze_row.protected)
    and freeze_row.noticed is distinct from local_today - 1 and prev >= local_today - 2
    and not read_yesterday, false);
  if show_notice then freeze_row.noticed := local_today - 1; end if;

  update public.reading_streak_freeze as f set
    protected = freeze_row.protected, noticed = freeze_row.noticed, best = best_count,
    count = run, active_until = series_end, timezone = zone
  where f.user_id = owner_id and
    (f.protected, f.noticed, f.best, f.count, f.active_until, f.timezone)
    is distinct from (freeze_row.protected, freeze_row.noticed, best_count, run, series_end, zone);

  return jsonb_build_object(
    'today', local_today, 'last', prev, 'protected', freeze_row.protected, 'count', case when series_end >= local_today then run else 0 end,
    'best', best_count, 'notice', show_notice
  );
end;
$$;
revoke all on function public.reading_streak_status(text, boolean) from public, anon;
grant execute on function public.reading_streak_status(text, boolean) to authenticated;

-- Публичный профиль по-прежнему возвращает только агрегаты.
create or replace function public.profile_public_summary(p_profile uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  p public.profiles%rowtype;
  st jsonb := '{}'::jsonb;
  s jsonb;
  profile_freeze public.reading_streak_freeze%rowtype;
  last_day date;
  current_count integer := 0;
  best_count integer := 0;
  fcount bigint;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into p from public.profiles where id = p_profile;
  if not found then return null; end if;
  select data into st from public.user_state where user_id = p_profile;
  st := coalesce(st, '{}'::jsonb);
  s := st -> 'streak';
  if coalesce(s->>'count','') ~ '^[0-9]{1,6}$' then current_count := least((s->>'count')::int,36600); end if;
  if coalesce(s->>'best','') ~ '^[0-9]{1,6}$' then best_count := least((s->>'best')::int,36600); end if;
  best_count := greatest(best_count,current_count);
  last_day := public.reading_streak_date(s->>'last');
  if last_day is null or last_day < (now() at time zone 'UTC')::date - 1
     or last_day > (now() at time zone 'UTC')::date + 1 then current_count := 0; end if;
  select * into profile_freeze from public.reading_streak_freeze where user_id = p_profile;
  if found then
    best_count := greatest(best_count, profile_freeze.best);
    if profile_freeze.active_until >= (now() at time zone profile_freeze.timezone)::date then
      current_count := greatest(current_count, profile_freeze.count);
    end if;
  end if;
  if p.friends_visible or p.id = auth.uid() then
    select count(*) into fcount from public.friendships where status='accepted' and p_profile in (requester,addressee);
  end if;
  return jsonb_build_object(
    'streak',current_count,'best',best_count,
    'friends_visible',p.friends_visible or p.id=auth.uid(),
    'friends_count',fcount,
    'saved_visible',p.saved_visible or p.id=auth.uid(),
    'likes_visible',p.likes_visible or p.id=auth.uid(),
    'comments_visible',p.comments_visible or p.id=auth.uid()
  );
end;
$$;
revoke all on function public.profile_public_summary(uuid) from public, anon;
grant execute on function public.profile_public_summary(uuid) to authenticated;

notify pgrst,'reload schema';
commit;
