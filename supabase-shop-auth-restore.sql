-- 복구용. 발주서와 재고 행은 지우지 않는다.
-- 익명 조회를 다시 여는 정책은 만들지 않는다.
-- 보안 SQL 적용 뒤에 Vercel을 1fdba54로 되돌려도 발주서는 열리지 않는다.
-- 복구 화면은 서버 세션을 보내는 v5.2 화면이다.
-- 세션 함수가 없으면 supabase-shop-auth.sql 을 먼저 다시 실행한다.

do $$
begin
  if to_regprocedure('public.shop_session_ok()') is null then
    raise exception '먼저 supabase-shop-auth.sql 을 실행하세요.';
  end if;
end $$;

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

notify pgrst, 'reload schema';
