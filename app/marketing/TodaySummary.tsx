"use client";

import { useEffect, useState } from "react";
import type { OpportunityView } from "@/lib/wms/marketing-opportunity";
import { wmsColors } from "@/lib/wms/ui-tokens";

/** 마케팅 맨 위 '오늘의 할 일' 요약. 쿠폰 자동 분류의 마지막 결과를 읽어 개수만 보여 줍니다(쿠팡은 건드리지 않음). */
export default function TodaySummary() {
  const [view, setView] = useState<OpportunityView | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    fetch("/api/wms/marketing-opportunity", { cache: "no-store" })
      .then(r => r.json())
      .then(res => { if (res?.ok) setView(res.view); else setFailed(true); })
      .catch(() => setFailed(true));
  }, []);
  const rows = view?.rows || [];
  const couponCount = rows.filter(row => row.group === "slow" && row.rate > 0).length;
  const hotCount = rows.filter(row => row.group === "hot").length;
  const captured = view?.capturedAt ? new Date(view.capturedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "";
  const box = { padding: "12px 16px", border: `1px solid ${wmsColors.border}`, borderRadius: 12, background: "#fff", minWidth: 150 };
  return (
    <section style={{ margin: "0 auto 24px" }}>
      <h2 style={{ fontSize: 21, margin: "0 0 10px" }}>오늘의 할 일</h2>
      {failed ? <p style={{ color: wmsColors.muted }}>요약을 불러오지 못했습니다. 아래 쿠폰 화면은 그대로 쓸 수 있습니다.</p> : null}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <a href="#coupon" style={{ ...box, textDecoration: "none", color: "inherit" }}>
          <div style={{ fontSize: 13, color: wmsColors.muted }}>쿠폰 걸 상품</div>
          <strong style={{ fontSize: 22 }}>{view ? `${couponCount.toLocaleString("ko-KR")}개` : "…"}</strong>
        </a>
        <a href="#coupon" style={{ ...box, textDecoration: "none", color: "inherit" }}>
          <div style={{ fontSize: 13, color: wmsColors.muted }}>잘 팔리는 상품(발주·홍보 후보)</div>
          <strong style={{ fontSize: 22 }}>{view ? `${hotCount.toLocaleString("ko-KR")}개` : "…"}</strong>
        </a>
        <div style={box}>
          <div style={{ fontSize: 13, color: wmsColors.muted }}>쿠팡 자료 마지막 읽음</div>
          <strong style={{ fontSize: 15 }}>{captured || "아직 없음 — 아래 '쿠팡에서 읽기'를 눌러 주세요"}</strong>
        </div>
      </div>
    </section>
  );
}
