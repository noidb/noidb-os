"use client";

import { useEffect, useMemo, useState } from "react";
import { readLastView, saveLastView } from "@/lib/wms/last-view-cache";
import { getWmsDisplayImageUrl } from "@/lib/wms/image-display-url";
import { requestVendorJson } from "@/lib/wms/vendor-order/request-json";
import { buildVendorOrderHistory, kstDay, summarizeBySku, type CoupangRecords, type VendorOrderHistoryRow } from "@/lib/wms/vendor-order/order-history";
import type { PickingWaveStoreSnapshot } from "@/lib/wms/picking-wave/shared-store-types";
import type { MarkNormalResult } from "@/lib/wms/vendor-order/mark-normal";
import { WMS_DESKTOP_WIDTH, wmsColors } from "@/lib/wms/ui-tokens";

/**
 * 거래처 월별 발주내역(2026-12-11 사용자 요청). 이미 주문·입고된 상품을 못 찾아 또 주문하는 일을 막는다.
 * 화면을 열면 마지막으로 본 목록을 바로 보여 주고, 서버 재조회는 '새로고침'을 누를 때만 한다(처음 한 번은 자동).
 */
const CACHE_KEY = "vendor-order-history-v3";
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
  const [year, setYear] = useState(thisMonth().slice(0, 4));
  const [metric, setMetric] = useState<YearMetric>("vendorOrdered");
  const [cumulativeTab, setCumulativeTab] = useState<"months" | "years">("months");
  const [search, setSearch] = useState("");
  const [openOnly, setOpenOnly] = useState(false);
  const [openVendors, setOpenVendors] = useState<Set<string>>(new Set());
  const [normalPreview, setNormalPreview] = useState<MarkNormalResult | null>(null);
  const [normalBusy, setNormalBusy] = useState(false);
  const [normalMessage, setNormalMessage] = useState<string | null>(null);

  async function refresh() {
    setLoading(true); setError(null);
    try {
      const [{ response, data }, coupangResult] = await Promise.all([
        requestVendorJson("/api/wms/picking-waves", { cache: "no-store" }),
        requestVendorJson("/api/wms/vendor-orders/coupang-records", { cache: "no-store" }),
      ]);
      if (!response.ok || !data.ok || !data.snapshot) throw new Error(data.error || "발주 기록을 읽지 못했습니다.");
      if (!coupangResult.response.ok || !coupangResult.data.ok) throw new Error(coupangResult.data.error || "쿠팡 입고·발주확정 수량을 읽지 못했습니다.");
      const snapshot = data.snapshot as PickingWaveStoreSnapshot;
      const next: CachedHistory = { rows: buildVendorOrderHistory(snapshot), coupang: { confirmed: coupangResult.data.confirmed || [], inbound: coupangResult.data.inbound || [] } };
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
  // 월별 = 그 달, 누적 = 고른 해(연도), 검색 = 전체 기간.
  const periodKey = query ? null : period === "month" ? month : year;
  const wholePeriod = !periodKey;
  const periodLabel = !periodKey ? "전체 기간" : period === "month" ? month : `${year}년 누적`;
  const visible = useMemo(() => (rows || []).filter(row =>
    matchesQuery([row.skuId, row.barcode, row.productName, row.optionLabel, row.modelName, row.vendorName]) && (!periodKey || row.month.startsWith(periodKey))
    && (!openOnly || OPEN_STATES.has(row.state))), [rows, query, periodKey, openOnly]);
  const skuRows = useMemo(() => view !== "sku" || !rows ? [] : summarizeBySku(rows, coupang, periodKey)
    .filter(item => matchesQuery([item.skuId, item.barcode, item.productName, item.optionLabel, item.modelName, ...item.vendorNames]))
    .filter(item => !openOnly || item.vendorOpen > 0 || (item.coupangOpen || 0) > 0), [view, rows, coupang, periodKey, query, openOnly]);
  // 누적(연도) SKU 표: 1~12월 칸과 연간·전체 누적.
  const yearly = useMemo(() => {
    if (view !== "sku" || period !== "all" || query || !rows) return null;
    const allTimeList = summarizeBySku(rows, coupang, null);
    const allTime = new Map(allTimeList.map(item => [item.skuId, item]));
    if (cumulativeTab === "years") {
      // 연도별: 발주·쿠팡 기록이 있는 해를 모두 열로.
      const years = [...new Set([...rows.map(row => row.month.slice(0, 4)), ...coupang.inbound.map(line => line.inboundDate.slice(0, 4)), ...coupang.confirmed.map(line => line.expectedDate.slice(0, 4))].filter(value => /^\d{4}$/.test(value)))].sort();
      const items = allTimeList.filter(item => matchesQuery([item.skuId, item.barcode, item.productName, item.optionLabel, item.modelName, ...item.vendorNames])).filter(item => !openOnly || item.vendorOpen > 0 || (item.coupangOpen || 0) > 0);
      return { items, columns: years.map(value => ({ label: `${value}년`, map: new Map(summarizeBySku(rows, coupang, value).map(item => [item.skuId, item])) })), allTime, totalLabel: "" };
    }
    const columns = Array.from({ length: 12 }, (_, index) => ({ label: `${index + 1}월`, map: new Map(summarizeBySku(rows, coupang, `${year}-${String(index + 1).padStart(2, "0")}`).map(item => [item.skuId, item])) }));
    return { items: skuRows, columns, allTime, totalLabel: `${year} 합계` };
  }, [view, period, query, rows, coupang, year, cumulativeTab, skuRows, openOnly]);
  const yearCounts = useMemo(() => { const map = new Map<string, number>(); for (const row of rows || []) map.set(row.month.slice(0, 4), (map.get(row.month.slice(0, 4)) || 0) + 1); return map; }, [rows]);
  const monthCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const row of rows || []) map.set(row.month, (map.get(row.month) || 0) + 1);
    return map;
  }, [rows]);
  // 주문별은 거래처별로 묶고 평소엔 접어 둔다(2026-12-11). 검색 중에는 찾은 거래처를 펼친다.
  const vendorGroups = useMemo(() => {
    const map = new Map<string, VendorOrderHistoryRow[]>();
    for (const row of visible) map.set(row.vendorName, [...(map.get(row.vendorName) || []), row]);
    return [...map.entries()].map(([vendorName, items]) => ({ vendorName, items })).sort((a, b) => a.vendorName.localeCompare(b.vendorName, "ko", { numeric: true }));
  }, [visible]);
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
        {period === "all" ? <>
          <button type="button" className="softApricotButton" disabled={wholePeriod} onClick={() => setYear(String(Number(year) - 1))} aria-label="이전 해" style={{ padding: 0 }}>◀</button>
          <strong style={{ textAlign: "center", fontSize: 16, opacity: wholePeriod ? .4 : 1 }}>{year}년 ({yearCounts.get(year) || 0}건)</strong>
          <button type="button" className="softApricotButton" disabled={wholePeriod || year >= thisMonth().slice(0, 4)} onClick={() => setYear(String(Number(year) + 1))} aria-label="다음 해" style={{ padding: 0 }}>▶</button>
        </> : <>
          <button type="button" className="softApricotButton" disabled={wholePeriod} onClick={() => setMonth(shiftMonth(month, -1))} aria-label="이전 달" style={{ padding: 0 }}>◀</button>
          <strong style={{ textAlign: "center", fontSize: 16, opacity: wholePeriod ? .4 : 1 }}>{month} ({monthCounts.get(month) || 0}건)</strong>
          <button type="button" className="softApricotButton" disabled={wholePeriod || month >= thisMonth()} onClick={() => setMonth(shiftMonth(month, 1))} aria-label="다음 달" style={{ padding: 0 }}>▶</button>
        </>}
        <button type="button" className={openOnly ? "softPinkButton" : "softApricotButton"} onClick={() => setOpenOnly(value => !value)} style={{ fontSize: 13 }}>{openOnly ? "미입고만 보는 중" : "미입고만 보기"}</button>
      </div>
      {view === "orders" && <p style={{ margin: "0 0 8px", fontSize: 13, color: wmsColors.muted }}>{periodLabel} · {visible.length}건 · 주문 {totalQuantity.toLocaleString("ko-KR")}개 · 미입고 {openCount}건</p>}

      {view === "sku" ? (rows === null ? <p style={{ color: wmsColors.muted }}>불러오는 중…</p> : (yearly ? <>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 8 }}>
          <button type="button" className={cumulativeTab === "months" ? "softSageButton" : "softApricotButton"} onClick={() => setCumulativeTab("months")} style={{ fontSize: 13, minHeight: 36, padding: "6px 4px" }}>누적 · 월별 ({year}년 1~12월)</button>
          <button type="button" className={cumulativeTab === "years" ? "softSageButton" : "softApricotButton"} onClick={() => setCumulativeTab("years")} style={{ fontSize: 13, minHeight: 36, padding: "6px 4px" }}>누적 · 연도별</button>
        </div>
        <YearlySkuTable items={yearly.items} columns={yearly.columns} allTime={yearly.allTime} totalLabel={yearly.totalLabel} caption={cumulativeTab === "months" ? `${year}년 월별` : "연도별"} metric={metric} onMetric={setMetric} />
      </> : <SkuSummaryList items={skuRows} period={periodLabel} />)) : rows === null ? <p style={{ color: wmsColors.muted }}>불러오는 중…</p> : !visible.length ? <p style={{ color: wmsColors.muted, fontSize: 13 }}>{query ? "찾는 상품의 발주 기록이 없습니다." : wholePeriod ? "주문한 기록이 없습니다." : period === "all" ? "이 해에 주문한 기록이 없습니다." : "이 달에 주문한 기록이 없습니다."}</p> : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {vendorGroups.map(group => {
            const open = Boolean(query) || openVendors.has(group.vendorName);
            const pending = group.items.filter(row => OPEN_STATES.has(row.state)).length;
            const quantity = group.items.reduce((sum, row) => sum + row.orderedQuantity, 0);
            return (
              <div key={group.vendorName} style={{ border: `1px solid ${wmsColors.border}`, borderRadius: 8, overflow: "hidden" }}>
                <button type="button" onClick={() => setOpenVendors(previous => { const next = new Set(previous); if (next.has(group.vendorName)) next.delete(group.vendorName); else next.add(group.vendorName); return next; })}
                  style={{ width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", background: wmsColors.surface, border: 0, cursor: "pointer", fontSize: 14, textAlign: "left" }}>
                  <span style={{ width: 14 }}>{open ? "▾" : "▸"}</span>
                  <strong style={{ flex: 1 }}>{group.vendorName}</strong>
                  <span style={{ color: wmsColors.muted, fontSize: 13 }}>{group.items.length}건 · {quantity.toLocaleString("ko-KR")}개</span>
                  {pending > 0 && <span style={{ background: "#f2dfd8", color: "#7f4032", borderRadius: 8, padding: "1px 8px", fontSize: 12, fontWeight: 800 }}>미입고 {pending}</span>}
                </button>
                {open && (
                  <div style={{ overflowX: "auto" }}>
                    <table style={tableStyle}>
                      <thead><tr>{["사진", "주문일", "SKU", "상품명", "주문", "입고", "입고일", "상태"].map(label => <th key={label} style={thStyle}>{label}</th>)}</tr></thead>
                      <tbody>
                        {group.items.map(row => {
                          const color = stateColor[row.state];
                          return (
                            <tr key={row.lineId}>
                              <td style={tdStyle}><Thumb url={row.imageUrl} /></td>
                              <td style={tdStyle}>{kstDay(row.orderedAt).slice(2).replace(/-/g, "/")}</td>
                              <td style={tdStyle}>{row.skuId}</td>
                              <td style={{ ...tdStyle, ...nameCell }} title={[row.productName, row.optionLabel].filter(Boolean).join(", ")}>{[row.productName, row.optionLabel].filter(Boolean).join(", ") || row.modelName}</td>
                              <td style={numStyle}>{row.orderedQuantity}</td>
                              <td style={numStyle}>{row.receivedQuantity}</td>
                              <td style={tdStyle}>{row.receivedAt && row.receivedQuantity ? kstDay(row.receivedAt).slice(5).replace("-", "/") : ""}</td>
                              <td style={tdStyle}><span style={{ background: color.bg, color: color.fg, borderRadius: 8, padding: "1px 8px", fontWeight: 800, whiteSpace: "nowrap" }}>{row.state}</span></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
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

const num = (value: number | null) => value === null ? "-" : value.toLocaleString("ko-KR");

const tableStyle: React.CSSProperties = { width: "100%", borderCollapse: "collapse", fontSize: 12, background: "#fff" };
const thStyle: React.CSSProperties = { position: "sticky", top: 0, background: "#f4f1ec", borderBottom: "1px solid #e5dace", padding: "6px 6px", textAlign: "left", whiteSpace: "nowrap", fontWeight: 800 };
const tdStyle: React.CSSProperties = { borderBottom: "1px solid #efe8de", padding: "4px 6px", whiteSpace: "nowrap", verticalAlign: "middle" };
const numStyle: React.CSSProperties = { ...tdStyle, textAlign: "right", fontVariantNumeric: "tabular-nums" };
// 2026-12-11: 상품명은 자르지 않고 줄바꿈해서 전부 보인다.
const nameCell: React.CSSProperties = { minWidth: 240, maxWidth: 420, whiteSpace: "normal", wordBreak: "keep-all", lineHeight: 1.35 };

function Thumb({ url }: { url: string }) {
  const image = getWmsDisplayImageUrl(url);
  return image ? <img src={image} alt="" loading="lazy" style={{ width: 32, height: 32, objectFit: "cover", borderRadius: 4, display: "block" }} /> : <div style={{ width: 32, height: 32, borderRadius: 4, background: "#f4f1ec" }} />;
}

type SkuSummary = ReturnType<typeof summarizeBySku>[number];
type YearMetric = "vendorOrdered" | "warehouseReceived" | "vendorOpen" | "coupangReceived";
const YEAR_METRICS: Array<{ key: YearMetric; label: string }> = [
  { key: "vendorOrdered", label: "거래처 주문" }, { key: "warehouseReceived", label: "창고 입고" }, { key: "vendorOpen", label: "거래처 미입고" }, { key: "coupangReceived", label: "쿠팡 입고" },
];

/** 누적 표: SKU 한 줄에 월(1~12월) 또는 연도별 수량, 합계, 전체 누적. 보여 줄 수량은 위 버튼으로 고른다. */
function YearlySkuTable({ items, columns, allTime, totalLabel, caption, metric, onMetric }: { items: SkuSummary[]; columns: Array<{ label: string; map: Map<string, SkuSummary> }>; allTime: Map<string, SkuSummary>; totalLabel: string; caption: string; metric: YearMetric; onMetric: (metric: YearMetric) => void }) {
  const value = (item: SkuSummary | undefined) => item ? item[metric] : 0;
  const totals = columns.map(column => items.reduce((sum, item) => sum + value(column.map.get(item.skuId)), 0));
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8, marginBottom: 8 }}>
        {YEAR_METRICS.map(option => <button key={option.key} type="button" className={metric === option.key ? "softSageButton" : "softApricotButton"} onClick={() => onMetric(option.key)} style={{ fontSize: 13, padding: "8px 4px", minHeight: 36 }}>{option.label}</button>)}
      </div>
      <p style={{ margin: "0 0 8px", fontSize: 13, color: wmsColors.muted }}>{caption} · SKU {items.length}개 · {YEAR_METRICS.find(option => option.key === metric)?.label} 수량{totalLabel ? ` · ${totalLabel}` : ""} · 전체 누적</p>
      {!items.length ? <p style={{ color: wmsColors.muted, fontSize: 13 }}>표시할 SKU가 없습니다.</p> : (
        <div style={{ overflowX: "auto", border: "1px solid #e5dace", borderRadius: 8 }}>
          <table style={tableStyle}>
            <thead><tr>{["사진", "SKU", "상품명", "거래처", ...columns.map(column => column.label), ...(totalLabel ? [totalLabel] : []), "전체 누적"].map(label => <th key={label} style={thStyle}>{label}</th>)}</tr></thead>
            <tbody>
              {items.map(item => (
                <tr key={item.skuId}>
                  <td style={tdStyle}><Thumb url={item.imageUrl} /></td>
                  <td style={tdStyle}>{item.skuId}</td>
                  <td style={{ ...tdStyle, ...nameCell }}>{[item.productName, item.optionLabel].filter(Boolean).join(", ") || item.modelName || "상품명 없음"}</td>
                  <td style={{ ...tdStyle, whiteSpace: "normal", minWidth: 70 }}>{item.vendorNames.join(", ") || "-"}</td>
                  {columns.map(column => { const amount = value(column.map.get(item.skuId)); return <td key={column.label} style={{ ...numStyle, color: amount ? wmsColors.ink : "#c9c2b8" }}>{amount ? amount.toLocaleString("ko-KR") : "·"}</td>; })}
                  {totalLabel && <td style={{ ...numStyle, fontWeight: 800, background: "#f4f1ec" }}>{value(item).toLocaleString("ko-KR")}</td>}
                  <td style={{ ...numStyle, fontWeight: 800 }}>{value(allTime.get(item.skuId)).toLocaleString("ko-KR")}</td>
                </tr>
              ))}
              <tr>
                <td style={{ ...tdStyle, fontWeight: 800 }} colSpan={4}>합계</td>
                {totals.map((total, index) => <td key={index} style={{ ...numStyle, fontWeight: 800 }}>{total ? total.toLocaleString("ko-KR") : "·"}</td>)}
                {totalLabel && <td style={{ ...numStyle, fontWeight: 800, background: "#f4f1ec" }}>{items.reduce((sum, item) => sum + value(item), 0).toLocaleString("ko-KR")}</td>}
                <td style={{ ...numStyle, fontWeight: 800 }}>{items.reduce((sum, item) => sum + value(allTime.get(item.skuId)), 0).toLocaleString("ko-KR")}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** SKU별 합계 표: 한 SKU 한 줄. 거래처 주문·창고 입고·거래처 미입고 / 쿠팡 발주확정·쿠팡 입고·쿠팡 미입고. */
function SkuSummaryList({ items, period }: { items: ReturnType<typeof summarizeBySku>; period: string }) {
  if (!items.length) return <p style={{ color: wmsColors.muted, fontSize: 13 }}>이 기간에 표시할 SKU가 없습니다.</p>;
  const alert = (value: number | null) => (value || 0) > 0 ? { background: "#f2dfd8", color: "#7f4032", fontWeight: 800 } : {};
  return (
    <>
      <p style={{ margin: "0 0 8px", fontSize: 13, color: wmsColors.muted }}>{period} · SKU {items.length}개 · 쿠팡 입고는 '입고결과 가져오기'의 마감 쉽먼트 기준 · 쿠팡 수량은 발주서 입고예정일 달 · 입고예정일이 안 된 수량은 미입고가 아니라 입고예정</p>
      <div style={{ overflowX: "auto", border: "1px solid #e5dace", borderRadius: 8 }}>
        <table style={tableStyle}>
          <thead><tr>{["사진", "SKU", "상품명", "거래처", "거래처 주문", "창고 입고", "거래처 미입고", "쿠팡 발주확정", "쿠팡 입고", "쿠팡 미입고", "입고예정"].map(label => <th key={label} style={thStyle}>{label}</th>)}</tr></thead>
          <tbody>
            {items.map(item => (
              <tr key={item.skuId}>
                <td style={tdStyle}><Thumb url={item.imageUrl} /></td>
                <td style={tdStyle}>{item.skuId}</td>
                <td style={{ ...tdStyle, ...nameCell }} title={[item.productName, item.optionLabel].filter(Boolean).join(", ")}>{[item.productName, item.optionLabel].filter(Boolean).join(", ") || item.modelName || "상품명 없음"}</td>
                <td style={{ ...tdStyle, whiteSpace: "normal", minWidth: 70 }}>{item.vendorNames.join(", ") || "-"}</td>
                <td style={numStyle}>{num(item.vendorOrdered)}</td>
                <td style={numStyle}>{num(item.warehouseReceived)}</td>
                <td style={{ ...numStyle, ...alert(item.vendorOpen) }}>{num(item.vendorOpen)}</td>
                <td style={numStyle}>{num(item.coupangConfirmed)}</td>
                <td style={numStyle}>{num(item.coupangReceived)}</td>
                <td style={{ ...numStyle, ...alert(item.coupangOpen) }}>{num(item.coupangOpen)}</td>
                <td style={numStyle}>{item.coupangUpcoming ? num(item.coupangUpcoming) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
