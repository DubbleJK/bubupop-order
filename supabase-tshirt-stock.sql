create extension if not exists pgcrypto with schema extensions;

-- 당일 출고용 티셔츠 매장 재고와, 재고 발주의 도착일 수정.
-- Supabase SQL 편집기에서 한 번 실행한다.
-- 재실행해도 이미 있는 수량은 덮어쓰지 않는다. 발주서 행은 건드리지 않는다.

create table if not exists public.tshirt_stock (
  id text primary key,
  kind text not null,
  color text not null,
  size text not null,
  qty integer not null default 0,
  min_qty integer not null default 2,
  updated_at timestamptz not null default now(),
  constraint tshirt_stock_kind_chk check (kind in ('cotton', 'performance')),
  constraint tshirt_stock_color_chk check (color in ('white', 'black')),
  constraint tshirt_stock_size_chk check (size in ('XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'))
);

insert into public.tshirt_stock (id, kind, color, size)
select kind || '_' || color || '_' || size, kind, color, size
from (
  select unnest(array['cotton', 'performance']) as kind
) kinds
cross join (
  select unnest(array['white', 'black']) as color
) colors
cross join (
  select unnest(array['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL']) as size
) sizes
on conflict (id) do nothing;

alter table public.tshirt_stock enable row level security;

drop policy if exists "tshirt_stock_session" on public.tshirt_stock;
create policy "tshirt_stock_session" on public.tshirt_stock
  for select using (public.shop_session_ok());

revoke all on table public.tshirt_stock from public, anon, authenticated;
grant select on table public.tshirt_stock to anon, authenticated;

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
  if p_size not in ('XS', 'S', 'M', 'L', 'XL', '2XL', '3XL') then
    raise exception '재고 사이즈가 아닙니다.';
  end if;
  if p_delta is null or p_delta = 0 then
    raise exception '수량을 입력해 주세요.';
  end if;
  v_id := p_kind || '_' || p_color || '_' || p_size;
  insert into public.tshirt_stock (id, kind, color, size, qty)
  values (v_id, p_kind, p_color, p_size, p_delta)
  on conflict (id) do update
    set qty = public.tshirt_stock.qty + excluded.qty,
        updated_at = now()
  returning qty into v_qty;
  return v_qty;
end;
$$;

revoke all on function public.adjust_tshirt_qty(text, text, text, integer) from public;
grant execute on function public.adjust_tshirt_qty(text, text, text, integer) to anon, authenticated;

create or replace function public.keep_kiosk_session()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_headers text;
  v_token text;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  v_headers := current_setting('request.headers', true);
  v_token := v_headers::json->>'x-shop-session';
  update public.shop_sessions
  set expires_at = now() + interval '30 days'
  where token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex');
end;
$$;

revoke all on function public.keep_kiosk_session() from public;
grant execute on function public.keep_kiosk_session() to anon, authenticated;

create or replace function public.set_inventory_expected_at(
  p_order_id text,
  p_expected_at date
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  update public.inventory_orders
  set expected_at = p_expected_at,
      updated_at = now()
  where id = p_order_id
    and status in ('ordered', 'partial');
  if not found then
    raise exception '진행 중인 발주를 찾지 못했습니다.';
  end if;
  return jsonb_build_object('duplicate', false);
end;
$$;

revoke all on function public.set_inventory_expected_at(text, date) from public;
grant execute on function public.set_inventory_expected_at(text, date) to anon, authenticated;
