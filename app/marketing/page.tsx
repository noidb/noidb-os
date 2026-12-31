import AppNavigation from "../AppNavigation";
import PromoPanel from "./PromoPanel";
import OpportunityPanel from "./OpportunityPanel";
import SnsPanel from "./SnsPanel";
import TodaySummary from "./TodaySummary";
import Fold from "./Fold";

export const metadata = { title: "마케팅 · NOID-B OS" };

/** 2026-12-18 '광고분석' 탭을 '마케팅'으로 바꾸고 마케팅 기능을 한곳에 모음. 위에서부터: 오늘의 할 일 → 쿠폰 → 오늘의 홍보. 광고 분석 화면은 삭제함. */
export default function MarketingPage() {
  return (
    <main className="shell">
      <AppNavigation active="marketing" />
      <TodaySummary />
      <OpportunityPanel />
      <Fold title="② 홍보 · SNS 하루 계획"><SnsPanel /></Fold>
      <Fold title="③ 상품 홍보 글 만들기"><PromoPanel /></Fold>
    </main>
  );
}
