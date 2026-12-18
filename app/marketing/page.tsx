import AppNavigation from "../AppNavigation";
import CoupangAdsAnalyzer from "../coupang-ads/CoupangAdsAnalyzer";
import adsStyles from "../coupang-ads/coupang-ads.module.css";
import OpportunityPanel from "./OpportunityPanel";
import TodaySummary from "./TodaySummary";

export const metadata = { title: "마케팅 · NOID-B OS" };

/** 2026-12-18 '광고분석' 탭을 '마케팅'으로 바꾸고 마케팅 기능을 한곳에 모음. 위에서부터: 오늘의 할 일 → 쿠폰 → (홍보 예정) → 광고 분석. */
export default function MarketingPage() {
  return (
    <main className={`shell ${adsStyles.shell}`}>
      <AppNavigation active="marketing" />
      <header className={adsStyles.hero}>
        <p className="eyebrow">MARKETING</p>
        <h1>마케팅</h1>
        <p>쿠폰·홍보·광고 분석을 한곳에서 합니다.</p>
      </header>
      <TodaySummary />
      <OpportunityPanel />
      <section id="promo" style={{ margin: "0 auto 24px", padding: 20, border: "1px dashed #c7c1b8", borderRadius: 14, background: "#faf8f4" }}>
        <h2 style={{ fontSize: 21, margin: "0 0 6px" }}>② 홍보</h2>
        <p style={{ margin: 0, color: "#716d67" }}>쿠팡파트너스·블로그 홍보 기능이 만들어지면 이곳에 들어옵니다. (준비 중)</p>
      </section>
      <section id="ads">
        <h2 style={{ fontSize: 21, margin: "0 0 10px" }}>③ 광고 분석</h2>
        <CoupangAdsAnalyzer />
      </section>
    </main>
  );
}
