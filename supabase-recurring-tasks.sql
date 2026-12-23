-- 반복 일정을 기존 할 일 목록에 자동으로 넣는다.
-- 기존 발주서, 재고, 가계부 표는 바꾸지 않는다.
-- 다시 실행해도 이미 있는 반복 일정과 오늘 만든 항목은 덮어쓰지 않는다.

create table if not exists public.recurring_tasks (
  id text primary key,
  title text not null,
  target_list text not null,
  repeat_type text not null,
  repeat_days integer[] not null,
  active boolean not null default true,
  last_generated_date date,
  updated_at timestamptz not null default now(),
  constraint recurring_tasks_type_chk check (repeat_type in ('weekly', 'monthly')),
  constraint recurring_tasks_title_chk check (length(trim(title)) > 0),
  constraint recurring_tasks_list_chk check (length(trim(target_list)) > 0)
);

alter table public.recurring_tasks enable row level security;

drop policy if exists "recurring_tasks_select" on public.recurring_tasks;
create policy "recurring_tasks_select"
  on public.recurring_tasks
  for select
  to anon, authenticated
  using (public.shop_session_ok());

revoke all on table public.recurring_tasks from public, anon, authenticated;
grant select on table public.recurring_tasks to anon, authenticated;

insert into public.recurring_tasks (id, title, target_list, repeat_type, repeat_days, active)
select seed.id, seed.title, seed.target_list, 'weekly', array[1], true
from (
  values
    ('recur-dtf-fume', 'DTF 집진기 유증기 빼기', '은진이 할일 목요일'),
    ('recur-solvent-white', '솔벤 화이트 흔들기', '은진이 할일 목요일'),
    ('recur-uv-waste', 'UV 폐잉크통 확인', '은진이 할일 목요일')
) as seed(id, title, target_list)
where not exists (select 1 from public.recurring_tasks);

create or replace function public.save_recurring_task(
  p_id text,
  p_title text,
  p_target_list text,
  p_repeat_type text,
  p_repeat_days integer[],
  p_active boolean
) returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_id is null or length(trim(p_id)) = 0 then
    raise exception '반복 일정 번호가 없습니다.';
  end if;
  if p_title is null or length(trim(p_title)) = 0 then
    raise exception '내용을 입력해 주세요.';
  end if;
  if p_target_list is null or length(trim(p_target_list)) = 0 then
    raise exception '목록을 골라 주세요.';
  end if;
  if p_repeat_type not in ('weekly', 'monthly') then
    raise exception '반복 방식을 골라 주세요.';
  end if;
  if p_repeat_days is null or array_length(p_repeat_days, 1) is null then
    raise exception '반복할 요일이나 날짜를 골라 주세요.';
  end if;
  insert into public.recurring_tasks (id, title, target_list, repeat_type, repeat_days, active, updated_at)
  values (trim(p_id), trim(p_title), trim(p_target_list), p_repeat_type, p_repeat_days, coalesce(p_active, true), now())
  on conflict (id) do update
    set title = excluded.title,
        target_list = excluded.target_list,
        repeat_type = excluded.repeat_type,
        repeat_days = excluded.repeat_days,
        active = excluded.active,
        updated_at = now();
  return trim(p_id);
end;
$$;

revoke all on function public.save_recurring_task(text, text, text, text, integer[], boolean) from public;
grant execute on function public.save_recurring_task(text, text, text, text, integer[], boolean) to anon, authenticated;

