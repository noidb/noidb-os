"use client";

import { useEffect, useMemo, useState } from "react";
import { readLastView, saveLastView } from "@/lib/wms/last-view-cache";
import { getWmsDisplayImageUrl } from "@/lib/wms/image-display-url";
import { requestVendorJson } from "@/lib/wms/vendor-order/request-json";
import { buildVendorOrderHistory, extractCoupangRecords, kstDay, summarizeBySku, type CoupangRecords, type VendorOrderHistoryRow } from "@/lib/wms/vendor-order/order-history";
import type { PickingWaveStoreSnapshot } from "@/lib/wms/picking-wave/shared-store-types";
import type { MarkNormalResult } from "@/lib/wms/vendor-order/mark-normal";
import { WMS_DESKTOP_WIDTH, wmsColors } from "@/lib/wms/ui-tokens";

/**
 * 거래처 월별 발주내역(2026-12-11 사용자 요청). 이미 주문·입고된 상품을 못 찾아 또 주문하는 일을 막는다.
 * 화면을 열면 마지막으로 본 목록을 바로 보여 주고, 서버 재조회는 '새로고침'을 누를 때만 한다(처음 한 번은 자동).
 */
const CACHE_KEY = "vendor-order-history-v2";
type CachedHistory = { rows: VendorOrderHistoryRow[]; coupang: CoupangRecords };
const OPEN_STATES = new Set(["입고대기", "일부입고", "입고지연"]);
const stateColor: Record<string, { bg: string; fg: string }> = {
  입고대기: { bg: "#f2dfd8", fg: "#7f4032" }, 일부입고: { bg: "#f2dfd8", fg: "#7f4032" }, 입고지연: { bg: "#f2dfd8", fg: "#7f4032" },
  입고완료: { bg: "#e3ede6", fg: "#3f574b" }, 재발주: { bg: "#f4f1ec", fg: "#4b4744" }, 단종: { bg: "#f4f1ec", fg: "#4b4744" }, 제외: { bg: "#f4f1ec", fg: "#4b4744" },
};
const shiftMonth = (month: string, delta: number) => { const [y, m] = month.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + delta, 1)); return d.toISOString().slice(0, 7); };
const thisMonth = () => kstDay(new Date().toISOString()).slice(0, 7);

