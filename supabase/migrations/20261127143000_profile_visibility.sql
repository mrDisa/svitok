-- Публичные разделы профиля. user_state по-прежнему закрыт RLS.
-- Выполнить один раз до публикации клиента v87.
begin;
alter table public.profiles
  add column if not exists saved_visible boolean not null default false,
  add column if not exists likes_visible boolean not null default true,
  add column if not exists comments_visible boolean not null default true;
alter table public.profiles alter column friends_visible set default false;
-- Старые значения true могли быть не осознанным выбором, а старым default.
-- Друзья и избранное закрываются, владелец может явно открыть их в настройках.
update public.profiles set friends_visible = false, saved_visible = false;
-- Не отменяем ранее установленные запреты на лайки/комментарии.
update public.profiles p set
  likes_visible = case when u.data #> '{privacy,likes}' = 'false'::jsonb then false else p.likes_visible end,
  comments_visible = case when u.data #> '{privacy,comments}' = 'false'::jsonb then false else p.comments_visible end
from public.user_state u where u.user_id = p.id;
grant update (saved_visible, likes_visible, comments_visible, friends_visible) on public.profiles to authenticated;

-- Только агрегаты серии. Даты, история, дневная цель, планы и прочие поля
-- user_state не возвращаются ни одному клиенту через этот RPC.
create or replace function public.profile_public_summary(p_profile uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  p public.profiles%rowtype;
  st jsonb := '{}'::jsonb;
  s jsonb;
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
  begin
    if coalesce(s->>'last','') ~ '^[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}$' then
      last_day := make_date(split_part(s->>'last','-',1)::int,split_part(s->>'last','-',2)::int,split_part(s->>'last','-',3)::int);
    end if;
  exception when datetime_field_overflow or invalid_datetime_format then last_day := null;
  end;
  if last_day is null or last_day < (now() at time zone 'UTC')::date - 1
     or last_day > (now() at time zone 'UTC')::date + 1 then current_count := 0; end if;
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

-- Пагинация. Проверка разрешения на каждый запрос, даже если клиент
-- подменил ID или напрямую вызвал RPC. Отдаём только поля публичной записи.
create or replace function public.profile_public_activity(p_profile uuid,p_kind text,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  p public.profiles%rowtype;
  allowed boolean := false;
  st jsonb;
  source jsonb;
  result jsonb := '[]'::jsonb;
  off integer := greatest(coalesce(p_offset,0),0);
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into p from public.profiles where id = p_profile;
  if not found then return jsonb_build_object('visible',false,'items',result); end if;
  allowed := case p_kind
    when 'likes' then p.likes_visible
    when 'saved' then p.saved_visible
    when 'comments' then p.comments_visible
    else false end;
  if p_kind not in ('likes','saved','comments') or p_kind is null or
     not (allowed or p.id = auth.uid()) then
    return jsonb_build_object('visible',false,'items',result);
  end if;
  if p_kind = 'comments' then
    select coalesce(jsonb_agg(to_jsonb(q) order by q.created_at desc,q.id desc),'[]'::jsonb) into result from (
      select id,verse_key,body,created_at from public.comments
      where author=p_profile and not hidden
      order by created_at desc,id desc limit 31 offset off
    ) q;
  else
    select data into st from public.user_state where user_id=p_profile;
    source := st -> p_kind;
    if jsonb_typeof(source) is distinct from 'array' then source := '[]'::jsonb; end if;
    if p_kind='likes' then
      select coalesce(jsonb_agg(jsonb_build_object('id',q.id) order by q.ord desc),'[]'::jsonb) into result from (
        select value #>> '{}' as id,ord from jsonb_array_elements(source) with ordinality as a(value,ord)
        where jsonb_typeof(value)='string' and (value #>> '{}') ~ '^[0-9]{1,2}\.[0-9]{1,3}\.[0-9]{1,3}(-[0-9]{1,3})?$'
        order by ord desc limit 31 offset off
      ) q;
    else
      -- Только ID места Писания: текст берётся из локальной Библии, а не
      -- из произвольных полей пользовательского JSON.
      select coalesce(jsonb_agg(jsonb_build_object('id',q.id) order by q.ord),'[]'::jsonb) into result from (
        select value->>'id' as id,ord from jsonb_array_elements(source) with ordinality as a(value,ord)
        where jsonb_typeof(value)='object' and (value->>'id') ~ '^[0-9]{1,2}\.[0-9]{1,3}\.[0-9]{1,3}(-[0-9]{1,3})?$'
        order by ord limit 31 offset off
      ) q;
    end if;
  end if;
  return jsonb_build_object('visible',true,'items',result);
end;
$$;
revoke all on function public.profile_public_activity(uuid,text,integer) from public, anon;
grant execute on function public.profile_public_activity(uuid,text,integer) to authenticated;
notify pgrst,'reload schema';
commit;