create or replace function public.delete_recurring_task(p_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  delete from public.recurring_tasks where id = p_id;
end;
$$;

revoke all on function public.delete_recurring_task(text) from public;
grant execute on function public.delete_recurring_task(text) to anon, authenticated;

create or replace function public.recurring_list_id(p_target text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lists jsonb;
  v_item jsonb;
  v_name text;
begin
  v_name := trim(p_target);
  if v_name in ('print', '할일 목록') then
    return 'print';
  end if;
  if v_name in ('final', '최종 목록', '확인중 목록') then
    return 'final';
  end if;
  select order_data -> 'lists' into v_lists
  from public.orders
  where id = '__settings_order_lists__';
  if v_lists is null or jsonb_typeof(v_lists) <> 'array' then
    return null;
  end if;
  for v_item in select value from jsonb_array_elements(v_lists)
  loop
    if v_item ->> 'id' = v_name or v_item ->> 'name' = v_name then
      return v_item ->> 'id';
    end if;
  end loop;
  return null;
end;
$$;

revoke all on function public.recurring_list_id(text) from public, anon, authenticated;

create or replace function public.recurring_due(p_type text, p_days integer[], p_today date)
returns boolean
language plpgsql
immutable
as $$
declare
  v_day integer;
  v_last integer;
  v_weekday integer;
begin
  if p_days is null then
    return false;
  end if;
  if p_type = 'weekly' then
    v_weekday := extract(dow from p_today)::integer;
    return v_weekday = any (p_days);
  end if;
  if p_type <> 'monthly' then
    return false;
  end if;
  v_last := extract(day from (date_trunc('month', p_today) + interval '1 month - 1 day'))::integer;
  foreach v_day in array p_days
  loop
    if v_day between 1 and 31 and extract(day from p_today)::integer = least(v_day, v_last) then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

revoke all on function public.recurring_due(text, integer[], date) from public, anon, authenticated;

create or replace function public.generate_recurring_tasks()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (timezone('Asia/Seoul', now()))::date;
  v_today_key text := to_char(v_today, 'YYYY-MM-DD');
  v_task public.recurring_tasks%rowtype;
  v_lane text;
  v_rank integer;
  v_order_id text;
  v_created integer := 0;
  v_claimed text;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;

  for v_task in
    select *
    from public.recurring_tasks
    where active
      and last_generated_date is distinct from v_today
    order by id
    for update
  loop
    if not public.recurring_due(v_task.repeat_type, v_task.repeat_days, v_today) then
      continue;
    end if;
    v_lane := public.recurring_list_id(v_task.target_list);
    if v_lane is null then
      continue;
    end if;

    update public.recurring_tasks
    set last_generated_date = v_today,
        updated_at = now()
    where id = v_task.id
      and active
      and last_generated_date is distinct from v_today
    returning id into v_claimed;
    if v_claimed is null then
      continue;
    end if;

    select coalesce(max(
      case
        when order_data ->> 'listRank' ~ '^-?[0-9]+$' then (order_data ->> 'listRank')::integer
        else null
      end
    ), -1) + 1
      into v_rank
    from public.orders
    where id not like '\_\_settings\_%' escape '\'
      and coalesce((order_data ->> 'completed')::boolean, false) = false
      and coalesce(nullif(order_data ->> 'listLane', ''), 'print') = v_lane;

    v_order_id := 'recur-' || v_task.id || '-' || v_today_key;
    insert into public.orders (id, date_key, order_data)
    values (
      v_order_id,
      v_today_key,
      jsonb_build_object(
        'id', v_order_id,
        'dateKey', v_today_key,
        'ordererName', v_task.title,
        'orderChannel', '',
        'deliveryLabel', '',
        'deliveryDate', '',
        'deliveryDateOther', '',
        'orderProduct', v_task.title,
        'fullText', v_task.title,
        'orderType', 'pop',
        'designImages', '[]'::jsonb,
        'memo', '',
        'orderBlocks', '[]'::jsonb,
        'completed', false,
        'listLane', v_lane,
        'listRank', v_rank,
        'recurringTaskId', v_task.id
      )
    )
    on conflict (id) do nothing;
    v_created := v_created + 1;
  end loop;

  return v_created;
end;
$$;

revoke all on function public.generate_recurring_tasks() from public;
grant execute on function public.generate_recurring_tasks() to anon, authenticated;
