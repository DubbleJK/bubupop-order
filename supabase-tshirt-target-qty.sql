-- 티셔츠 발주 기준을 성인 10, 아동 5로 맞춘다.
-- 기존 재고 수량(qty)과 발주중 수량은 바꾸지 않는다.
-- target_qty가 10이 아닌 칸은 수동값으로 보고 그대로 둔다.
-- 먼저 supabase-tshirt-target-qty-keep.sql 로 보존 대상을 확인한다.
-- 다시 실행해도 이미 5가 된 아동 칸과 수동값은 덮어쓰지 않는다.

update public.tshirt_stock
set target_qty = 5
where size in ('110', '120', '130', '140', '150', '160')
  and target_qty = 10;

alter table public.tshirt_stock alter column target_qty set default 10;

create or replace function public.tshirt_default_target(p_size text)
returns integer
language sql
immutable
as $$
  select case when p_size in ('110', '120', '130', '140', '150', '160') then 5 else 10 end;
$$;

revoke all on function public.tshirt_default_target(text) from public, anon, authenticated;

create or replace function public.adjust_tshirt_qty(
  p_kind text,
  p_color text,
  p_size text,
  p_delta integer
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
  v_qty integer;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_kind not in ('cotton', 'performance') or p_color not in ('white', 'black') then
    raise exception '재고 종류가 아닙니다.';
  end if;
  if not public.tshirt_size_ok(p_kind, p_size) then
    raise exception '재고 사이즈가 아닙니다.';
  end if;
  if p_delta is null or p_delta = 0 then
    raise exception '수량을 입력해 주세요.';
  end if;
  v_id := p_kind || '_' || p_color || '_' || p_size;
  insert into public.tshirt_stock (id, kind, color, size, qty, min_qty, target_qty)
  values (v_id, p_kind, p_color, p_size, p_delta, 2, public.tshirt_default_target(p_size))
  on conflict (id) do update
    set qty = public.tshirt_stock.qty + excluded.qty,
        updated_at = now()
  returning qty into v_qty;
  return v_qty;
end;
$$;

revoke all on function public.adjust_tshirt_qty(text, text, text, integer) from public;
grant execute on function public.adjust_tshirt_qty(text, text, text, integer) to anon, authenticated;

create or replace function public.set_tshirt_qty(
  p_kind text,
  p_color text,
  p_size text,
  p_qty integer
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
  v_qty integer;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_kind not in ('cotton', 'performance') or p_color not in ('white', 'black') then
    raise exception '재고 종류가 아닙니다.';
  end if;
  if not public.tshirt_size_ok(p_kind, p_size) then
    raise exception '재고 사이즈가 아닙니다.';
  end if;
  if p_qty is null or p_qty < 0 then
    raise exception '수량을 입력해 주세요.';
  end if;
  v_id := p_kind || '_' || p_color || '_' || p_size;
  insert into public.tshirt_stock (id, kind, color, size, qty, min_qty, target_qty)
  values (v_id, p_kind, p_color, p_size, p_qty, 2, public.tshirt_default_target(p_size))
  on conflict (id) do update
    set qty = excluded.qty,
        updated_at = now()
  returning qty into v_qty;
  return v_qty;
end;
$$;

revoke all on function public.set_tshirt_qty(text, text, text, integer) from public;
grant execute on function public.set_tshirt_qty(text, text, text, integer) to anon, authenticated;

create or replace function public.set_tshirt_target(
  p_kind text,
  p_color text,
  p_size text,
  p_target integer
) returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
  v_target integer;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_kind not in ('cotton', 'performance') or p_color not in ('white', 'black') then
    raise exception '재고 종류가 아닙니다.';
  end if;
  if not public.tshirt_size_ok(p_kind, p_size) then
    raise exception '재고 사이즈가 아닙니다.';
  end if;
  if p_target is null or p_target < 0 then
    raise exception '기준 수량을 입력해 주세요.';
  end if;
  v_id := p_kind || '_' || p_color || '_' || p_size;
  update public.tshirt_stock
  set target_qty = p_target
  where id = v_id
  returning target_qty into v_target;
  if not found then
    raise exception '재고 칸을 찾지 못했습니다.';
  end if;
  return v_target;
end;
$$;

revoke all on function public.set_tshirt_target(text, text, text, integer) from public;
grant execute on function public.set_tshirt_target(text, text, text, integer) to anon, authenticated;
