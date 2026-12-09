-- 부부피오피 재고 관리 v5.3
-- 최소 재고 → 바로 주문 자동 전환, 다음 달 초 예약일, 조회 시 예약 도래 평가
--
-- 적용 대상: 테스트 Supabase 프로젝트만
-- 선행: supabase-shop-auth.sql, supabase-inventory-checks.sql
-- 재실행: 가능 (create or replace / 멱등 로그)
-- 영향: 기존 자재·발주·이력 행을 삭제하지 않음. 함수만 교체·추가.
-- 운영 DB / 운영 .env / main / Vercel 배포에는 실행하지 마세요.

create or replace function public.inventory_seoul_today()
returns date
language sql
stable
set search_path = public
as $$
  select (timezone('Asia/Seoul', now()))::date;
$$;

create or replace function public.inventory_seoul_next_month_first(p_at timestamptz default now())
returns date
language sql
stable
set search_path = public
as $$
  select (
    date_trunc('month', timezone('Asia/Seoul', p_at)) + interval '1 month'
  )::date;
$$;

-- 수량 관리 + min_qty 명시(null 아님, 0 포함) + qty <= min_qty
create or replace function public.inventory_item_below_min(
  p_manage_mode text,
  p_qty numeric,
  p_min_qty numeric
) returns boolean
language sql
immutable
set search_path = public
as $$
  select p_manage_mode = 'quantity'
    and p_min_qty is not null
    and p_qty is not null
    and p_qty <= p_min_qty;
$$;

-- 원자적 자동 규칙. 호출 전에 해당 행 FOR UPDATE 권장.
-- enough + 최소재고 이하 → order_now
-- order_reserved + 예약일 도래(+발주중 아님) → order_now
-- 이미 목표 상태면 변경·이력 없음 (반복 조회 중복 방지)
create or replace function public.apply_inventory_auto_rules(p_item_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.inventory_items%rowtype;
  v_today date := public.inventory_seoul_today();
  v_before text;
  v_key text;
  v_auto text := null;
  v_notice text := null;
  v_open boolean := false;
begin
  -- 외부 직접 호출 차단용. 상위 RPC가 이미 세션을 확인한 뒤에도 요청 헤더로 통과한다.
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  select * into v_item from public.inventory_items where id = p_item_id for update;
  if not found then
    return jsonb_build_object('changed', false);
  end if;

  select exists (
    select 1 from public.inventory_orders
    where item_id = p_item_id and status in ('ordered', 'partial')
  ) into v_open;

  -- 1) 예약일 도래 → 바로 주문 (발주중 제외)
  if v_item.purchase_status = 'order_reserved'
     and v_item.next_order_date is not null
     and v_item.next_order_date <= v_today
     and not v_open
  then
    v_before := v_item.purchase_status;
    v_key := 'auto|due|' || p_item_id || '|' || v_item.next_order_date::text || '|' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');
    update public.inventory_items
      set purchase_status = 'order_now',
          updated_at = now()
      where id = p_item_id;
    insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
    values (
      'log_' || v_key,
      p_item_id,
      null,
      v_key,
      'status',
      v_item.qty,
      v_item.qty,
      'auto:due ' || v_before || '→order_now date=' || v_item.next_order_date::text
    );
    v_auto := 'due';
    v_notice := '예약 주문일이 되어 바로 주문으로 바꿨습니다.';
    select * into v_item from public.inventory_items where id = p_item_id;
  end if;

  -- 2) 최소 재고: enough 만 order_now 로. reserved/ordering/checked/order_now 유지.
  if public.inventory_item_below_min(v_item.manage_mode, v_item.qty, v_item.min_qty)
     and v_item.purchase_status = 'enough'
  then
    v_before := v_item.purchase_status;
    v_key := 'auto|min|' || p_item_id || '|' || v_item.qty::text || '|' || v_item.min_qty::text || '|' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');
    update public.inventory_items
      set purchase_status = 'order_now',
          updated_at = now()
      where id = p_item_id;
    insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
    values (
      'log_' || v_key,
      p_item_id,
      null,
      v_key,
      'status',
      v_item.qty,
      v_item.qty,
      'auto:min ' || v_before || '→order_now qty=' || v_item.qty::text || ' min=' || v_item.min_qty::text
    );
    v_auto := 'min';
    v_notice := '최소 재고 이하라 바로 주문으로 바꿨습니다.';
    select * into v_item from public.inventory_items where id = p_item_id;
  end if;

  return jsonb_build_object(
    'changed', v_auto is not null,
    'auto', v_auto,
    'notice', v_notice,
    'purchase_status', v_item.purchase_status,
    'next_order_date', v_item.next_order_date,
    'below_min', public.inventory_item_below_min(v_item.manage_mode, v_item.qty, v_item.min_qty)
  );
