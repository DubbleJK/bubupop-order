-- 아동 사이즈에 160을 추가한다.
-- 기존 재고 수량(qty)과 발주중 수량은 바꾸지 않는다.
-- 160 칸이 없을 때만 수량 0, 기준 5로 새로 만든다.
-- 다시 실행해도 이미 있는 160 수량은 덮어쓰지 않는다.

alter table public.tshirt_stock drop constraint if exists tshirt_stock_size_chk;
alter table public.tshirt_stock
  add constraint tshirt_stock_size_chk check (
    (kind = 'cotton' and size in ('XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '110', '120', '130', '140', '150', '160'))
    or (kind = 'performance' and size in ('SS', 'S', 'M', 'L', 'LL', '3L', '4L', '5L', '110', '120', '130', '140', '150', '160'))
  );

create or replace function public.tshirt_size_ok(p_kind text, p_size text)
returns boolean
language sql
immutable
as $$
  select case
    when p_kind = 'cotton' then p_size in ('XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '110', '120', '130', '140', '150', '160')
    when p_kind = 'performance' then p_size in ('SS', 'S', 'M', 'L', 'LL', '3L', '4L', '5L', '110', '120', '130', '140', '150', '160')
    else false
  end;
$$;

revoke all on function public.tshirt_size_ok(text, text) from public, anon, authenticated;

insert into public.tshirt_stock (id, kind, color, size, qty, min_qty, target_qty)
select kind || '_' || color || '_160', kind, color, '160', 0, 2, 5
from (values ('cotton'), ('performance')) as kinds(kind)
cross join (values ('white'), ('black')) as colors(color)
where not exists (
  select 1
  from public.tshirt_stock existing
  where existing.id = kind || '_' || color || '_160'
);

do $$
begin
  if exists (
    select 1
    from pg_proc
    where proname = 'tshirt_default_target'
  ) then
    execute $fn$
      create or replace function public.tshirt_default_target(p_size text)
      returns integer
      language sql
      immutable
      as $body$
        select case when p_size in ('110', '120', '130', '140', '150', '160') then 5 else 10 end;
      $body$;
    $fn$;
    execute 'revoke all on function public.tshirt_default_target(text) from public, anon, authenticated';
  end if;
end $$;
