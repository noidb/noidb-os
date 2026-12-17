"use client";

import { useEffect, useMemo, useState } from "react";
import { readLastView, saveLastView } from "@/lib/wms/last-view-cache";
import type { ProductCatalogItem } from "@/lib/wms/product-catalog";
import { getWmsDisplayImageUrl } from "@/lib/wms/image-display-url";
import { wmsColors } from "@/lib/wms/ui-tokens";

/**
 * 제품 검색·수정 (2026-12-17 사용자 요청): 제품DB(로켓배송) 전체 목록 + 검색.
 * 사진은 구글시트 '이미지' 칸 사진만 보여 준다(없으면 '이미지 없음' — 추정 사진 금지).
 * 줄을 누르면 '상품정보 확인·수정'(/wms/products/[skuId])이 열려 구글시트에 바로 저장된다.
 * 열 때는 마지막으로 본 목록을 바로 보여 주고, 최신 시트는 '새로고침'을 눌렀을 때만 다시 읽는다.
 */
const VIEW_KEY = "noidb_product_search_view_v1";
const PAGE = 100;

function clean(value: string): string { return String(value || "").toLowerCase().replace(/\s+/g, ""); }
function searchText(item: ProductCatalogItem): string {
  return [item.skuId, item.modelSku, item.modelName, item.productName, item.optionLabel, item.barcode, item.vendorName, item.warehouseNumber, item.category].map(clean).join(" ");
}

export default function ProductSearchPage() {
  const [items, setItems] = useState<ProductCatalogItem[]>([]);
  const [savedAt, setSavedAt] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [noImageOnly, setNoImageOnly] = useState(false);

  async function refresh() {
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/wms/product-catalog", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "제품DB를 불러오지 못했습니다.");
      const next = (data.items || []) as ProductCatalogItem[];
      setItems(next); setSavedAt(new Date().toISOString());
      void saveLastView(VIEW_KEY, next);
    } catch (e) { setError(e instanceof Error ? e.message : "제품DB를 불러오지 못했습니다."); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    let alive = true;
    void readLastView<ProductCatalogItem[]>(VIEW_KEY).then(saved => {
      if (!alive) return;
      if (saved?.data?.length) { setItems(saved.data); setSavedAt(saved.savedAt); }
      else void refresh();
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { setShown(PAGE); }, [query, noImageOnly]);

  const filtered = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).map(clean).filter(Boolean);
    return items.filter(item => (!noImageOnly || !item.imageUrl) && words.every(word => searchText(item).includes(word)));
  }, [items, query, noImageOnly]);

  const rows = filtered.slice(0, shown);
  const noImageCount = useMemo(() => items.filter(item => !item.imageUrl).length, [items]);

  return (
    <main className="wms-page-shell" style={{ padding: "16px 16px calc(16px + env(safe-area-inset-bottom))", color: wmsColors.ink, fontFamily: "sans-serif" }}>
      <a href="/wms/work-center" style={{ color: wmsColors.slateDark, fontSize: 13 }}>← 입고센터</a>
      <h1 style={{ fontSize: 20, margin: "10px 0 4px" }}>제품 검색·수정</h1>
      <p style={{ margin: "0 0 10px", fontSize: 12, color: wmsColors.muted }}>
        {savedAt ? `${new Date(savedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} 기준 · ` : ""}제품 {items.length.toLocaleString()}개 · 시트 사진 없음 {noImageCount.toLocaleString()}개. 줄을 누르면 수정 화면이 열리고 저장하면 구글시트에 바로 반영됩니다.
      </p>
      <input type="search" className="wms-input" value={query} onChange={event => setQuery(event.target.value)} placeholder="SKU ID·상품명·모델명·모델SKU·바코드·거래처로 찾기" aria-label="제품 검색"
        style={{ width: "100%", boxSizing: "border-box", fontSize: 16, padding: "10px 12px", borderRadius: 8, border: `1px solid ${wmsColors.borderStrong}`, marginBottom: 8 }} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 10 }}>
        <button type="button" className={noImageOnly ? "softSageButton" : "softApricotButton"} onClick={() => setNoImageOnly(value => !value)} style={{ fontSize: 13 }}>{noImageOnly ? "시트 사진 없는 것만 보는 중" : "시트 사진 없는 것만 보기"}</button>
        <button type="button" className="softBeigeButton" disabled={loading} onClick={() => void refresh()} style={{ fontSize: 13 }}>{loading ? "불러오는 중…" : "새로고침"}</button>
      </div>
      {error && <p role="alert" style={{ color: "#934633", fontSize: 13 }}>{error}</p>}
      <p style={{ margin: "0 0 8px", fontSize: 12, color: wmsColors.muted }}>{query.trim() || noImageOnly ? `검색 결과 ${filtered.length.toLocaleString()}개` : "전체 목록"}</p>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {rows.map(item => {
          const src = getWmsDisplayImageUrl(item.imageUrl);
          return (
            <a key={item.skuId} href={`/wms/products/${encodeURIComponent(item.skuId)}`} style={{ display: "flex", gap: 10, padding: 10, border: `1px solid ${wmsColors.border}`, borderRadius: 12, background: "#fff", textDecoration: "none", color: wmsColors.ink }}>
              {src
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={src} alt="" loading="lazy" width={88} height={88} onError={event => { event.currentTarget.style.visibility = "hidden"; }} style={{ width: 88, height: 88, objectFit: "cover", borderRadius: 10, background: wmsColors.surfaceBeige, flexShrink: 0 }} />
                : <span style={{ width: 88, height: 88, borderRadius: 10, background: wmsColors.surfaceBeige, color: wmsColors.muted, fontSize: 11, display: "grid", placeItems: "center", flexShrink: 0, textAlign: "center" }}>이미지 없음</span>}
              <span style={{ minWidth: 0, flex: 1, fontSize: 12, lineHeight: 1.45 }}>
                <strong style={{ display: "block", fontSize: 13, wordBreak: "keep-all" }}>{item.productName || "상품명 없음"}</strong>
                <span style={{ color: wmsColors.greenDark, fontWeight: 700 }}>{item.optionLabel || "옵션 없음"}</span>
                <span style={{ display: "block", color: wmsColors.muted }}>SKU {item.skuId} · 모델SKU {item.modelSku || "-"} · 모델명 {item.modelName || "-"}</span>
                <span style={{ display: "block", color: wmsColors.muted }}>바코드 {item.barcode || "-"} · 거래처 {item.vendorName || "-"} · 창고번호 {item.warehouseNumber || "-"}</span>
                <span style={{ display: "block", color: wmsColors.muted }}>현재상태 {item.currentStatus || "-"} · 발주가능 {item.orderableStatus || "-"} · 원가 {item.costVatIncluded || "-"} · 누적입고 {item.cumulativeInbound || "-"}</span>
              </span>
            </a>
          );
        })}
      </div>
      {!loading && !rows.length && <p style={{ color: wmsColors.muted, fontSize: 13 }}>찾는 제품이 없습니다.</p>}
      {filtered.length > shown && <button type="button" className="softSageButton" onClick={() => setShown(value => value + PAGE)} style={{ width: "100%", marginTop: 10 }}>더 보기 ({(filtered.length - shown).toLocaleString()}개 남음)</button>}
    </main>
  );
}
