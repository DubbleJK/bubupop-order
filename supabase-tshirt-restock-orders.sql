-- 티셔츠 재고에 발주중 표시만 더한다. 기존 수량(qty)은 바꾸지 않는다.
-- Supabase SQL 편집기에서 한 번 실행한다.
-- 다시 실행해도 이미 있는 재고 수량과 발주서 행은 그대로 둔다.
-- 발주 완료는 ordered_qty에 입력 수량을 더한다. 수령 완료는 qty에 받은 수량을 더하고 ordered_qty에서 뺀다.
-- 일부만 받으면 남은 ordered_qty는 발주중으로 남는다.

alter table public.tshirt_stock add column if not exists order_status text not null default 'none';
alter table public.tshirt_stock add column if not exists ordered_qty integer not null default 0;
alter table public.tshirt_stock add column if not exists ordered_at timestamptz;

alter table public.tshirt_stock drop constraint if exists tshirt_stock_order_status_chk;
alter table public.tshirt_stock
  add constraint tshirt_stock_order_status_chk check (order_status in ('none', 'ordered'));

alter table public.tshirt_stock drop constraint if exists tshirt_stock_ordered_qty_chk;
alter table public.tshirt_stock
  add constraint tshirt_stock_ordered_qty_chk check (ordered_qty >= 0);

create or replace function public.mark_tshirt_ordered(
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
  if p_qty is null or p_qty <= 0 then
    raise exception '발주 수량을 입력해 주세요.';
  end if;
  v_id := p_kind || '_' || p_color || '_' || p_size;
  update public.tshirt_stock
  set order_status = 'ordered',
      ordered_qty = ordered_qty + p_qty,
      ordered_at = coalesce(ordered_at, now())
  where id = v_id
  returning ordered_qty into v_qty;
  if not found then
    raise exception '재고 칸을 찾지 못했습니다.';
  end if;
  return v_qty;
end;
$$;

revoke all on function public.mark_tshirt_ordered(text, text, text, integer) from public;
grant execute on function public.mark_tshirt_ordered(text, text, text, integer) to anon, authenticated;

create or replace function public.cancel_tshirt_order(
  p_kind text,
  p_color text,
  p_size text
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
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
  v_id := p_kind || '_' || p_color || '_' || p_size;
  update public.tshirt_stock
  set order_status = 'none',
      ordered_qty = 0,
      ordered_at = null
  where id = v_id
    and ordered_qty > 0;
  if not found then
    raise exception '발주중인 사이즈가 아닙니다.';
  end if;
end;
$$;

revoke all on function public.cancel_tshirt_order(text, text, text) from public;
grant execute on function public.cancel_tshirt_order(text, text, text) to anon, authenticated;

create or replace function public.receive_tshirt_order(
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
  v_left integer;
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
  if p_qty is null or p_qty <= 0 then
    raise exception '수령 수량을 입력해 주세요.';
  end if;
  v_id := p_kind || '_' || p_color || '_' || p_size;
  select ordered_qty into v_left from public.tshirt_stock where id = v_id and ordered_qty > 0;
  if not found then
    raise exception '발주중인 사이즈가 아닙니다.';
  end if;
  if p_qty > v_left then
    raise exception '수령 수량이 발주중 수량보다 많습니다.';
  end if;
  v_left := v_left - p_qty;
  update public.tshirt_stock
  set qty = qty + p_qty,
      ordered_qty = v_left,
      order_status = case when v_left > 0 then 'ordered' else 'none' end,
      ordered_at = case when v_left > 0 then ordered_at else null end,
      updated_at = now()
  where id = v_id
  returning qty into v_qty;
  return v_qty;
end;
$$;

revoke all on function public.receive_tshirt_order(text, text, text, integer) from public;
grant execute on function public.receive_tshirt_order(text, text, text, integer) to anon, authenticated;
