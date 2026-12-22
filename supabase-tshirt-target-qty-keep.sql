-- 티셔츠 기준 수량을 바꾸기 전에, 지금 값과 보존 여부를 먼저 본다.
-- 이 파일은 조회만 한다. 수량(qty)과 기준(target_qty)을 바꾸지 않는다.
-- 결과의 plan 칸을 보고, 수동으로 바꾼 값이 있으면 아래 마이그레이션이 그 칸을 건너뛴다.

select
  id,
  kind,
  color,
  size,
  qty,
  target_qty,
  case
    when target_qty is distinct from 10 then '수동값 보존'
    when size in ('110', '120', '130', '140', '150', '160') then '아동 기본값 5로 변경 예정'
    else '성인 기본값 10 유지'
  end as plan
from public.tshirt_stock
order by kind, color, size;
