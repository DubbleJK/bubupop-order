# 운영 배포 준비 기록 — 부부피오피 재고 v5.3

작성 시각: 2026-12-10  
상태: **백업·점검만 완료. 운영 SQL / main 푸시 / Vercel 배포는 미실시 (승인 대기)**

로컬 보관 폴더(바탕화면):

`bubupop-v5.3-prod-prep-20261210-0504/`

고객 데이터가 들어 있는 DB 백업은 GitHub·외부 공유에 올리지 마세요.

---

## 1. 소스 백업 (완료)

| 파일 | 내용 |
|------|------|
| `backups/bubupop-v5.3-source-20261210-0504.zip` | 현재 검증된 v5.3 전체 소스·SQL·스크립트·문서 (비밀정보 제외) |
| `backups/bubupop-prod-main-1fdba54-source-20261210-0504.zip` | 현재 원격 `main` 배포 커밋 소스 |
| `recovery/bubupop-recovery-build-auth-v5.3-20261210-0504.zip` | 서버 인증 대응 가능 복구용 프론트 `dist` 빌드 |
| `docs/prod-deploy-commit.txt` | 배포 커밋 메타 |

제외됨: `.env`, `.env.*.local`, API 키, `node_modules`, `dist`(소스 zip), `.git`

---

## 2. 기존 운영 버전 (Git)

| 항목 | 값 |
|------|-----|
| 브랜치 | `main` = `origin/main` |
| 커밋 | `1fdba54199a071e8f72ddf0b7b5efc646a837ce7` |
| 일시 | 2026-12-10 00:29:55 +0900 |
| 메시지 | 발주서 화면을 비밀번호로 열고, 목록과 추가체크를 매장에서 바로 쓰게 한다. |
| v5.3 재고 코드 | **로컬 미커밋·미푸시** (아직 운영 프론트에 없음) |

---

## 3~4. 운영 Supabase 사전 점검 (읽기 전용)

프로브 결과: `db/prod-readonly-probe-20261210-0504.json`  
(행 내용·고객명 미저장. 건수·존재 여부만)

| 구분 | 운영 상태 |
|------|-----------|
| 호스트 | `hkklemgugvfskfhgrndr.supabase.co` |
| 테스트 호스트 | `ltxydsacgddmqyuztigs.supabase.co` (**다름 — 혼입 없음**) |
| `orders` 익명 | **열림** (약 **397**건 조회 가능) |
| `order_money` 익명 | 차단(401) |
| `inventory_*` 테이블 | **없음** (404) |
| `shop_session_ok` / `verify_shop_pin` | **없음** (서버 PIN SQL 미적용) |
| `refresh_inventory_alerts` 등 v5.3 RPC | **없음** |

→ 운영 DB에는 아직 **매장 서버 인증 SQL·재고 SQL이 적용되지 않은 상태**입니다.  
프론트 커밋의 비밀번호는 클라이언트 게이트 중심이고, DB fail-closed 세션은 배포 시 새로 올라갑니다.

### 운영 DB 로컬 덤프 · 복구 검증 (완료 · 2026-12-10)

