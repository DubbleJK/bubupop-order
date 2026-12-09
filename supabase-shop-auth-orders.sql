-- 발주서 권한 전환. 승인 전에는 실행하지 않는다.
-- 새 화면이 배포된 뒤에만, 그리고 supabase-inventory-checks.sql 을 먼저 실행한 뒤에만 실행한다.
-- 이 파일을 지금 배포된 화면보다 먼저 실행하면 직원 발주서가 열리지 않는다.
-- public.orders 행은 지우지 않는다. inventory_ 로 시작하는 표도 지우지 않는다.
-- 재고 데이터가 이미 있으면 롤백할 때 그 데이터를 삭제하지 않는다.

-- 1. 발주서 표는 매장 세션이 있을 때만 읽고 쓴다.
--    가계부 비밀번호 행과 매장 PIN 행은 화면에서 직접 읽지 못한다.
drop policy if exists "Allow all for orders" on public.orders;
drop policy if exists "orders_select" on public.orders;
drop policy if exists "orders_insert" on public.orders;
drop policy if exists "orders_update" on public.orders;
drop policy if exists "orders_delete" on public.orders;

create policy "orders_select"
  on public.orders
  for select
  to anon, authenticated
  using (
    public.shop_session_ok()
    and id <> '__settings_ledger_password__'
    and id <> '__settings_shop_pin__'
  );

create policy "orders_insert"
  on public.orders
  for insert
  to anon, authenticated
  with check (
    public.shop_session_ok()
    and id <> '__settings_ledger_password__'
    and id <> '__settings_shop_pin__'
  );

create policy "orders_update"
  on public.orders
  for update
  to anon, authenticated
  using (
    public.shop_session_ok()
    and id <> '__settings_ledger_password__'
    and id <> '__settings_shop_pin__'
  )
  with check (
    public.shop_session_ok()
    and id <> '__settings_ledger_password__'
    and id <> '__settings_shop_pin__'
  );

create policy "orders_delete"
  on public.orders
  for delete
  to anon, authenticated
  using (
    public.shop_session_ok()
    and id <> '__settings_ledger_password__'
    and id <> '__settings_shop_pin__'
  );

-- 2. 금액이 빠진 공개 목록도 같은 권한을 탄다.
--    뷰 소유자 권한으로 행 보안을 우회하지 않는다.
do $$
begin
  if exists (
    select 1 from pg_views
    where schemaname = 'public' and viewname = 'orders_public'
  ) then
    execute 'alter view public.orders_public set (security_invoker = true)';
  end if;
end $$;

-- 3. 금액 함수는 보안 정의자라 행 보안을 통과한다.
--    세션이 없으면 여기서 거절한다. 함수 본문은 supabase-ledger-security.sql 과 같다.

create or replace function public.check_ledger_password(pw text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.shop_session_ok() then
    return false;
  end if;
  return public.ledger_password_ok(pw);
end;
$$;

create or replace function public.set_ledger_password(current_pw text, new_pw text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if new_pw is null or length(btrim(new_pw)) = 0 then
    raise exception 'empty password';
  end if;
  if not public.ledger_password_ok(current_pw) then
    raise exception 'invalid password';
  end if;
  insert into public.orders (id, date_key, order_data)
  values (
    '__settings_ledger_password__',
    '1970-01-01',
    jsonb_build_object(
      'passwordHash',
      encode(sha256(convert_to(new_pw, 'utf8')), 'hex')
    )
  )
  on conflict (id) do update
  set order_data = excluded.order_data,
      date_key = excluded.date_key;
end;
$$;

create or replace function public.save_order_money(
  order_id text,
  amount numeric default null,
  is_paid boolean default null,
  touch_amount boolean default true,
  touch_paid boolean default true
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if order_id is null or order_id = '' or order_id = '__settings_ledger_password__' then
    raise exception 'invalid order';
  end if;
  if not exists (select 1 from public.orders where id = order_id) then
    raise exception 'missing order';
  end if;
  if not touch_amount and not touch_paid then
    return;
  end if;
  insert into public.order_money (id, quote_amount, paid)
  values (
    order_id,
    case when touch_amount then amount else null end,
    case when touch_paid then coalesce(is_paid, false) else false end
  )
  on conflict (id) do update
  set quote_amount = case when touch_amount then excluded.quote_amount else public.order_money.quote_amount end,
      paid = case when touch_paid then excluded.paid else public.order_money.paid end;
end;
$$;

create or replace function public.fetch_ledger(pw text, month_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  result jsonb;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  if not public.ledger_password_ok(pw) then
    raise exception 'invalid password';
  end if;
  if month_key is null or month_key !~ '^\d{4}-\d{2}$' then
    raise exception 'invalid month';
  end if;
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'date_key', o.date_key,
      'order_data',
        (o.order_data - 'quoteAmount' - 'paid')
        || jsonb_strip_nulls(jsonb_build_object('quoteAmount', m.quote_amount))
        || jsonb_build_object('paid', coalesce(m.paid, false))
    )
    order by o.date_key, o.created_at
  ), '[]'::jsonb)
  into result
  from public.orders o
  left join public.order_money m on m.id = o.id
  where o.id <> '__settings_ledger_password__'
    and o.id <> '__settings_shop_pin__'
    and o.date_key >= month_key || '-01'
    and o.date_key < to_char((to_date(month_key || '-01', 'YYYY-MM-DD') + interval '1 month')::date, 'YYYY-MM-DD');
  return result;
end;
$$;

revoke all on function public.check_ledger_password(text) from public;
revoke all on function public.set_ledger_password(text, text) from public;
revoke all on function public.save_order_money(text, numeric, boolean, boolean, boolean) from public;
revoke all on function public.fetch_ledger(text, text) from public;
grant execute on function public.check_ledger_password(text) to anon, authenticated;
grant execute on function public.set_ledger_password(text, text) to anon, authenticated;
grant execute on function public.save_order_money(text, numeric, boolean, boolean, boolean) to anon, authenticated;
grant execute on function public.fetch_ledger(text, text) to anon, authenticated;

-- PIN 해시는 shop_secrets 로 복사된 뒤에만 설정 행에서 지운다.
-- 설정 행 자체는 남긴다. 발주서 행은 건드리지 않는다.
do $$
begin
  if to_regclass('public.shop_secrets') is not null then
    if to_regclass('public.orders') is not null then
      update public.orders
      set order_data = (coalesce(order_data, '{}'::jsonb) - 'pinHash') || jsonb_build_object('retired', true)
      where id = '__settings_shop_pin__'
        and order_data ? 'pinHash'
        and exists (
          select 1 from public.shop_secrets
          where id = 'shop' and length(pin_hash) > 0
        );
    end if;
  end if;
end $$;

notify pgrst, 'reload schema';
