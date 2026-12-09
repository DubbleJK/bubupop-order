-- 재고 확인 요청. 발주서 orders 표는 수정하지 않는다.
-- 발주서를 지워도 확인 이력 행은 남고, 앱이 미확인 건만 취소로 바꾼다.

create table if not exists public.inventory_groups (
  id text primary key,
  name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.inventory_items (
  id text primary key,
  name text not null,
  spec text not null default '',
  unit text not null default '',
  qty numeric not null default 0,
  min_qty numeric not null default 0,
  location text not null default '',
  purchase_status text not null default 'enough',
  updated_at timestamptz not null default now(),
  constraint inventory_items_status_chk
    check (purchase_status in ('enough', 'order_now', 'order_reserved', 'ordering'))
);

create table if not exists public.inventory_item_groups (
  item_id text not null references public.inventory_items (id) on delete cascade,
  group_id text not null references public.inventory_groups (id) on delete cascade,
  primary key (item_id, group_id)
);

create table if not exists public.inventory_check_rules (
  id text primary key,
  name text not null,
  product_id text,
  product_keyword text,
  group_id text not null,
  item_id text,
  minimum_quantity numeric,
  quantity_unit text,
  trigger_event text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint inventory_check_rules_trigger_chk
    check (trigger_event in ('save', 'complete'))
);

create table if not exists public.inventory_check_requests (
  id text primary key,
  source_order_id text not null,
  source_order_line_id text,
  line_key text not null,
  rule_id text not null,
  group_id text not null,
  item_id text,
  product_name text not null,
  ordered_quantity numeric,
  quantity_unit text,
  status text not null default 'pending',
  checked_at timestamptz,
  checked_by text,
  memo text not null default '',
  fingerprint text not null default '',
  history jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint inventory_check_requests_status_chk
    check (status in ('pending', 'checked', 'cancelled'))
);

create unique index if not exists inventory_check_requests_once
  on public.inventory_check_requests (source_order_id, rule_id, line_key);

create index if not exists inventory_check_requests_order_idx
  on public.inventory_check_requests (source_order_id, status);

alter table public.inventory_groups enable row level security;
alter table public.inventory_items enable row level security;
alter table public.inventory_item_groups enable row level security;
alter table public.inventory_check_rules enable row level security;
alter table public.inventory_check_requests enable row level security;

do $$
begin
  create policy "inventory_groups_session" on public.inventory_groups for all using (public.shop_session_ok()) with check (public.shop_session_ok());
exception when duplicate_object then null;
end $$;

do $$
begin
  create policy "inventory_items_session" on public.inventory_items for all using (public.shop_session_ok()) with check (public.shop_session_ok());
exception when duplicate_object then null;
end $$;

do $$
begin
  create policy "inventory_item_groups_session" on public.inventory_item_groups for all using (public.shop_session_ok()) with check (public.shop_session_ok());
exception when duplicate_object then null;
end $$;

do $$
begin
  create policy "inventory_check_rules_session" on public.inventory_check_rules for all using (public.shop_session_ok()) with check (public.shop_session_ok());
exception when duplicate_object then null;
end $$;

do $$
begin
  create policy "inventory_check_requests_session" on public.inventory_check_requests for all using (public.shop_session_ok()) with check (public.shop_session_ok());
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.inventory_groups;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.inventory_items;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.inventory_item_groups;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.inventory_check_rules;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.inventory_check_requests;
exception when duplicate_object then null;
end $$;

-- v5. 그룹·구매처·카테고리·자재 발주·재고 이력.
-- 발주서 public.orders 는 수정하지 않는다.
-- 재실행해도 기존 행을 지우지 않는다. 그룹을 지워도 자재와 발주 이력은 남고, 그룹 연결만 풀린다.
-- 수량·입고·발주 변경은 아래 함수가 한 트랜잭션으로 처리한다. 서비스 롤 키는 쓰지 않는다.

alter table public.inventory_groups add column if not exists icon text not null default '';
alter table public.inventory_groups add column if not exists color text not null default '';
alter table public.inventory_groups add column if not exists sort_order integer not null default 0;
alter table public.inventory_groups add column if not exists active boolean not null default true;

alter table public.inventory_items add column if not exists category_id text;
alter table public.inventory_items add column if not exists supplier_id text;
alter table public.inventory_items add column if not exists manage_mode text not null default 'quantity';
alter table public.inventory_items add column if not exists order_qty numeric;
alter table public.inventory_items add column if not exists unit_price numeric;
alter table public.inventory_items add column if not exists lead_days numeric;
alter table public.inventory_items add column if not exists next_order_date date;
alter table public.inventory_items add column if not exists last_checked_at timestamptz;
alter table public.inventory_items add column if not exists memo text not null default '';

alter table public.inventory_items alter column qty drop not null;
alter table public.inventory_items alter column qty drop default;
alter table public.inventory_items alter column min_qty drop not null;
alter table public.inventory_items alter column min_qty drop default;

alter table public.inventory_items drop constraint if exists inventory_items_status_chk;
alter table public.inventory_items add constraint inventory_items_status_chk
  check (purchase_status in ('enough', 'order_now', 'order_reserved', 'ordering', 'checked'));

alter table public.inventory_items drop constraint if exists inventory_items_mode_chk;
alter table public.inventory_items add constraint inventory_items_mode_chk
  check (manage_mode in ('quantity', 'status'));

alter table public.inventory_check_rules add column if not exists unit_mode text not null default 'required';
alter table public.inventory_check_rules drop constraint if exists inventory_check_rules_unit_mode_chk;
alter table public.inventory_check_rules add constraint inventory_check_rules_unit_mode_chk
  check (unit_mode in ('required', 'numeric'));

create table if not exists public.inventory_suppliers (
  id text primary key,
  name text not null,
  phone text not null default '',
  contact text not null default '',
  url text not null default '',
  lead_days numeric,
  memo text not null default '',
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.inventory_categories (
  id text primary key,
  name text not null,
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.inventory_orders (
  id text primary key,
  item_id text not null,
  item_name text not null default '',
  supplier_id text,
  supplier_name text not null default '',
  qty_ordered numeric not null,
  qty_received numeric not null default 0,
  unit_price numeric,
  status text not null default 'ordered',
  ordered_at timestamptz not null default now(),
  expected_at date,
  received_at timestamptz,
  note text not null default '',
  updated_at timestamptz not null default now(),
  constraint inventory_orders_status_chk
    check (status in ('ordered', 'partial', 'received', 'cancelled'))
);

create unique index if not exists inventory_orders_one_open
  on public.inventory_orders (item_id)
  where status in ('ordered', 'partial');

create index if not exists inventory_orders_item_idx
  on public.inventory_orders (item_id, ordered_at desc);

create table if not exists public.inventory_logs (
  id text primary key,
  item_id text not null,
  order_id text,
  request_key text not null,
  kind text not null,
  before_qty numeric,
  after_qty numeric,
  note text not null default '',
  created_at timestamptz not null default now()
);

create unique index if not exists inventory_logs_request_key
  on public.inventory_logs (request_key);

create index if not exists inventory_items_supplier_idx on public.inventory_items (supplier_id);
create index if not exists inventory_items_category_idx on public.inventory_items (category_id);
create index if not exists inventory_items_status_idx on public.inventory_items (purchase_status);

alter table public.inventory_suppliers enable row level security;
alter table public.inventory_categories enable row level security;
alter table public.inventory_orders enable row level security;
alter table public.inventory_logs enable row level security;

do $$
begin
  create policy "inventory_suppliers_session" on public.inventory_suppliers for all using (public.shop_session_ok()) with check (public.shop_session_ok());
exception when duplicate_object then null;
end $$;

do $$
begin
  create policy "inventory_categories_session" on public.inventory_categories for all using (public.shop_session_ok()) with check (public.shop_session_ok());
exception when duplicate_object then null;
end $$;

do $$
begin
  create policy "inventory_orders_session" on public.inventory_orders for select using (public.shop_session_ok());
exception when duplicate_object then null;
end $$;

do $$
begin
  create policy "inventory_logs_session" on public.inventory_logs for select using (public.shop_session_ok());
exception when duplicate_object then null;
end $$;

-- 발주·이력 행은 함수로만 넣고, 화면에서 통째로 지우지 못한다.

create or replace function public.apply_inventory_qty(
  p_item_id text,
  p_kind text,
  p_qty numeric,
  p_request_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.inventory_items%rowtype;
  v_before numeric;
  v_after numeric;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_request_key is null or length(trim(p_request_key)) = 0 then
    raise exception '요청 키가 없습니다.';
  end if;
  select * into v_item from public.inventory_items where id = p_item_id for update;
  if not found then
    raise exception '자재를 찾지 못했습니다.';
  end if;
  if exists (select 1 from public.inventory_logs where request_key = p_request_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  if v_item.manage_mode = 'status' then
    raise exception '상태 관리 자재는 수량을 바꾸지 않습니다.';
  end if;
  v_before := v_item.qty;
  if p_kind = 'clear' then
    v_after := null;
  elsif p_kind in ('set', 'stocktake', 'correct') then
    if p_qty is null or p_qty < 0 then
      raise exception '수량은 0 이상이어야 합니다.';
    end if;
    v_after := p_qty;
  elsif p_kind = 'in' then
    if p_qty is null or p_qty <= 0 then
      raise exception '입고 수량은 0보다 커야 합니다.';
    end if;
    v_after := coalesce(v_before, 0) + p_qty;
  elsif p_kind = 'out' then
    if v_before is null then
      raise exception '현재 수량이 없습니다. 실사로 먼저 적으세요.';
    end if;
    if p_qty is null or p_qty <= 0 then
      raise exception '출고 수량은 0보다 커야 합니다.';
    end if;
    if v_before - p_qty < 0 then
      raise exception '출고 수량이 현재 재고보다 많습니다.';
    end if;
    v_after := v_before - p_qty;
  elsif p_kind = 'delta' then
    if v_before is null then
      raise exception '현재 수량이 없습니다. 실사로 먼저 적으세요.';
    end if;
    if p_qty is null or p_qty = 0 then
      raise exception '변경 수량을 입력해 주세요.';
    end if;
    if v_before + p_qty < 0 then
      raise exception '재고가 0보다 작아집니다.';
    end if;
    v_after := v_before + p_qty;
  else
    raise exception '알 수 없는 수량 변경입니다.';
  end if;
  update public.inventory_items
    set qty = v_after,
        last_checked_at = case when p_kind = 'stocktake' then now() else last_checked_at end,
        updated_at = now()
    where id = p_item_id;
  insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
  values ('log_' || p_request_key, p_item_id, null, p_request_key, p_kind, v_before, v_after, '');
  return jsonb_build_object('duplicate', false, 'before', v_before, 'after', v_after);
end;
$$;

create or replace function public.set_inventory_status(
  p_item_id text,
  p_status text,
  p_request_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.inventory_items%rowtype;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_request_key is null or length(trim(p_request_key)) = 0 then
    raise exception '요청 키가 없습니다.';
  end if;
  if p_status not in ('enough', 'order_now', 'order_reserved', 'ordering', 'checked') then
    raise exception '알 수 없는 상태입니다.';
  end if;
  select * into v_item from public.inventory_items where id = p_item_id for update;
  if not found then
    raise exception '자재를 찾지 못했습니다.';
  end if;
  if exists (select 1 from public.inventory_logs where request_key = p_request_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  update public.inventory_items
    set purchase_status = p_status,
        last_checked_at = case when p_status = 'checked' then now() else last_checked_at end,
        updated_at = now()
    where id = p_item_id;
  insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
  values ('log_' || p_request_key, p_item_id, null, p_request_key, 'status', v_item.qty, v_item.qty, p_status);
  return jsonb_build_object('duplicate', false);
end;
$$;

create or replace function public.place_inventory_order(
  p_order_id text,
  p_item_id text,
  p_supplier_id text,
  p_supplier_name text,
  p_qty numeric,
  p_unit_price numeric,
  p_expected_at date,
  p_note text,
  p_request_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.inventory_items%rowtype;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_request_key is null or length(trim(p_request_key)) = 0 then
    raise exception '요청 키가 없습니다.';
  end if;
  if p_qty is null or p_qty <= 0 then
    raise exception '발주 수량은 0보다 커야 합니다.';
  end if;
  select * into v_item from public.inventory_items where id = p_item_id for update;
  if not found then
    raise exception '자재를 찾지 못했습니다.';
  end if;
  if exists (select 1 from public.inventory_logs where request_key = p_request_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  if exists (
    select 1 from public.inventory_orders
    where item_id = p_item_id and status in ('ordered', 'partial')
  ) then
    raise exception '이미 발주 중인 자재입니다.';
  end if;
  insert into public.inventory_orders (
    id, item_id, item_name, supplier_id, supplier_name, qty_ordered, qty_received,
    unit_price, status, ordered_at, expected_at, note, updated_at
  ) values (
    p_order_id, p_item_id, v_item.name, p_supplier_id, coalesce(p_supplier_name, ''), p_qty, 0,
    p_unit_price, 'ordered', now(), p_expected_at, coalesce(p_note, ''), now()
  );
  update public.inventory_items
    set purchase_status = 'ordering', updated_at = now()
    where id = p_item_id;
  insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
  values ('log_' || p_request_key, p_item_id, p_order_id, p_request_key, 'order', v_item.qty, v_item.qty, coalesce(p_supplier_name, ''));
  return jsonb_build_object('duplicate', false);
exception
  when unique_violation then
    raise exception '이미 발주 중인 자재입니다.';
end;
$$;

create or replace function public.receive_inventory_order(
  p_order_id text,
  p_qty numeric,
  p_request_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.inventory_orders%rowtype;
  v_item public.inventory_items%rowtype;
  v_received numeric;
  v_status text;
  v_after numeric;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_request_key is null or length(trim(p_request_key)) = 0 then
    raise exception '요청 키가 없습니다.';
  end if;
  if p_qty is null or p_qty <= 0 then
    raise exception '입고 수량은 0보다 커야 합니다.';
  end if;
  select * into v_order from public.inventory_orders where id = p_order_id for update;
  if not found then
    raise exception '발주를 찾지 못했습니다.';
  end if;
  if exists (select 1 from public.inventory_logs where request_key = p_request_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  if v_order.status not in ('ordered', 'partial') then
    raise exception '이미 끝난 발주입니다.';
  end if;
  if v_order.qty_received + p_qty > v_order.qty_ordered then
    raise exception '입고 수량이 발주 수량을 넘습니다.';
  end if;
  select * into v_item from public.inventory_items where id = v_order.item_id for update;
  if not found then
    raise exception '자재를 찾지 못했습니다.';
  end if;
  v_received := v_order.qty_received + p_qty;
  v_status := case when v_received >= v_order.qty_ordered then 'received' else 'partial' end;
  v_after := case
    when v_item.manage_mode = 'quantity' then coalesce(v_item.qty, 0) + p_qty
    else v_item.qty
  end;
  update public.inventory_orders
    set qty_received = v_received,
        status = v_status,
        received_at = case when v_status = 'received' then now() else received_at end,
        updated_at = now()
    where id = p_order_id;
  update public.inventory_items
    set qty = case when manage_mode = 'quantity' then v_after else qty end,
        purchase_status = case when v_status = 'received' then 'enough' else purchase_status end,
        updated_at = now()
    where id = v_item.id;
  insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
  values ('log_' || p_request_key, v_item.id, p_order_id, p_request_key, 'receive', v_item.qty, v_after, v_status);
  return jsonb_build_object('duplicate', false, 'status', v_status);
end;
$$;

create or replace function public.cancel_inventory_order(
  p_order_id text,
  p_request_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.inventory_orders%rowtype;
  v_item public.inventory_items%rowtype;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_request_key is null or length(trim(p_request_key)) = 0 then
    raise exception '요청 키가 없습니다.';
  end if;
  select * into v_order from public.inventory_orders where id = p_order_id for update;
  if not found then
    raise exception '발주를 찾지 못했습니다.';
  end if;
  if exists (select 1 from public.inventory_logs where request_key = p_request_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  if v_order.status not in ('ordered', 'partial') then
    raise exception '이미 끝난 발주입니다.';
  end if;
  select * into v_item from public.inventory_items where id = v_order.item_id for update;
  if not found then
    raise exception '자재를 찾지 못했습니다.';
  end if;
  update public.inventory_orders
    set status = 'cancelled', updated_at = now()
    where id = p_order_id;
  update public.inventory_items
    set purchase_status = case when purchase_status = 'ordering' then 'order_now' else purchase_status end,
        updated_at = now()
    where id = v_item.id;
  insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
  values ('log_' || p_request_key, v_item.id, p_order_id, p_request_key, 'cancel', v_item.qty, v_item.qty, '');
  return jsonb_build_object('duplicate', false);
end;
$$;

grant execute on function public.apply_inventory_qty(text, text, numeric, text) to anon, authenticated;
grant execute on function public.set_inventory_status(text, text, text) to anon, authenticated;
grant execute on function public.place_inventory_order(text, text, text, text, numeric, numeric, date, text, text) to anon, authenticated;
grant execute on function public.receive_inventory_order(text, numeric, text) to anon, authenticated;
grant execute on function public.cancel_inventory_order(text, text) to anon, authenticated;

do $$
begin
  alter publication supabase_realtime add table public.inventory_suppliers;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.inventory_categories;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.inventory_orders;
exception when duplicate_object then null;
end $$;

do $$
begin
  alter publication supabase_realtime add table public.inventory_logs;
exception when duplicate_object then null;
end $$;

-- 매장 세션 함수는 supabase-shop-auth.sql 에 있다. 그 파일을 먼저 실행한다.
-- 발주서 public.orders 의 권한은 이 파일에서 바꾸지 않는다.
-- 재고 표는 세션이 없으면 조회와 변경이 거절된다.
-- 실시간 소켓은 세션 헤더를 실을 수 없으므로, 화면은 로그인된 REST 조회로 재고를 다시 읽는다.
-- 세션 표와 PIN 함수는 supabase-shop-auth.sql 이 만든다.
-- 이 파일은 재고 표, 재고 함수, 세션 정책, 이력 인덱스를 만든다.
-- 재실행해도 재고 행을 덮어쓰지 않는다.
do $$
begin
  if to_regprocedure('public.shop_session_ok()') is null then
    raise exception '먼저 supabase-shop-auth.sql 을 실행하세요.';
  end if;
end $$;

do $$
declare
  rec record;
begin
  for rec in
    select tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in (
        'inventory_groups', 'inventory_items', 'inventory_item_groups',
        'inventory_check_rules', 'inventory_check_requests',
        'inventory_suppliers', 'inventory_categories',
        'inventory_orders', 'inventory_logs'
      )
  loop
    execute format('drop policy if exists %I on public.%I', rec.policyname, rec.tablename);
  end loop;
end $$;

create policy "inventory_groups_session" on public.inventory_groups
  for all using (public.shop_session_ok()) with check (public.shop_session_ok());
create policy "inventory_items_session" on public.inventory_items
  for all using (public.shop_session_ok()) with check (public.shop_session_ok());
create policy "inventory_item_groups_session" on public.inventory_item_groups
  for all using (public.shop_session_ok()) with check (public.shop_session_ok());
create policy "inventory_check_rules_session" on public.inventory_check_rules
  for all using (public.shop_session_ok()) with check (public.shop_session_ok());
create policy "inventory_check_requests_session" on public.inventory_check_requests
  for all using (public.shop_session_ok()) with check (public.shop_session_ok());
create policy "inventory_suppliers_session" on public.inventory_suppliers
  for all using (public.shop_session_ok()) with check (public.shop_session_ok());
create policy "inventory_categories_session" on public.inventory_categories
  for all using (public.shop_session_ok()) with check (public.shop_session_ok());
create policy "inventory_orders_session" on public.inventory_orders
  for select using (public.shop_session_ok());
create policy "inventory_logs_session" on public.inventory_logs
  for select using (public.shop_session_ok());

create index if not exists inventory_logs_created_idx
  on public.inventory_logs (created_at desc);
create index if not exists inventory_logs_item_created_idx
  on public.inventory_logs (item_id, created_at desc);

create or replace function public.save_inventory_item(
  p_item jsonb,
  p_groups text[],
  p_qty_kind text,
  p_qty numeric,
  p_request_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
  v_before numeric;
  v_after numeric;
  v_mode text;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  v_id := p_item->>'id';
  if v_id is null or btrim(v_id) = '' then
    raise exception '자재가 없습니다.';
  end if;
  if p_qty_kind not in ('keep', 'clear', 'correct') then
    raise exception '수량 변경 종류가 맞지 않습니다.';
  end if;
  if p_qty_kind <> 'keep' then
    if p_request_key is null or length(btrim(p_request_key)) = 0 then
      raise exception '요청 키가 없습니다.';
    end if;
    if exists (select 1 from public.inventory_logs where request_key = p_request_key) then
      return jsonb_build_object('duplicate', true);
    end if;
  end if;
  select qty into v_before from public.inventory_items where id = v_id for update;
  v_mode := coalesce(p_item->>'manage_mode', 'quantity');
  if v_mode = 'status' then
    v_after := v_before;
  elsif p_qty_kind = 'clear' then
    v_after := null;
  elsif p_qty_kind = 'correct' then
    v_after := p_qty;
  elsif p_item->'qty' is null or jsonb_typeof(p_item->'qty') = 'null' or p_item->>'qty' = '' then
    v_after := null;
  else
    v_after := (p_item->>'qty')::numeric;
  end if;
  insert into public.inventory_items (
    id, name, spec, unit, qty, min_qty, location, purchase_status,
    category_id, supplier_id, manage_mode, order_qty, unit_price, lead_days,
    next_order_date, last_checked_at, memo, updated_at
  ) values (
    v_id,
    coalesce(p_item->>'name', ''),
    coalesce(p_item->>'spec', ''),
    coalesce(p_item->>'unit', ''),
    v_after,
    case when p_item->'min_qty' is null or jsonb_typeof(p_item->'min_qty') = 'null' or p_item->>'min_qty' = '' then null else (p_item->>'min_qty')::numeric end,
    coalesce(p_item->>'location', ''),
    coalesce(p_item->>'purchase_status', 'enough'),
    nullif(p_item->>'category_id', ''),
    nullif(p_item->>'supplier_id', ''),
    v_mode,
    case when p_item->'order_qty' is null or jsonb_typeof(p_item->'order_qty') = 'null' or p_item->>'order_qty' = '' then null else (p_item->>'order_qty')::numeric end,
    case when p_item->'unit_price' is null or jsonb_typeof(p_item->'unit_price') = 'null' or p_item->>'unit_price' = '' then null else (p_item->>'unit_price')::numeric end,
    case when p_item->'lead_days' is null or jsonb_typeof(p_item->'lead_days') = 'null' or p_item->>'lead_days' = '' then null else (p_item->>'lead_days')::numeric end,
    case when coalesce(p_item->>'next_order_date', '') = '' then null else (p_item->>'next_order_date')::date end,
    case when coalesce(p_item->>'last_checked_at', '') = '' then null else (p_item->>'last_checked_at')::timestamptz end,
    coalesce(p_item->>'memo', ''),
    now()
  )
  on conflict (id) do update set
    name = excluded.name,
    spec = excluded.spec,
    unit = excluded.unit,
    qty = excluded.qty,
    min_qty = excluded.min_qty,
    location = excluded.location,
    purchase_status = excluded.purchase_status,
    category_id = excluded.category_id,
    supplier_id = excluded.supplier_id,
    manage_mode = excluded.manage_mode,
    order_qty = excluded.order_qty,
    unit_price = excluded.unit_price,
    lead_days = excluded.lead_days,
    next_order_date = excluded.next_order_date,
    last_checked_at = excluded.last_checked_at,
    memo = excluded.memo,
    updated_at = now();
  delete from public.inventory_item_groups where item_id = v_id;
  if p_groups is not null then
    insert into public.inventory_item_groups (item_id, group_id)
    select v_id, group_id
    from unnest(p_groups) as group_id
    where group_id is not null and btrim(group_id) <> ''
    on conflict do nothing;
  end if;
  if p_qty_kind <> 'keep' and v_mode <> 'status' then
    insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
    values (
      'log_' || p_request_key,
      v_id,
      null,
      p_request_key,
      case when p_qty_kind = 'clear' then 'clear' else 'correct' end,
      v_before,
      v_after,
      ''
    );
  end if;
  return jsonb_build_object('duplicate', false);
end;
$$;

create or replace function public.assign_inventory_items(
  p_item_ids text[],
  p_mode text,
  p_target text,
  p_request_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item text;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_request_key is null or btrim(p_request_key) = '' then
    raise exception '요청 키가 없습니다.';
  end if;
  if exists (select 1 from public.inventory_logs where request_key = p_request_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  if p_mode not in ('add_group', 'move_group', 'supplier') or p_target is null or btrim(p_target) = '' then
    raise exception '이동 대상이 맞지 않습니다.';
  end if;
  if p_item_ids is null or cardinality(p_item_ids) = 0 then
    raise exception '자재를 선택해 주세요.';
  end if;
  v_item := p_item_ids[1];
  if p_mode = 'supplier' then
    update public.inventory_items
      set supplier_id = p_target, updated_at = now()
      where id = any (p_item_ids);
  elsif p_mode = 'move_group' then
    delete from public.inventory_item_groups where item_id = any (p_item_ids);
    insert into public.inventory_item_groups (item_id, group_id)
    select item_id, p_target from unnest(p_item_ids) as item_id
    on conflict do nothing;
  else
    insert into public.inventory_item_groups (item_id, group_id)
    select item_id, p_target from unnest(p_item_ids) as item_id
    on conflict do nothing;
  end if;
  insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
  values ('log_' || p_request_key, v_item, null, p_request_key, 'status', null, null, p_mode || ' ' || p_target);
  return jsonb_build_object('duplicate', false);
end;
$$;

create or replace function public.merge_inventory_groups(
  p_from text,
  p_into text,
  p_request_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_request_key is null or btrim(p_request_key) = '' then
    raise exception '요청 키가 없습니다.';
  end if;
  if exists (select 1 from public.inventory_logs where request_key = p_request_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  if p_from is null or p_into is null or p_from = p_into then
    raise exception '합칠 그룹이 맞지 않습니다.';
  end if;
  insert into public.inventory_item_groups (item_id, group_id)
  select item_id, p_into from public.inventory_item_groups where group_id = p_from
  on conflict do nothing;
  delete from public.inventory_item_groups where group_id = p_from;
  update public.inventory_check_rules
    set is_active = false, updated_at = now()
    where group_id = p_from;
  delete from public.inventory_groups where id = p_from;
  insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
  select 'log_' || p_request_key, item_id, null, p_request_key, 'status', null, null, 'merge-group ' || p_from || ' ' || p_into
  from public.inventory_items
  limit 1;
  if not found then
    insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
    values ('log_' || p_request_key, p_into, null, p_request_key, 'status', null, null, 'merge-group ' || p_from || ' ' || p_into);
  end if;
  return jsonb_build_object('duplicate', false);
end;
$$;

create or replace function public.merge_inventory_suppliers(
  p_from text,
  p_into text,
  p_request_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item text;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_request_key is null or btrim(p_request_key) = '' then
    raise exception '요청 키가 없습니다.';
  end if;
  if exists (select 1 from public.inventory_logs where request_key = p_request_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  if p_from is null or p_into is null or p_from = p_into then
    raise exception '합칠 구매처가 맞지 않습니다.';
  end if;
  update public.inventory_items
    set supplier_id = p_into, updated_at = now()
    where supplier_id = p_from;
  update public.inventory_suppliers
    set active = false, updated_at = now()
    where id = p_from;
  select id into v_item from public.inventory_items where supplier_id = p_into limit 1;
  insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
  values ('log_' || p_request_key, coalesce(v_item, p_into), null, p_request_key, 'status', null, null, 'merge-supplier ' || p_from || ' ' || p_into);
  return jsonb_build_object('duplicate', false);
end;
$$;

create or replace function public.merge_inventory_categories(
  p_from text,
  p_into text,
  p_request_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item text;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if p_request_key is null or btrim(p_request_key) = '' then
    raise exception '요청 키가 없습니다.';
  end if;
  if exists (select 1 from public.inventory_logs where request_key = p_request_key) then
    return jsonb_build_object('duplicate', true);
  end if;
  if p_from is null or p_into is null or p_from = p_into then
    raise exception '합칠 카테고리가 맞지 않습니다.';
  end if;
  update public.inventory_items
    set category_id = p_into, updated_at = now()
    where category_id = p_from;
  update public.inventory_categories
    set active = false, updated_at = now()
    where id = p_from;
  select id into v_item from public.inventory_items where category_id = p_into limit 1;
  insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
  values ('log_' || p_request_key, coalesce(v_item, p_into), null, p_request_key, 'status', null, null, 'merge-category ' || p_from || ' ' || p_into);
  return jsonb_build_object('duplicate', false);
end;
$$;

revoke all on function public.save_inventory_item(jsonb, text[], text, numeric, text) from public;
revoke all on function public.assign_inventory_items(text[], text, text, text) from public;
revoke all on function public.merge_inventory_groups(text, text, text) from public;
revoke all on function public.merge_inventory_suppliers(text, text, text) from public;
revoke all on function public.merge_inventory_categories(text, text, text) from public;
grant execute on function public.save_inventory_item(jsonb, text[], text, numeric, text) to anon, authenticated;
grant execute on function public.assign_inventory_items(text[], text, text, text) to anon, authenticated;
grant execute on function public.merge_inventory_groups(text, text, text) to anon, authenticated;
grant execute on function public.merge_inventory_suppliers(text, text, text) to anon, authenticated;
grant execute on function public.merge_inventory_categories(text, text, text) to anon, authenticated;

revoke all on function public.apply_inventory_qty(text, text, numeric, text) from public;
revoke all on function public.set_inventory_status(text, text, text) from public;
revoke all on function public.place_inventory_order(text, text, text, text, numeric, numeric, date, text, text) from public;
revoke all on function public.receive_inventory_order(text, numeric, text) from public;
revoke all on function public.cancel_inventory_order(text, text) from public;
grant execute on function public.apply_inventory_qty(text, text, numeric, text) to anon, authenticated;
grant execute on function public.set_inventory_status(text, text, text) to anon, authenticated;
grant execute on function public.place_inventory_order(text, text, text, text, numeric, numeric, date, text, text) to anon, authenticated;
grant execute on function public.receive_inventory_order(text, numeric, text) to anon, authenticated;
grant execute on function public.cancel_inventory_order(text, text) to anon, authenticated;