보관 위치: `C:\Bubupop-Backup\20261210-pre-v5.3\db\` (Git 금지)

| 파일 | 내용 |
|------|------|
| `roles.sql` | 역할·권한 |
| `schema.sql` | 테이블·함수·정책·RLS·GRANT |
| `data.sql` | 데이터 COPY |
| `counts.txt` / `verify.txt` / `BACKUP-REPORT.txt` | 건수·무결성 |
| `LOCAL-RESTORE-TEST.txt` | 로컬 복구 테스트 결과 |

덤프 건수: `orders=398` (설정행 포함, 비설정 `394`), `order_money=394`  
로컬 복구 테스트: **PASS** (`orders=398`, `order_money=394`, join=`394`)

대시보드 **Backup/PITR** 은 배포 직전에도 한 번 더 확인하세요.

---

## 5. 운영에 적용할 최종 SQL 순서

운영은 인증·재고가 모두 비어 있으므로 **아래 1→4 전부**가 필요합니다.

| 순서 | 파일 | 비고 |
|------|------|------|
| 1 | `supabase-shop-auth.sql` | PIN·세션·시도 제한 |
| 2 | `supabase-shop-auth-orders.sql` | 발주서 익명 차단·세션 조회 |
| 3 | `supabase-inventory-checks.sql` | 재고 테이블·기본 RPC |
| 4 | `supabase-inventory-v5.3.sql` | 자동주문·예약일·알림 (보안 회수 포함) |

**실행 금지:** `supabase-test-bootstrap.sql`, `supabase-test-seed.sql`, 테스트 핫픽스만 단독으로 운영에 넣는 실수  
(핫픽스 내용은 본편 v5.3에 이미 포함)

`v5.3` / `inventory-checks` 모두 **`orders` / `order_money` 행을 삭제·truncate 하지 않음** (사전 점검 통과).

---

## 6. 배포 실패 시 단계별 복구

| 단계 | 증상 | 복구 |
|------|------|------|
| A. SQL 1~2 중 실패 | 로그인/발주 이상 | **즉시 중단** → DB Backup/PITR 복원. `supabase-shop-auth-restore.sql`은 테스트에서 검증된 절차로만. 익명 `using (true)` 복구 금지 |
| B. SQL 3~4 실패 | 발주서는 되나 재고 오류 | 발주·금액 테이블은 그대로일 가능성 큼. 백업 복원 또는 재고 함수만 재적용. 프론트는 미설치 안내로 발주 유지 가능 |
| C. 프론트만 문제 | UI 오류 | Vercel 직전 배포 Rollback. 또는 `recovery/bubupop-recovery-build-auth-v5.3-*.zip`의 `dist` + 운영 환경변수 |
| D. 인증 적용 후 구버전 프론트 | 세션 헤더 없음 | **구 커밋만** 올리면 발주 목록이 비거나 실패할 수 있음. 복구 빌드는 **인증 지원 빌드** 사용 |

---

## 7. 발주서·금액 손실 사전 점검

- `supabase-inventory-v5.3.sql`: `orders`/`order_money` 미언급, DROP/TRUNCATE 없음  
- `supabase-inventory-checks.sql`: 명시적으로 발주서 권한·데이터를 바꾸지 않음  
- `supabase-shop-auth-orders.sql`: **정책·RPC 중심**. 적용 시 익명 조회가 막히고 세션 조회로 전환 (행 삭제가 아님)  
- 금액 `order_money`는 이미 익명 401 → 배포 후에도 세션 경유로 유지되는 구조 유지 필요  

**승인 후 배포 직전**에 대시보드 백업을 한 뒤 SQL을 실행하세요.

---

## 8. 테스트 설정 혼입 방지

| 확인 | 결과 |
|------|------|
| 운영 `.env` 호스트 | `hkklemgugvfskfhgrndr.supabase.co` |
| 테스트 `.env.test.local` 호스트 | `ltxydsacgddmqyuztigs.supabase.co` |
| `npm run dev` | 운영 `.env` |
| `npm run dev:test` | 테스트 모드 `:5174` |
| 검증 스크립트 | `.env.test.local`만 사용하도록 작성됨 |
| Vercel | 운영 프로젝트 환경변수 유지 (이번 준비에서 변경 안 함) |

---

## 9. 복구용 빌드

`recovery/bubupop-recovery-build-auth-v5.3-20261210-0504.zip`

- v5.3 RC `dist` (서버 세션 헤더·재고 미설치 안내 포함)
- `.env` 미포함 → 배포 시 **운영** URL/anon key 사용
- 서버 인증 SQL 적용 이후에도 사용 가능

---

## 10. 재고 SQL 전 미설치 오류 처리

코드상 이미 처리됨 (추가 수정 없음):

- `loadInventory`가 테이블 없음(`PGRST205` 등) → `missing: true`
- UI: 「재고 표가 아직 없습니다. Supabase에서 supabase-inventory-checks.sql 을 한 번 실행해 주세요.」
- 발주서 저장은 재고 없어도 진행, 확인 요청만 보류 안내 가능
- 운영에 재고 테이블이 없는 현재 상태와 일치

프론트를 먼저 올리고 SQL을 나중에 해도 발주 업무는 유지되고 재고만 안내 문구가 뜹니다.  
권장 순서는 그래도 **SQL 1→4 후 프론트** 또는 **짧은 점검 창에서 SQL과 프론트를 연속 적용**.

---

## 대표님 직접 작업 체크리스트 (승인 전)

1. [ ] 운영 Supabase **Backup/PITR** 확인·스냅샷 (배포 직전 재확인)  
2. [x] `orders` / `order_money` 로컬 dump → `C:\Bubupop-Backup\20261210-pre-v5.3\db\` (Git 금지)  
3. [x] 로컬 복구 테스트 PASS (`LOCAL-RESTORE-TEST.txt`)  
4. [ ] 바탕화면 `bubupop-v5.3-prod-prep-20261210-0504` 폴더 보관 위치 확인  
5. [ ] 이전 ZIP `bubupop-v5.3-release-candidate-*.zip` 와 중복 보관  
6. [x] 승인 전에는 SQL 실행·`git push`·Vercel 배포 하지 않기  

## 승인 후 배포 시 작업 순서 (아직 실행하지 말 것)

1. 운영 SQL Editor: `shop-auth` → `shop-auth-orders` → `inventory-checks` → `inventory-v5.3`  
2. 익명으로 `orders`가 더 이상 목록으로 열리지 않는지 확인  
3. PIN 로그인 후 발주·금액 건수 확인  
4. `main` 반영·푸시 → Vercel 배포  
5. 스모크: 로그인, 발주, 재고 미설치→설치 후 자동주문·탭 색