end;
$$;

-- 로그인 후 재고/알림 조회 시 예약 도래·최소재고를 서버에서 일괄 평가
create or replace function public.refresh_inventory_alerts()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id text;
  v_changed int := 0;
  v_result jsonb;
  v_urgent int := 0;
  v_reserved int := 0;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;

  for v_id in
    select id from public.inventory_items
    where purchase_status = 'order_reserved'
       or (
         manage_mode = 'quantity'
         and min_qty is not null
         and qty is not null
         and qty <= min_qty
         and purchase_status = 'enough'
       )
    order by id
    for update
  loop
    v_result := public.apply_inventory_auto_rules(v_id);
    if coalesce((v_result->>'changed')::boolean, false) then
      v_changed := v_changed + 1;
    end if;
  end loop;

  select
    count(*) filter (where purchase_status = 'order_now'),
    count(*) filter (where purchase_status = 'order_reserved')
  into v_urgent, v_reserved
  from public.inventory_items;

  return jsonb_build_object(
    'changed', v_changed,
    'urgent', v_urgent,
    'reserved', v_reserved
  );
end;
$$;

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
  v_auto jsonb;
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
  v_auto := public.apply_inventory_auto_rules(p_item_id);
  return jsonb_build_object(
    'duplicate', false,
    'before', v_before,
    'after', v_after,
    'auto', v_auto->>'auto',
    'notice', v_auto->>'notice',
    'purchase_status', v_auto->>'purchase_status',
    'below_min', v_auto->'below_min'
  );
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
  v_date date;
  v_auto jsonb;
  v_notice text := null;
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

  v_date := v_item.next_order_date;
  if p_status = 'order_reserved' then
    -- 새로 예약에 진입하면 다음 달 1일로. 이미 예약 중이면 기존 날짜 유지.
    if v_item.purchase_status is distinct from 'order_reserved' then
      v_date := public.inventory_seoul_next_month_first();
    elsif v_date is null then
      v_date := public.inventory_seoul_next_month_first();
    end if;
  end if;

  update public.inventory_items
    set purchase_status = p_status,
        next_order_date = case when p_status = 'order_reserved' then v_date else next_order_date end,
        last_checked_at = case when p_status = 'checked' then now() else last_checked_at end,
        updated_at = now()
    where id = p_item_id;
  insert into public.inventory_logs (id, item_id, order_id, request_key, kind, before_qty, after_qty, note)
  values (
    'log_' || p_request_key,
    p_item_id,
    null,
    p_request_key,
    'status',
    v_item.qty,
    v_item.qty,
    case
      when p_status = 'order_reserved' then p_status || ' date=' || coalesce(v_date::text, '')
      else p_status
    end
  );

  v_auto := public.apply_inventory_auto_rules(p_item_id);

  if coalesce(v_auto->>'auto', '') = 'min' then
    v_notice := coalesce(v_auto->>'notice', '최소 재고 이하라 바로 주문으로 바꿨습니다.');
  elsif coalesce(v_auto->>'auto', '') = 'due' then
    v_notice := coalesce(v_auto->>'notice', '예약 주문일이 되어 바로 주문으로 바꿨습니다.');
  elsif p_status = 'enough' and coalesce((v_auto->>'below_min')::boolean, false) then
    v_notice := '최소 재고 이하입니다. 충분으로 두어도 부족 상태로 안내됩니다.';
  elsif p_status = 'order_reserved' then
    v_notice := '다음 주문일: ' || coalesce((v_auto->>'next_order_date'), v_date::text, '');
  end if;

  return jsonb_build_object(
    'duplicate', false,
    'auto', v_auto->>'auto',
    'notice', v_notice,
    'purchase_status', coalesce(v_auto->>'purchase_status', p_status),
    'next_order_date', v_auto->>'next_order_date',
    'below_min', v_auto->'below_min'
  );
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
  v_auto jsonb;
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
  v_auto := public.apply_inventory_auto_rules(v_item.id);
  return jsonb_build_object(
    'duplicate', false,
    'status', v_status,
    'auto', v_auto->>'auto',
    'notice', v_auto->>'notice',
    'purchase_status', v_auto->>'purchase_status'
  );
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
  v_auto jsonb;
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
  v_auto := public.apply_inventory_auto_rules(v_item.id);
  return jsonb_build_object(
    'duplicate', false,
    'auto', v_auto->>'auto',
    'notice', v_auto->>'notice',
    'purchase_status', v_auto->>'purchase_status'
  );
