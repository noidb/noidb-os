"use client";

import { useEffect, useState } from "react";
import { wmsColors, wmsPrimaryButton } from "@/lib/wms/ui-tokens";
import type { LinkfillResult } from "@/lib/wms/productdb-linkfill";

/**
 * 2026-12-18 제품DB 제품링크·ID 자동 채우기. 버튼 한 번이면 확장이 광고센터에서 SKU별로 읽고(읽기만),
 * 제품링크·노출상품ID·옵션ID·쿠팡 노출가·쿠팡재고를 제품DB에 맞춘다. 창고재고 등 다른 칸은 건드리지 않는다.
 */
const API = "/api/wms/productdb-linkfill";
const REQUEST_ID = () => `linkfill-${Date.now()}`;

export default function ProductDbLinkfillPage() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<LinkfillResult | null>(null);

  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const m = event.data;
      if (m?.type === "NOIDB_LINKFILL_ACK" && !m.accepted) { setBusy(false); setMessage(m.error || "확장이 요청을 받지 않았습니다."); }
      if (m?.type !== "NOIDB_LINKFILL_STATUS_PUSH") return;
      if (m.status === "working" || m.status === "login") { setMessage(m.text); return; }
      if (m.status === "error") { setBusy(false); setMessage(`실패: ${m.text}`); return; }
      if (m.status === "done" && m.result?.payload) {
        setMessage("읽은 값을 제품DB에 맞추는 중…");
        const res = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ payload: m.result.payload }) }).then(r => r.json()).catch(() => null);
        setBusy(false);
        if (res?.ok) { setResult(res.result); setMessage("완료"); } else setMessage(res?.error || "제품DB에 반영하지 못했습니다.");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  async function start() {
    setBusy(true); setResult(null); setMessage("제품DB에서 SKU 목록을 읽는 중…");
    const res = await fetch(API, { cache: "no-store" }).then(r => r.json()).catch(() => null);
    if (!res?.ok || !res.skus?.length) { setBusy(false); setMessage(res?.error || "읽을 SKU가 없습니다."); return; }
    setMessage(`SKU ${res.skus.length}개를 쿠팡 광고센터에서 읽습니다. 창을 닫지 마세요.`);
    window.postMessage({ type: "NOIDB_LINKFILL_RUN", requestId: REQUEST_ID(), skus: res.skus }, window.location.origin);
  }
  function downloadChanges() {
    if (!result) return;
    const lines = ["SKU ID,옛 링크,새 링크", ...result.changes.map(c => [c.sku, c.oldLink, c.newLink].map(v => `"${v.replace(/"/g, '""')}"`).join(","))];
    const url = URL.createObjectURL(new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = "제품링크_변경목록.csv"; a.click(); URL.revokeObjectURL(url);
  }

  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "24px 16px", color: wmsColors.ink }}>
      <h1 style={{ fontSize: 22, margin: "0 0 8px" }}>제품링크·ID 자동 채우기</h1>
      <p style={{ margin: "0 0 16px", lineHeight: 1.6 }}>
        쿠팡 광고센터에서 SKU ID로 찾아 제품링크·노출상품ID·옵션ID·쿠팡 노출가·쿠팡재고를 제품DB에 맞춥니다.
        링크가 쿠팡 값과 다르면 새 값으로 바꾸고, 쿠팡에서 못 찾은 SKU(승인 전·판매중지)는 그대로 둡니다. 창고재고 등 다른 칸은 건드리지 않습니다.
      </p>
      <button type="button" onClick={start} disabled={busy} style={{ ...wmsPrimaryButton, opacity: busy ? 0.6 : 1 }}>{busy ? "진행 중…" : "제품링크·ID 채우기"}</button>
      {message && <p style={{ marginTop: 14 }}>{message}</p>}
      {result && (
        <section style={{ marginTop: 16, lineHeight: 1.8 }}>
          <div>쿠팡에서 읽음 {result.checked}개 · 링크 새로 채움 {result.linkFilled} · 링크 바꿈 {result.linkChanged}</div>
          <div>옵션ID {result.optionIdSet} · 노출상품ID {result.productIdSet} · 노출가 {result.priceSet} · 쿠팡재고 {result.stockSet}칸 갱신</div>
          <div>쿠팡에서 못 찾음 {result.notFound.length} · 여러 개 나와 건너뜀 {result.ambiguous.length} · 읽기 실패 {result.failed.length}</div>
          {result.skippedDuplicateOption.length > 0 && <div style={{ color: "#b45309" }}>옵션ID가 다른 SKU와 겹쳐 건너뜀 {result.skippedDuplicateOption.length}개: {result.skippedDuplicateOption.slice(0, 10).map(s => `${s.sku}(↔${s.otherSku})`).join(", ")}</div>}
          {result.changes.length > 0 && <button type="button" onClick={downloadChanges} style={{ marginTop: 8 }}>바뀐 링크 목록 내려받기(되돌릴 때 사용)</button>}
        </section>
      )}
    </main>
  );
}
