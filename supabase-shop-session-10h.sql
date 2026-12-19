-- 로그인 유지 시간을 10시간으로 바꾸고, 같은 접속 주소는 그 시간 안에서만 비밀번호 없이 잇는다.
-- 발주서 행과 비밀번호 해시는 바꾸지 않는다. 다시 실행해도 된다.

alter table public.shop_sessions add column if not exists client_ip text not null default '';

create index if not exists shop_sessions_ip_idx
  on public.shop_sessions (client_ip, expires_at);

create or replace function public.shop_client_ip()
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_headers json;
  v_ip text;
begin
  begin
    v_headers := current_setting('request.headers', true)::json;
  exception when others then
    return '';
  end;
  if v_headers is null then
    return '';
  end if;
  v_ip := coalesce(
    nullif(btrim(v_headers->>'cf-connecting-ip'), ''),
    nullif(btrim(v_headers->>'x-real-ip'), ''),
    nullif(btrim(split_part(coalesce(v_headers->>'x-forwarded-for', ''), ',', 1)), '')
  );
  return left(coalesce(v_ip, ''), 64);
end;
$$;

revoke all on function public.shop_client_ip() from public, anon, authenticated;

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
  insert into public.shop_sessions (token_hash, expires_at, client_ip)
  values (
    encode(extensions.digest(v_token, 'sha256'), 'hex'),
    now() + interval '10 hours',
    public.shop_client_ip()
  );
  delete from public.shop_sessions where expires_at <= now();
  delete from public.shop_pin_attempts where created_at < now() - interval '30 days';
  return v_token;
end;
$$;

revoke all on function public.shop_session_issue() from public, anon, authenticated;

create or replace function public.resume_shop_by_ip()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ip text := public.shop_client_ip();
  v_until timestamptz;
  v_token text;
begin
  if v_ip = '' then
    return '';
  end if;
  select max(expires_at) into v_until
  from public.shop_sessions
  where client_ip = v_ip
    and expires_at > now();
  if v_until is null then
    return '';
  end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.shop_sessions (token_hash, expires_at, client_ip)
  values (encode(extensions.digest(v_token, 'sha256'), 'hex'), v_until, v_ip);
  return v_token || '|' || floor(extract(epoch from v_until) * 1000)::text;
end;
$$;

revoke all on function public.resume_shop_by_ip() from public;
grant execute on function public.resume_shop_by_ip() to anon, authenticated;

create or replace function public.touch_shop_session()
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
  set expires_at = now() + interval '10 hours'
  where token_hash = encode(extensions.digest(v_token, 'sha256'), 'hex')
    and expires_at > now();
end;
$$;

revoke all on function public.touch_shop_session() from public;
grant execute on function public.touch_shop_session() to anon, authenticated;
