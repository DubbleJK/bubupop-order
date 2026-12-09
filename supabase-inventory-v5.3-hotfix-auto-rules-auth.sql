-- v5.3 핫픽스 (테스트 전용)
-- apply_inventory_auto_rules 익명 직접 호출 차단 + 세션 검사
-- 영향: 함수 본문·권한만 변경. 데이터 삭제 없음. 재실행 가능.
-- 운영 DB에는 실행하지 마세요.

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

revoke all on function public.apply_inventory_auto_rules(text) from public;
revoke all on function public.apply_inventory_auto_rules(text) from anon, authenticated;
revoke all on function public.inventory_seoul_today() from anon, authenticated;
revoke all on function public.inventory_seoul_next_month_first(timestamptz) from anon, authenticated;
revoke all on function public.inventory_item_below_min(text, numeric, numeric) from anon, authenticated;
