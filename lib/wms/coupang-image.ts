/**
 * 광고센터 '상품 기회 탐색'의 대표이미지 값은 `retail/images/….jpg` 처럼 뒷부분만 온다(2026-12-31 확인).
 * 화면에 보여 줄 때만 쿠팡 이미지 서버 주소를 붙인다. 이미 전체 주소면 그대로 둔다.
 */
const full = (path: string, base: string) => {
  const value = (path || "").trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith("//")) return `https:${value}`;
  return base + value.replace(/^\/+/, "");
};
export const coupangThumbUrl = (path: string) => full(path, "https://thumbnail.coupangcdn.com/thumbnails/remote/230x230ex/image/");
export const coupangImageUrl = (path: string) => full(path, "https://img1a.coupangcdn.com/image/");
