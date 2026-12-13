-- 매장 세션. 발주서 권한과 재고 표는 이 파일에서 바꾸지 않는다.
-- 승인 전에는 실행하지 않는다.
-- 이 파일만 실행하면 새 화면이 서버 PIN으로 로그인할 수 있다.
-- 지금 배포된 화면은 발주서를 그대로 읽고 쓴다.
-- 익명 발주서 접근을 막는 SQL은 supabase-shop-auth-orders.sql 이다.
-- 그 파일은 새 화면이 배포된 뒤에만 실행한다.
-- 재실행해도 나중에 바꾼 PIN 해시를 덮어쓰지 않는다. 발주서 행은 지우지 않는다.

create extension if not exists pgcrypto with schema extensions;

create table if not exists public.shop_secrets (
  id text primary key,
  pin_hash text not null,
  hash_kind text not null default 'sha256',
  updated_at timestamptz not null default now(),
  constraint shop_secrets_kind_chk check (hash_kind in ('sha256', 'bcrypt'))
);

create table if not exists public.shop_sessions (
  token_hash text primary key,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists public.shop_pin_attempts (
  id bigint generated always as identity primary key,
  ok boolean not null,
  device_id text not null default '',
  created_at timestamptz not null default now()
);

alter table public.shop_pin_attempts add column if not exists device_id text not null default '';

alter table public.shop_secrets enable row level security;
alter table public.shop_sessions enable row level security;
alter table public.shop_pin_attempts enable row level security;

revoke all on table public.shop_secrets from public, anon, authenticated;
revoke all on table public.shop_sessions from public, anon, authenticated;
revoke all on table public.shop_pin_attempts from public, anon, authenticated;

create index if not exists shop_pin_attempts_created_idx
  on public.shop_pin_attempts (created_at desc);
create index if not exists shop_sessions_expires_idx
  on public.shop_sessions (expires_at);

do $$
declare
  v_hash text;
begin
  v_hash := encode(extensions.digest('0000', 'sha256'), 'hex');
  if to_regclass('public.orders') is not null then
    select order_data->>'pinHash'
      into v_hash
    from public.orders
    where id = '__settings_shop_pin__'
      and coalesce(order_data->>'pinHash', '') ~ '^[0-9a-f]{64}$';
    if v_hash is null or v_hash !~ '^[0-9a-f]{64}$' then
      v_hash := encode(extensions.digest('0000', 'sha256'), 'hex');
    end if;
  end if;
  insert into public.shop_secrets (id, pin_hash, hash_kind)
  select 'shop', v_hash, 'sha256'
  where not exists (select 1 from public.shop_secrets where id = 'shop');
end $$;

create or replace function public.shop_session_ok()
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_headers text;
  v_token text;
begin
  v_headers := current_setting('request.headers', true);
  if v_headers is null or btrim(v_headers) = '' then
    return false;
  end if;
  begin
    v_token := v_headers::json->>'x-shop-session';
  exception when others then
    return false;
  end;
  if v_token is null or length(v_token) < 32 then
    return false;
  end if;
  return exists (
    select 1
    from public.shop_sessions
    where token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex')
      and expires_at > now()
  );
end;
$$;

revoke all on function public.shop_session_ok() from public;
grant execute on function public.shop_session_ok() to anon, authenticated;

create or replace function public.shop_pin_matches(p_pin text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hash text;
  v_kind text;
begin
  select pin_hash, hash_kind into v_hash, v_kind
  from public.shop_secrets
  where id = 'shop';
  if v_hash is null then
    return false;
  end if;
  if v_kind = 'bcrypt' then
    return extensions.crypt(p_pin, v_hash) = v_hash;
  end if;
  return encode(extensions.digest(p_pin, 'sha256'), 'hex') = v_hash;
end;
$$;

revoke all on function public.shop_pin_matches(text) from public, anon, authenticated;

-- 빈 문자열이면 통과. 그 외에는 직원에게 보여줄 잠금 문구.
create or replace function public.shop_pin_limited(p_device text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_device text := left(coalesce(p_device, ''), 64);
  v_shop integer;
  v_device_fails integer;
begin
  select count(*) into v_shop
  from public.shop_pin_attempts
  where ok = false
    and created_at > now() - interval '15 minutes';
  if v_shop >= 80 then
    return '매장 로그인이 잠시 잠겼습니다. 15분 뒤에 다시 시도해 주세요.';
  end if;
  select count(*) into v_device_fails
  from public.shop_pin_attempts
  where ok = false
    and device_id = v_device
    and created_at > now() - interval '15 minutes';
  if v_device_fails >= 5 then
    return '이 기기에서는 잠시 후 다시 시도해 주세요.';
  end if;
  return '';
end;
$$;

revoke all on function public.shop_pin_limited(text) from public, anon, authenticated;

create or replace function public.shop_session_issue()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text;
begin
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.shop_sessions (token_hash, expires_at)
  values (encode(extensions.digest(v_token, 'sha256'), 'hex'), now() + interval '10 hours');
  delete from public.shop_sessions where expires_at <= now();
  delete from public.shop_pin_attempts where created_at < now() - interval '30 days';
  return v_token;
end;
$$;

revoke all on function public.shop_session_issue() from public, anon, authenticated;

drop function if exists public.verify_shop_pin(text);

create or replace function public.verify_shop_pin(p_pin text, p_device text default '')
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limited text;
  v_device text := left(coalesce(p_device, ''), 64);
begin
  v_limited := public.shop_pin_limited(v_device);
  if v_limited <> '' then
    return '!' || v_limited;
  end if;
  -- 예외를 던지면 실패 기록이 함께 취소된다. 문장으로 돌려줘야 기록이 남는다.
  if p_pin is null or btrim(p_pin) = '' or not public.shop_pin_matches(btrim(p_pin)) then
    insert into public.shop_pin_attempts (ok, device_id) values (false, v_device);
    return '!비밀번호가 맞지 않습니다.';
  end if;
  insert into public.shop_pin_attempts (ok, device_id) values (true, v_device);
  delete from public.shop_pin_attempts
  where ok = false
    and device_id = v_device;
  return public.shop_session_issue();
end;
$$;

revoke all on function public.verify_shop_pin(text, text) from public;
grant execute on function public.verify_shop_pin(text, text) to anon, authenticated;

drop function if exists public.change_shop_pin(text, text);

create or replace function public.change_shop_pin(p_current text, p_next text, p_device text default '')
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limited text;
  v_device text := left(coalesce(p_device, ''), 64);
  v_next text;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  v_limited := public.shop_pin_limited(v_device);
  if v_limited <> '' then
    return '!' || v_limited;
  end if;
  v_next := btrim(coalesce(p_next, ''));
  if char_length(v_next) < 6 then
    return '!새 비밀번호는 6자리 이상으로 정해 주세요.';
  end if;
  if not public.shop_pin_matches(btrim(coalesce(p_current, ''))) then
    insert into public.shop_pin_attempts (ok, device_id) values (false, v_device);
    return '!비밀번호가 맞지 않습니다.';
  end if;
  update public.shop_secrets
    set pin_hash = extensions.crypt(v_next, extensions.gen_salt('bf', 8)),
        hash_kind = 'bcrypt',
        updated_at = now()
    where id = 'shop';
  -- WHERE 가 없으면 데이터베이스가 전체 삭제를 거절한다.
  delete from public.shop_sessions
  where token_hash is not null;
  insert into public.shop_pin_attempts (ok, device_id) values (true, v_device);
  return public.shop_session_issue();
end;
$$;

revoke all on function public.change_shop_pin(text, text, text) from public;
grant execute on function public.change_shop_pin(text, text, text) to anon, authenticated;

create or replace function public.revoke_shop_session()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_headers text;
  v_token text;
begin
  v_headers := current_setting('request.headers', true);
  if v_headers is null or btrim(v_headers) = '' then
    return;
  end if;
  begin
    v_token := v_headers::json->>'x-shop-session';
  exception when others then
    return;
  end;
  if v_token is null or length(v_token) < 32 then
    return;
  end if;
  delete from public.shop_sessions
  where token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex')
     or expires_at <= now();
end;
$$;

revoke all on function public.revoke_shop_session() from public;
grant execute on function public.revoke_shop_session() to anon, authenticated;

create or replace function public.shop_auth_report()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_recent integer;
  v_kept integer;
begin
  if not public.shop_session_ok() then
    raise exception '로그인이 필요합니다.';
  end if;
  select count(*) into v_recent
  from public.shop_pin_attempts
  where ok = false
    and created_at > now() - interval '15 minutes';
  select count(*) into v_kept
  from public.shop_pin_attempts
  where ok = false
    and created_at > now() - interval '30 days';
  return jsonb_build_object(
    'failures15m', v_recent,
    'failures30d', v_kept,
    'shopLocked', v_recent >= 80
  );
end;
$$;

revoke all on function public.shop_auth_report() from public;
grant execute on function public.shop_auth_report() to anon, authenticated;

notify pgrst, 'reload schema';
