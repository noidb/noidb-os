/** 도매매 '최저판매준수가격' 자동값: 도매매 판매가 × 3, 100원 단위 올림. 도매매 판매가가 없으면 null. */
export function autoMinComplyPrice(domemaePrice: string): string | null {
  const base = Number(String(domemaePrice ?? "").replace(/[^\d:]/g, "").split(":").pop() || 0);
  if (!base) return null;
  return String(Math.ceil((base * 3) / 100) * 100);
}

/** 직접 입력한 값이 있으면 그 값(숫자만), 없으면 자동값. */
export function resolveMinComplyPrice(override: string | undefined, domemaePrice: string): string | null {
  const digits = String(override ?? "").replace(/[^\d]/g, "");
  return digits && Number(digits) > 0 ? String(Number(digits)) : autoMinComplyPrice(domemaePrice);
}
