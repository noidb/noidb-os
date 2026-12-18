/** 오늘의 홍보 글 템플릿(비용 0원, AI 호출 없음). 맨 앞줄 대가성 문구는 항상 들어간다. */
export const DISCLOSURE = "쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.";
export const FAMILY_NOTE = "※ 이 상품은 판매자 가족이 운영하는 상품입니다.";

export type PromoTone = "plain" | "friendly" | "short";
export const TONES: { id: PromoTone; label: string }[] = [
  { id: "plain", label: "담백한 안내" },
  { id: "friendly", label: "친근한 말투" },
  { id: "short", label: "짧은 한 줄(스레드)" },
];

export interface PromoInput { name: string; price: number; couponRate?: number; link: string; own: boolean }

const won = (n: number) => `${n.toLocaleString("ko-KR")}원`;
/** 쿠폰 할인가(10원 단위 내림) */
export const discounted = (price: number, rate: number) => Math.floor((price * (100 - rate)) / 100 / 10) * 10;

export function composePost(tone: PromoTone, input: PromoInput): string {
  const { name, price, couponRate = 0, link, own } = input;
  const hasCoupon = couponRate > 0 && price > 0;
  const priceLine = price > 0 ? (hasCoupon ? `${won(price)} → 쿠폰 적용 시 ${won(discounted(price, couponRate))} (${couponRate}% 할인)` : won(price)) : "";
  const linkLine = link.trim() || "(파트너스 링크를 붙여 넣어 주세요)";
  const head = [DISCLOSURE, ...(own ? [FAMILY_NOTE] : [])].join("\n");
  let body = "";
  if (tone === "plain") {
    body = [`${name}`, priceLine && `가격: ${priceLine}`, hasCoupon ? "쿠폰은 상품 페이지에서 받을 수 있습니다." : "", `자세한 내용은 아래 링크에서 확인하세요.`, linkLine].filter(Boolean).join("\n");
  } else if (tone === "friendly") {
    body = [`요즘 눈에 들어온 ${name} 소개해요 :)`, priceLine && `지금 ${priceLine}`, hasCoupon ? "쿠폰 받고 사면 더 알뜰해요!" : "", `궁금하신 분은 여기서 봐 주세요 👇`, linkLine].filter(Boolean).join("\n");
  } else {
    body = [`${name}${priceLine ? ` · ${hasCoupon ? `쿠폰가 ${won(discounted(price, couponRate))}` : won(price)}` : ""}`, linkLine].join("\n");
  }
  return `${head}\n\n${body}`;
}