end;
$$;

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
  v_old public.inventory_items%rowtype;
  v_status text;
  v_date date;
  v_explicit_date boolean;
  v_auto jsonb;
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

  select * into v_old from public.inventory_items where id = v_id for update;
  v_before := v_old.qty;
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

  v_status := coalesce(p_item->>'purchase_status', coalesce(v_old.purchase_status, 'enough'));
  v_explicit_date := not (coalesce(p_item->>'next_order_date', '') = '');
  if v_explicit_date then
    v_date := (p_item->>'next_order_date')::date;
  elsif v_status = 'order_reserved' then
    if v_old.purchase_status = 'order_reserved' and v_old.next_order_date is not null then
      v_date := v_old.next_order_date;
    else
      -- 새 예약: 이전 예약 잔여일을 재사용하지 않음
      v_date := public.inventory_seoul_next_month_first();
    end if;
  else
    v_date := v_old.next_order_date;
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
    v_status,
    nullif(p_item->>'category_id', ''),
    nullif(p_item->>'supplier_id', ''),
    v_mode,
    case when p_item->'order_qty' is null or jsonb_typeof(p_item->'order_qty') = 'null' or p_item->>'order_qty' = '' then null else (p_item->>'order_qty')::numeric end,
    case when p_item->'unit_price' is null or jsonb_typeof(p_item->'unit_price') = 'null' or p_item->>'unit_price' = '' then null else (p_item->>'unit_price')::numeric end,
    case when p_item->'lead_days' is null or jsonb_typeof(p_item->'lead_days') = 'null' or p_item->>'lead_days' = '' then null else (p_item->>'lead_days')::numeric end,
    v_date,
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

  v_auto := public.apply_inventory_auto_rules(v_id);
  return jsonb_build_object(
    'duplicate', false,
    'auto', v_auto->>'auto',
    'notice', v_auto->>'notice',
    'purchase_status', v_auto->>'purchase_status',
    'next_order_date', v_auto->>'next_order_date',
    'below_min', v_auto->'below_min'
  );
end;
$$;

revoke all on function public.inventory_seoul_today() from public;
revoke all on function public.inventory_seoul_next_month_first(timestamptz) from public;
revoke all on function public.inventory_item_below_min(text, numeric, numeric) from public;
revoke all on function public.apply_inventory_auto_rules(text) from public;
revoke all on function public.refresh_inventory_alerts() from public;
revoke all on function public.apply_inventory_qty(text, text, numeric, text) from public;
revoke all on function public.set_inventory_status(text, text, text) from public;
revoke all on function public.receive_inventory_order(text, numeric, text) from public;
revoke all on function public.cancel_inventory_order(text, text) from public;
revoke all on function public.save_inventory_item(jsonb, text[], text, numeric, text) from public;

revoke all on function public.inventory_seoul_today() from anon, authenticated;
revoke all on function public.inventory_seoul_next_month_first(timestamptz) from anon, authenticated;
revoke all on function public.inventory_item_below_min(text, numeric, numeric) from anon, authenticated;
-- 내부 헬퍼: 클라이언트가 직접 호출하지 않는다. 세션 검사도 함수 본문에 있다.
revoke all on function public.apply_inventory_auto_rules(text) from anon, authenticated;

grant execute on function public.refresh_inventory_alerts() to anon, authenticated;
grant execute on function public.apply_inventory_qty(text, text, numeric, text) to anon, authenticated;
grant execute on function public.set_inventory_status(text, text, text) to anon, authenticated;
grant execute on function public.receive_inventory_order(text, numeric, text) to anon, authenticated;
grant execute on function public.cancel_inventory_order(text, text) to anon, authenticated;
grant execute on function public.save_inventory_item(jsonb, text[], text, numeric, text) to anon, authenticated;