export default function VendorOrderHistoryPage() {
  const [rows, setRows] = useState<VendorOrderHistoryRow[] | null>(null);
  const [coupang, setCoupang] = useState<CoupangRecords>({ confirmed: [], inbound: [] });
  const [view, setView] = useState<"orders" | "sku">("orders");
  const [period, setPeriod] = useState<"month" | "all">("month");
  const [savedAt, setSavedAt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [month, setMonth] = useState(thisMonth());
  const [search, setSearch] = useState("");
  const [openOnly, setOpenOnly] = useState(false);
  const [normalPreview, setNormalPreview] = useState<MarkNormalResult | null>(null);
  const [normalBusy, setNormalBusy] = useState(false);
  const [normalMessage, setNormalMessage] = useState<string | null>(null);

  async function refresh() {
    setLoading(true); setError(null);
    try {
      const { response, data } = await requestVendorJson("/api/wms/picking-waves", { cache: "no-store" });
      if (!response.ok || !data.ok || !data.snapshot) throw new Error(data.error || "발주 기록을 읽지 못했습니다.");
      const snapshot = data.snapshot as PickingWaveStoreSnapshot;
      const next: CachedHistory = { rows: buildVendorOrderHistory(snapshot), coupang: extractCoupangRecords(snapshot) };
      setRows(next.rows); setCoupang(next.coupang); setSavedAt(new Date().toISOString());
      void saveLastView(CACHE_KEY, next);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "발주 기록을 읽지 못했습니다."); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    let disposed = false;
    const initialQuery = new URLSearchParams(window.location.search).get("q");
    if (initialQuery) setSearch(initialQuery);
    void readLastView<CachedHistory>(CACHE_KEY).then(cached => {
      if (disposed) return;
      if (cached?.data?.rows) { setRows(cached.data.rows); setCoupang(cached.data.coupang || { confirmed: [], inbound: [] }); setSavedAt(cached.savedAt); } else void refresh();
    });
    return () => { disposed = true; };
  }, []);

  const query = search.trim().toLocaleLowerCase("ko");
  const matchesQuery = (values: string[]) => !query || values.some(value => value.toLocaleLowerCase("ko").includes(query));
  // 검색하면 전체 기간에서 찾는다. 누적 보기도 전체 기간.
  const wholePeriod = Boolean(query) || period === "all";
  const visible = useMemo(() => (rows || []).filter(row =>
    matchesQuery([row.skuId, row.barcode, row.productName, row.optionLabel, row.modelName, row.vendorName]) && (wholePeriod || row.month === month)
    && (!openOnly || OPEN_STATES.has(row.state))), [rows, query, month, openOnly, wholePeriod]);
  const skuRows = useMemo(() => view !== "sku" || !rows ? [] : summarizeBySku(rows, coupang, wholePeriod ? null : month)
    .filter(item => matchesQuery([item.skuId, item.barcode, item.productName, item.optionLabel, item.modelName, ...item.vendorNames]))
    .filter(item => !openOnly || item.vendorOpen > 0 || (item.coupangOpen || 0) > 0), [view, rows, coupang, month, wholePeriod, query, openOnly]);
  const monthCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of rows || []) map.set(row.month, (map.get(row.month) || 0) + 1);
    return map;
  }, [rows]);
  const totalQuantity = visible.reduce((sum, row) => sum + row.orderedQuantity, 0);
  const openCount = visible.filter(row => OPEN_STATES.has(row.state)).length;

  async function runNormal(dryRun: boolean) {
    setNormalBusy(true); setNormalMessage(null);
    try {
      const response = await fetch("/api/wms/vendor-orders/mark-normal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ allHistory: true, dryRun }) });
      const data = await response.json() as MarkNormalResult;
      if (!response.ok || !data.success) throw new Error(data.error || "제품DB 현재상태를 바꾸지 못했습니다.");
      if (dryRun) setNormalPreview(data);
      else { setNormalPreview(null); setNormalMessage(`제품DB 현재상태를 '정상'으로 ${data.changed.length}개 바꿨습니다.`); }
    } catch (reason) { setNormalMessage(reason instanceof Error ? reason.message : "제품DB 현재상태를 바꾸지 못했습니다."); }
    finally { setNormalBusy(false); }
  }

  return (
    <main style={{ maxWidth: WMS_DESKTOP_WIDTH, margin: "0 auto", padding: "12px", fontFamily: "sans-serif", color: wmsColors.ink, minHeight: "100vh" }}>
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
        <h1 style={{ fontSize: 20, margin: 0 }}>거래처 월별 발주내역</h1>
        <nav style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <a href="/wms/vendor-orders/manage" className="softApricotButton" style={{ textDecoration: "none", fontSize: 13 }}>← 거래처 발주관리</a>
          <button type="button" className="softSageButton" disabled={loading} onClick={() => void refresh()} style={{ fontSize: 13 }}>{loading ? "불러오는 중…" : "새로고침"}</button>
        </nav>
      </header>
      {savedAt && <p style={{ margin: "0 0 8px", fontSize: 12, color: wmsColors.muted }}>{new Date(savedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} 기준</p>}
      {error && <p role="alert" style={{ color: "#934633", fontSize: 13 }}>{error}</p>}

      <input type="search" className="wms-input" value={search} onChange={event => setSearch(event.target.value)} placeholder="SKU·바코드·모델명·상품명으로 전체 기간에서 찾기" aria-label="발주내역 검색"
        style={{ width: "100%", boxSizing: "border-box", fontSize: 16, padding: "10px 12px", borderRadius: 8, border: `1px solid ${wmsColors.borderStrong}`, marginBottom: 8 }} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8, marginBottom: 8 }}>
        <button type="button" className={view === "orders" ? "softSageButton" : "softApricotButton"} onClick={() => setView("orders")} style={{ fontSize: 13, padding: "8px 4px" }}>주문별</button>
        <button type="button" className={view === "sku" ? "softSageButton" : "softApricotButton"} onClick={() => setView("sku")} style={{ fontSize: 13, padding: "8px 4px" }}>SKU별 합계</button>
        <button type="button" className={period === "month" ? "softSageButton" : "softApricotButton"} onClick={() => setPeriod("month")} style={{ fontSize: 13, padding: "8px 4px" }}>월별</button>
        <button type="button" className={period === "all" ? "softSageButton" : "softApricotButton"} onClick={() => setPeriod("all")} style={{ fontSize: 13, padding: "8px 4px" }}>누적</button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "48px 1fr 48px 1fr", gap: 8, alignItems: "center", marginBottom: 8 }}>
        <button type="button" className="softApricotButton" disabled={wholePeriod} onClick={() => setMonth(shiftMonth(month, -1))} aria-label="이전 달" style={{ padding: 0 }}>◀</button>
        <strong style={{ textAlign: "center", fontSize: 16, opacity: wholePeriod ? .4 : 1 }}>{month} ({monthCounts.get(month) || 0}건)</strong>
        <button type="button" className="softApricotButton" disabled={wholePeriod || month >= thisMonth()} onClick={() => setMonth(shiftMonth(month, 1))} aria-label="다음 달" style={{ padding: 0 }}>▶</button>
        <button type="button" className={openOnly ? "softPinkButton" : "softApricotButton"} onClick={() => setOpenOnly(value => !value)} style={{ fontSize: 13 }}>{openOnly ? "미입고만 보는 중" : "미입고만 보기"}</button>
      </div>
      {view === "orders" && <p style={{ margin: "0 0 8px", fontSize: 13, color: wmsColors.muted }}>{wholePeriod ? "전체 기간" : `${month}`} · {visible.length}건 · 주문 {totalQuantity.toLocaleString("ko-KR")}개 · 미입고 {openCount}건</p>}

      {view === "sku" ? (rows === null ? <p style={{ color: wmsColors.muted }}>불러오는 중…</p> : <SkuSummaryList items={skuRows} period={wholePeriod ? "전체 기간" : month} />) : rows === null ? <p style={{ color: wmsColors.muted }}>불러오는 중…</p> : !visible.length ? <p style={{ color: wmsColors.muted, fontSize: 13 }}>{query ? "찾는 상품의 발주 기록이 없습니다." : wholePeriod ? "주문한 기록이 없습니다." : "이 달에 주문한 기록이 없습니다."}</p> : (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 340px), 1fr))", gap: 8 }}>
          {visible.map(row => {
            const color = stateColor[row.state];
            const image = getWmsDisplayImageUrl(row.imageUrl);
            return (
              <div key={row.lineId} style={{ display: "grid", gridTemplateColumns: "56px 1fr", gap: 8, padding: 8, border: `1px solid ${wmsColors.border}`, borderRadius: 8, background: wmsColors.surface }}>
                {image ? <img src={image} alt="" style={{ width: 56, height: 56, objectFit: "cover", borderRadius: 6, background: "#fff" }} /> : <div style={{ width: 56, height: 56, borderRadius: 6, background: wmsColors.surfaceBeige }} />}
                <div style={{ minWidth: 0, fontSize: 12, lineHeight: 1.45 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                    <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{row.vendorName}</strong>
                    <span style={{ flexShrink: 0, background: color.bg, color: color.fg, borderRadius: 8, padding: "0 8px", fontWeight: 800 }}>{row.state}</span>
                  </div>
                  <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{[row.productName, row.optionLabel].filter(Boolean).join(", ") || row.modelName}</div>
                  <div style={{ color: wmsColors.muted }}>SKU {row.skuId}{row.modelName ? ` · ${row.modelName}` : ""}</div>
                  <div>주문 {kstDay(row.orderedAt).slice(5).replace("-", "/")} · {row.orderedQuantity}개 → 입고 {row.receivedQuantity}개{row.receivedAt && row.receivedQuantity ? ` (${kstDay(row.receivedAt).slice(5).replace("-", "/")})` : ""}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <section style={{ marginTop: 20, paddingTop: 12, borderTop: `1px solid ${wmsColors.border}` }}>
        <p style={{ margin: "0 0 8px", fontSize: 13, color: wmsColors.muted }}>거래처 발주한 SKU는 주문완료 때 제품DB 현재상태가 자동으로 '정상'이 됩니다. 예전 발주분은 아래 버튼으로 한 번에 바꿀 수 있어요(과재고·마케팅필요·빈칸만, 제품DB 탭만).</p>
        {!normalPreview && <button type="button" className="softBeigeButton" disabled={normalBusy} onClick={() => void runNormal(true)} style={{ width: "100%", fontSize: 13 }}>{normalBusy ? "확인 중…" : "예전 발주 SKU 정상으로 바꾸기 (바뀔 목록 먼저 보기)"}</button>}
        {normalPreview && (
          <div style={{ border: `1px solid ${wmsColors.border}`, borderRadius: 8, padding: 10, fontSize: 13 }}>
            <p style={{ margin: "0 0 6px", fontWeight: 800 }}>'정상'으로 바뀔 SKU {normalPreview.changed.length}개 · 이미 정상 {normalPreview.alreadyNormal}개 · 그대로 둘 SKU {normalPreview.skipped.length}개 · 제품DB에 없음 {normalPreview.notInProductDb.length}개</p>
            {normalPreview.changed.length > 0 && <ul style={{ margin: "0 0 8px", paddingLeft: 18, maxHeight: 220, overflow: "auto" }}>{normalPreview.changed.map(item => <li key={item.skuId}>{item.skuId} {item.productName} ({item.before || "빈칸"} → 정상)</li>)}</ul>}
            {normalPreview.skipped.length > 0 && <details style={{ marginBottom: 8 }}><summary>그대로 둘 SKU 보기</summary><ul style={{ margin: 0, paddingLeft: 18 }}>{normalPreview.skipped.map(item => <li key={item.skuId}>{item.skuId} {item.productName} ({item.status})</li>)}</ul></details>}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <button type="button" className="softApricotButton" disabled={normalBusy} onClick={() => setNormalPreview(null)} style={{ fontSize: 13 }}>취소</button>
              <button type="button" className="softPinkButton" disabled={normalBusy || !normalPreview.changed.length} onClick={() => void runNormal(false)} style={{ fontSize: 13 }}>{normalBusy ? "바꾸는 중…" : `${normalPreview.changed.length}개 정상으로 바꾸기`}</button>
            </div>
          </div>
        )}
        {normalMessage && <p role="status" style={{ fontSize: 13, margin: "8px 0 0" }}>{normalMessage}</p>}
      </section>
    </main>
  );
}

const num = (value: number | null) => value === null ? "기록 없음" : value.toLocaleString("ko-KR");

/** SKU별 합계: 거래처 주문·창고 입고·거래처 미입고 / 쿠팡 발주확정·쿠팡 입고·쿠팡 미입고. */
function SkuSummaryList({ items, period }: { items: ReturnType<typeof summarizeBySku>; period: string }) {
  if (!items.length) return <p style={{ color: wmsColors.muted, fontSize: 13 }}>이 기간에 표시할 SKU가 없습니다.</p>;
  const cell = (label: string, value: string, alert = false) => (
    <div style={{ background: alert ? "#f2dfd8" : "#fff", color: alert ? "#7f4032" : wmsColors.ink, border: `1px solid ${wmsColors.border}`, borderRadius: 6, padding: "3px 4px", textAlign: "center" }}>
      <div style={{ fontSize: 10, color: alert ? "#7f4032" : wmsColors.muted, whiteSpace: "nowrap" }}>{label}</div>
      <div style={{ fontSize: 13, fontWeight: 800, whiteSpace: "nowrap" }}>{value}</div>
    </div>
  );
  return (
    <>
      <p style={{ margin: "0 0 8px", fontSize: 13, color: wmsColors.muted }}>{period} · SKU {items.length}개 · 쿠팡 수량은 발주서 입고예정일 기준 달, 아직 입고예정일이 안 된 수량은 '입고예정'</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 340px), 1fr))", gap: 8 }}>
        {items.map(item => {
          const image = getWmsDisplayImageUrl(item.imageUrl);
          return (
            <div key={item.skuId} style={{ padding: 8, border: `1px solid ${wmsColors.border}`, borderRadius: 8, background: wmsColors.surface, fontSize: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "44px 1fr", gap: 8, marginBottom: 6 }}>
                {image ? <img src={image} alt="" style={{ width: 44, height: 44, objectFit: "cover", borderRadius: 6, background: "#fff" }} /> : <div style={{ width: 44, height: 44, borderRadius: 6, background: wmsColors.surfaceBeige }} />}
                <div style={{ minWidth: 0, lineHeight: 1.45 }}>
                  <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 700 }}>{[item.productName, item.optionLabel].filter(Boolean).join(", ") || item.modelName || "상품명 없음"}</div>
                  <div style={{ color: wmsColors.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>SKU {item.skuId} · {item.vendorNames.join(", ") || "이 기간 거래처 주문 없음"}</div>
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 4, marginBottom: 4 }}>
                {cell("거래처 주문", num(item.vendorOrdered))}{cell("창고 입고", num(item.warehouseReceived))}{cell("거래처 미입고", num(item.vendorOpen), item.vendorOpen > 0)}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 4 }}>
                {cell("쿠팡 발주확정", num(item.coupangConfirmed))}{cell("쿠팡 입고", num(item.coupangReceived))}{cell("쿠팡 미입고", num(item.coupangOpen), (item.coupangOpen || 0) > 0)}
              </div>
              {item.coupangUpcoming > 0 && <div style={{ marginTop: 4, color: wmsColors.muted }}>쿠팡 입고예정 {item.coupangUpcoming.toLocaleString("ko-KR")}개</div>}
            </div>
          );
        })}
      </div>
    </>
  );
}
