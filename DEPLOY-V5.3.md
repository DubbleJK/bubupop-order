# 부부피오피 재고 관리 v5.3 배포 안내

최종 배포 후보 버전. 테스트 프로젝트에서 규칙·보안·빌드 검증을 통과한 상태입니다.

**별도 승인 전까지** 운영 DB, 운영 `.env`, `main` 푸시, Vercel 배포를 진행하지 마세요.

---

## 1. 최종 적용 SQL 파일 목록

| 순서 | 파일 | 용도 | 운영 적용 |
|------|------|------|-----------|
| 1 | `supabase-shop-auth.sql` | 매장 PIN·세션·fail-closed 인증 | 미적용 시에만 |
| 2 | `supabase-shop-auth-orders.sql` | 발주서 테이블 세션 잠금 | 미적용 시에만 |
| 3 | `supabase-inventory-checks.sql` | 재고 테이블·RPC 기반 | 미적용 시에만 |
| 4 | `supabase-inventory-v5.3.sql` | 최소재고 자동주문·예약일·알림 평가·헬퍼 권한 회수 | **이번 배포 필수** |

### 보조 파일 (운영에 실행하지 않음)

| 파일 | 용도 |
|------|------|
| `supabase-inventory-v5.3-hotfix-auto-rules-auth.sql` | 테스트에서 구버전 v5.3만 올린 경우 보안 핫픽스. **현재 본편(`supabase-inventory-v5.3.sql`)에 동일 내용이 이미 포함**되어 있어, 본편만 적용하면 핫픽스는 불필요 |
| `supabase-shop-auth-restore.sql` | 인증/세션 복구용 (사고 시) |
| `supabase-test-bootstrap.sql` | 테스트 프로젝트 전용 |
| `supabase-test-seed.sql` | 테스트 시드 전용 (**운영 금지**) |
| `supabase-ledger-security.sql` / `supabase-money-patch.sql` | 장부·금액 관련 (이번 v5.3 범위 밖) |

---

## 2. 운영 배포 순서 (승인 후)

### A. 배포 직전 준비

1. 운영 Supabase **데이터베이스 백업**(대시보드 Backup / PITR)을 확인하거나 수동 스냅샷을 확보합니다.
2. 이 문서와 함께 보관된 **v5.3 ZIP 백업**이 있는지 확인합니다.
3. 운영 `.env` / Vercel 환경변수는 **변경하지 않은 채** 프론트만 교체할 계획인지, SQL도 같이 올릴지 범위를 확정합니다.
4. 테스트 호스트와 운영 호스트가 다른지 다시 확인합니다.

### B. 운영 DB (SQL Editor)

**2026-12-10 운영 사전 점검:** 운영 DB에는 서버 인증 RPC·재고 테이블이 아직 없습니다.
발주서(`orders`) 익명 조회는 열려 있고(약 397건), `order_money`는 익명 차단 상태입니다.
따라서 운영 신규 적용 시 위 표 **1 → 2 → 3 → 4 전부** 실행합니다.

이미 테스트와 같이 인증+재고 기반이 있는 DB라면 **`supabase-inventory-v5.3.sql`만** 실행하면 됩니다.

`supabase-test-*.sql` 과 seed는 **절대 실행하지 않습니다.**
상세 준비 기록은 `OPERATE-PREP-V5.3.md` 를 보세요.

### C. 프론트엔드 (승인 후)

1. 배포 후보 소스를 `main`에 반영·푸시합니다. (승인 전까지 금지)
2. Vercel 배포를 진행합니다. (승인 전까지 금지)
3. 운영 URL에서 PIN 로그인 → 재고 조회 → 발주서 재고 탭 색/건수를 확인합니다.

### D. 배포 후 스모크 체크

- [ ] 익명으로 재고·발주서 목록이 비어 있거나 거부된다
- [ ] 올바른 PIN으로 로그인된다
- [ ] 수량 관리 + 최소재고 이하 + `enough` → `order_now` 자동 전환
- [ ] `order_reserved` 선택 시 다음 달 1일(Asia/Seoul) 저장
- [ ] 예약일 도래 시 조회 후 `order_now` (발주중은 유지)
- [ ] 발주서 재고 탭: 바로주문 빨강+건수 / 예약만 주황 / 없음 기본색
- [ ] 구매 이력·평균 간격·예상 주문일·기기 기본 그룹 UI 유지
- [ ] `apply_inventory_auto_rules` 익명 직접 호출 불가

---

## 3. 기존 데이터 보존

`supabase-inventory-v5.3.sql` 특성:

- `CREATE OR REPLACE FUNCTION` 위주이며 **테이블 DROP / TRUNCATE 없음**
- 기존 `inventory_items`, `inventory_orders`, `inventory_logs`, 발주서(`orders`) 행을 삭제하지 않음
- 재실행해도 멱등하게 함수·권한만 갱신
- 상태 자동 변경은 **조건에 맞는 행만** 이후 조회·수량·저장 경로에서 발생 (일괄 강제 초기화 없음)

보존 권장:

1. 배포 전 운영 DB 백업
2. 필요 시 주요 테이블 CSV/SQL export (`inventory_items`, `inventory_orders`, `inventory_logs`)
3. seed·bootstrap·테스트 스크립트를 운영에서 실행하지 않기

---

## 4. 배포 실패 시 복구

### SQL 적용 중/직후 오류

1. **즉시** 추가 SQL·프론트 배포를 중단합니다.
2. Supabase 백업/PITR로 배포 직전 시점으로 복원합니다. (가장 안전)
3. 함수만 문제인 경우: 이전에 동작하던 `supabase-inventory-checks.sql`의 해당 RPC 정의로 되돌리거나, 백업에서 함수 정의만 복원합니다.
4. 인증이 깨진 경우: `supabase-shop-auth-restore.sql` 내용을 검토한 뒤 **테스트에서 검증된 절차로만** 복구합니다. 익명 전체 공개 정책(`using (true)`)은 넣지 않습니다.

### 프론트만 이상 / DB는 정상

1. Vercel에서 **직전 배포로 Rollback**
2. 운영 `.env`는 그대로 두고 코드만 되돌림

### 데이터 무결성 점검

- `inventory_orders` 열린 발주(`ordered`/`partial`)와 자재 `ordering` 상태 일치
- `inventory_logs.request_key` 유니크 충돌 여부
- PIN 로그인·세션 헤더 동작

### 롤백 시 주의

- v5.3 함수를 구버전으로 바꾸면 최소재고·예약 자동 전환은 멈춤 (의도된 기능 축소)
- 이미 `order_now`로 바뀐 자재 상태를 일괄 되돌리는 SQL은 **기본 제공하지 않음** — 필요 시 백업 기준 복원

---

## 5. 로컬·테스트 검증 스크립트 (운영 실행 금지)

테스트 `.env.test.local` 기준:

```bash
node scripts/check-sql-safety.mjs
node scripts/v5.3-rules-unit.mjs
node scripts/verify-v5.3-rules.mjs
node scripts/verify-v5.3-extra.mjs
npm run build
```

이 스크립트들은 테스트 프로젝트 PIN·URL을 사용합니다. 운영 키로 실행하지 마세요.

---

## 6. 백업 ZIP

배포 후보 소스는 비밀정보·고객 실데이터를 제외한 ZIP으로 별도 보관합니다.

제외: `.env`, `.env.*.local`, API 키, 비밀번호, 토큰, `node_modules`, `dist`, `.git`
