-- 티셔츠 재고 사이즈를 면/기능성/아동으로 나누고, 2026-12-21 실사 중 없던 99장만 넣는다.
-- 이미 있는 면 XS~3XL, 기능성 S/M/L 수량은 그대로 둔다.
-- 기능성 XS→SS, XL→LL, 2XL→3L, 3XL→4L 은 수량과 함께 이름만 바꾼다.
-- 발주서 행은 건드리지 않는다. 다시 실행하면 아래 99장 칸만 실사 수량으로 다시 맞춘다.

alter table public.tshirt_stock drop constraint if exists tshirt_stock_size_chk;

alter table public.tshirt_stock add column if not exists target_qty integer not null default 10;

do $$
declare
  rec record;
  v_new text;
  v_id text;
begin
  for rec in
    select id, kind, color, size, qty
    from public.tshirt_stock
    where kind = 'performance'
      and size in ('XS', 'XL', '2XL', '3XL')
  loop
    v_new := case rec.size
      when 'XS' then 'SS'
      when 'XL' then 'LL'
      when '2XL' then '3L'
      when '3XL' then '4L'
      else rec.size
    end;
    v_id := rec.kind || '_' || rec.color || '_' || v_new;
    if exists (select 1 from public.tshirt_stock where id = v_id) then
      raise exception '기능성 사이즈 이름 변경이 겹칩니다: % -> %', rec.id, v_id;
    else
      update public.tshirt_stock
      set id = v_id,
          size = v_new,
          updated_at = now()
      where id = rec.id;
    end if;
  end loop;
end $$;

alter table public.tshirt_stock drop constraint if exists tshirt_stock_size_chk;
alter table public.tshirt_stock
  add constraint tshirt_stock_size_chk check (
    (kind = 'cotton' and size in ('XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '110', '120', '130', '140', '150'))
    or (kind = 'performance' and size in ('SS', 'S', 'M', 'L', 'LL', '3L', '4L', '5L', '110', '120', '130', '140', '150'))
  );

insert into public.tshirt_stock (id, kind, color, size, qty, min_qty, target_qty)
select kind || '_' || color || '_' || size, kind, color, size, 0, 2, 10
from (
  select 'cotton'::text as kind, size
  from unnest(array['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '110', '120', '130', '140', '150']) as size
  union all
  select 'performance'::text, size
  from unnest(array['SS', 'S', 'M', 'L', 'LL', '3L', '4L', '5L', '110', '120', '130', '140', '150']) as size
) sizes
cross join (
  select unnest(array['white', 'black']) as color
) colors
on conflict (id) do nothing;

insert into public.tshirt_stock (id, kind, color, size, qty, min_qty, target_qty)
values
  ('cotton_black_4XL', 'cotton', 'black', '4XL', 2, 2, 10),
  ('cotton_white_4XL', 'cotton', 'white', '4XL', 3, 2, 10),
  ('performance_black_5L', 'performance', 'black', '5L', 4, 2, 10),
  ('performance_white_5L', 'performance', 'white', '5L', 4, 2, 10),
  ('cotton_white_110', 'cotton', 'white', '110', 3, 2, 10),
  ('cotton_white_120', 'cotton', 'white', '120', 2, 2, 10),
  ('cotton_white_130', 'cotton', 'white', '130', 4, 2, 10),
  ('cotton_white_140', 'cotton', 'white', '140', 3, 2, 10),
  ('cotton_white_150', 'cotton', 'white', '150', 10, 2, 10),
  ('cotton_black_110', 'cotton', 'black', '110', 3, 2, 10),
  ('cotton_black_120', 'cotton', 'black', '120', 4, 2, 10),
  ('cotton_black_130', 'cotton', 'black', '130', 4, 2, 10),
  ('cotton_black_140', 'cotton', 'black', '140', 3, 2, 10),
  ('cotton_black_150', 'cotton', 'black', '150', 3, 2, 10),
  ('performance_white_110', 'performance', 'white', '110', 6, 2, 10),
  ('performance_white_120', 'performance', 'white', '120', 5, 2, 10),
  ('performance_white_130', 'performance', 'white', '130', 4, 2, 10),
  ('performance_white_140', 'performance', 'white', '140', 4, 2, 10),
  ('performance_white_150', 'performance', 'white', '150', 3, 2, 10),
  ('performance_black_110', 'performance', 'black', '110', 5, 2, 10),
  ('performance_black_120', 'performance', 'black', '120', 5, 2, 10),
  ('performance_black_130', 'performance', 'black', '130', 5, 2, 10),
  ('performance_black_140', 'performance', 'black', '140', 5, 2, 10),
  ('performance_black_150', 'performance', 'black', '150', 5, 2, 10)
on conflict (id) do update
  set qty = excluded.qty,
      min_qty = excluded.min_qty,
      target_qty = excluded.target_qty,
      updated_at = now();

create or replace function public.tshirt_size_ok(p_kind text, p_size text)
returns boolean
language sql
immutable
as $$
  select case
    when p_kind = 'cotton' then p_size in ('XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '110', '120', '130', '140', '150')
    when p_kind = 'performance' then p_size in ('SS', 'S', 'M', 'L', 'LL', '3L', '4L', '5L', '110', '120', '130', '140', '150')
    else false
  end;
$$;

revoke all on function public.tshirt_size_ok(text, text) from public, anon, authenticated;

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
  values (v_id, p_kind, p_color, p_size, p_delta, 2, 10)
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
  values (v_id, p_kind, p_color, p_size, p_qty, 2, 10)
  on conflict (id) do update
    set qty = excluded.qty,
        updated_at = now()
  returning qty into v_qty;
  return v_qty;
end;
$$;

revoke all on function public.set_tshirt_qty(text, text, text, integer) from public;
grant execute on function public.set_tshirt_qty(text, text, text, integer) to anon, authenticated;
