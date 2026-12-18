import { redirect } from "next/navigation";

/** 2026-12-18 쿠폰 자동 분류는 '마케팅' 탭으로 옮겼습니다. 옛 주소로 들어오면 새 위치로 보냅니다. */
export default function MarketingOpportunityRedirect() {
  redirect("/marketing#coupon");
}
