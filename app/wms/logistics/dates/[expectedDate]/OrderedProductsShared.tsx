"use client";

import { useEffect, useState } from "react";
import { WMS_MOBILE_WIDTH, wmsColors } from "@/lib/wms/ui-tokens";

/**
 * 발주제품보기 공용 부품 (2026-10-15 사용자 요청).
 * SKU별 총수량(sku-summary)과 쉽먼트별 SKU리스트(sku-list)를 한 화면처럼 오가며 보고,
 * 어느 쪽에서든 "발주 담기"로 같은 목록에 담아 한 번에 거래처발주로 보낸다.
 * 담는 단위는 SKU이고, 수량은 그 날짜 전체 출고수량(SKU별 총수량)이다.
 */

export type PickedSku = { skuId: string; quantity: number };

export function useOutboundPicks(expectedDate: string) {
  const storageKey = `noidb_outbound_vendor_pick_v2_${expectedDate}`;
  const [picked, setPicked] = useState<Record<string, PickedSku>>({});
  useEffect(() => {
    try { const raw = localStorage.getItem(storageKey); if (raw) setPicked(JSON.parse(raw)); } catch { /* 없으면 빈 목록 */ }
  }, [storageKey]);
  function save(next: Record<string, PickedSku>) {
    setPicked(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* 저장 실패해도 화면 선택은 유지 */ }
  }
  function toggle(skuId: string, quantity: number) {
    const next = { ...picked };
    if (next[skuId]) delete next[skuId];
    else next[skuId] = { skuId, quantity };
    save(next);
  }
  return { picked, toggle, clear: () => save({}) };
}

/**
 * 발주제품보기 '단종' 버튼 (2026-10-29 사용자 요청).
 * 누르면 입고결과 화면의 단종 신청 목록(단종 대상 SKU)에 SKU를 넣고, 이 화면 목록에는 그대로 둔 채 '단종 보냄'만 표시한다.
 * 보냄 표시는 이 브라우저에 기억해 두 보기(SKU별 총수량·쉽먼트별 SKU리스트)에서 같이 보인다. 되돌리면 신청 목록에서도 뺀다.
 */
/** 카드 오른쪽 버튼(발주 담기·단종·되돌리기) 공통 폭 — 두 버튼 크기를 똑같이 맞춘다. */
const ACTION_BUTTON_WIDTH = "78px";
const DISCONTINUE_SENT_KEY = "noidb_outbound_discontinue_sent_v1";

export function useDiscontinueSent() {
  const [sent, setSent] = useState<Record<string, true>>({});
  const [busySku, setBusySku] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    try { const raw = localStorage.getItem(DISCONTINUE_SENT_KEY); if (raw) setSent(JSON.parse(raw)); } catch { /* 없으면 빈 목록 */ }
  }, []);
  function remember(next: Record<string, true>) {
    setSent(next);
    try { localStorage.setItem(DISCONTINUE_SENT_KEY, JSON.stringify(next)); } catch { /* 저장 실패해도 화면 표시는 유지 */ }
  }
  async function call(action: string, skuId: string) {
    const response = await fetch("/api/wms/vendor-order-actions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, skuId, from: "ordered-products" }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.success) throw new Error(data.error || "처리하지 못했습니다.");
  }
  async function send(skuId: string, afterSent?: () => void) {
    if (busySku) return;
    if (!window.confirm(`SKU ${skuId}을(를) 단종 신청 목록(입고결과 화면의 단종 대상 SKU)으로 보낼까요?`)) return;
    setBusySku(skuId); setError(null);
    try {
      await call("discontinue-list", skuId);
      remember({ ...sent, [skuId]: true });
      afterSent?.();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "단종으로 보내지 못했습니다."); }
    finally { setBusySku(""); }
  }
  async function undo(skuId: string) {
    if (busySku) return;
    setBusySku(skuId); setError(null);
    try {
      await call("discontinue-list-undo", skuId);
      const next = { ...sent };
      delete next[skuId];
      remember(next);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "되돌리지 못했습니다."); }
    finally { setBusySku(""); }
  }
  return { sent, busySku, error, send, undo, dismissError: () => setError(null) };
}

/** '발주 담기' 아래에 놓는 단종 버튼. 보낸 뒤에는 '단종 보냄' 표시와 되돌리기가 나온다. */
export function DiscontinueButton({ skuId, discontinue, onSent }: { skuId: string; discontinue: ReturnType<typeof useDiscontinueSent>; onSent?: () => void }) {
  const isSent = Boolean(discontinue.sent[skuId]);
  const busy = discontinue.busySku === skuId;
  const small = { width: ACTION_BUTTON_WIDTH, minHeight: "32px", padding: "4px 6px", fontSize: "12px", whiteSpace: "nowrap" as const };
  if (isSent) {
    return (
      <div style={{ display: "grid", justifyItems: "end", gap: "4px" }}>
        <span style={{ width: ACTION_BUTTON_WIDTH, textAlign: "center", fontSize: "12px", fontWeight: 800, color: "#b33f35" }}>단종 보냄</span>
        <button type="button" className="softApricotButton" disabled={busy} onClick={() => void discontinue.undo(skuId)} style={small}>{busy ? "처리 중…" : "되돌리기"}</button>
      </div>
    );
  }
  return <button type="button" className="softApricotButton" disabled={Boolean(discontinue.busySku)} onClick={() => void discontinue.send(skuId, onSent)} style={small}>{busy ? "보내는 중…" : "단종"}</button>;
}

/** 단종 보내기·되돌리기가 실패했을 때 목록 위에 보이는 안내. */
export function DiscontinueError({ discontinue }: { discontinue: ReturnType<typeof useDiscontinueSent> }) {
  if (!discontinue.error) return null;
  return (
    <p role="alert" onClick={discontinue.dismissError} style={{ margin: "0 0 10px", padding: "10px 12px", borderRadius: "12px", background: wmsColors.warnSoft, color: wmsColors.warn, fontSize: "12px", cursor: "pointer" }}>
      {discontinue.error} (누르면 닫힙니다)
    </p>
  );
}

/** 위쪽 보기 전환: SKU별 총수량 ↔ 쉽먼트별 SKU리스트. 검색어를 그대로 넘긴다. */
export function OrderedProductsSwitch({ expectedDate, current, query }: { expectedDate: string; current: "summary" | "shipments"; query: string }) {
  const href = (path: string) => `/wms/logistics/dates/${encodeURIComponent(expectedDate)}/${path}${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ""}`;
  const item = (active: boolean) => ({ textDecoration: "none", fontSize: "13px", opacity: active ? 1 : 0.75 });
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", margin: "8px 0 10px" }}>
      <a href={href("sku-summary")} aria-current={current === "summary" ? "page" : undefined} className={current === "summary" ? "softSageButton" : "softApricotButton"} style={item(current === "summary")}>SKU별 총수량</a>
      <a href={href("sku-list")} aria-current={current === "shipments" ? "page" : undefined} className={current === "shipments" ? "softSageButton" : "softApricotButton"} style={item(current === "shipments")}>쉽먼트별 SKU리스트</a>
    </div>
  );
}

/** 주소의 ?q= 검색어(보기 전환 때 넘어온 값). */
export function initialQueryFromUrl(): string {
  if (typeof window === "undefined") return "";
  return new URLSearchParams(window.location.search).get("q") || "";
}

export function PickButton({ picked, onClick, disabled }: { picked: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={disabled ? "단종으로 보낸 SKU는 발주 담기를 막았습니다. 되돌리면 다시 담을 수 있습니다." : undefined} className={picked ? "softPinkButton" : "softBeigeButton"} style={{ width: ACTION_BUTTON_WIDTH, minHeight: "32px", padding: "4px 6px", fontSize: "12px", whiteSpace: "nowrap", opacity: disabled ? 0.45 : 1 }}>
      {picked ? "담음 ✓" : "발주 담기"}
    </button>
  );
}

/** 화면 아래 고정 바: 담은 SKU를 한 번에 거래처발주로 보낸다. */
export function PickBar({ expectedDate, picks }: { expectedDate: string; picks: ReturnType<typeof useOutboundPicks> }) {
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const count = Object.keys(picks.picked).length;
  async function send() {
    if (sending || !count) return;
    setSending(true); setError(null); setMessage(null);
    try {
      const response = await fetch("/api/wms/vendor-orders/add-from-outbound", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedDate, items: Object.values(picks.picked) }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "거래처발주로 보내지 못했습니다.");
      // 2026-11-25 사용자 요청: 이미 거래처발주서에 있는 SKU는 "이미 거래처발주서에 담김"으로 알리고, 확인을 누르면 담지 않은 채 끝낸다.
      if (data.alreadyRegistered?.length) window.alert(`이미 거래처발주서에 담김\n\nSKU ${data.alreadyRegistered.join(", ")}\n\n확인을 누르면 이 SKU는 담지 않습니다.`);
      const notes = [
        data.vendors?.length ? `거래처 ${data.vendors.join(", ")}` : "",
        data.alreadyRegistered?.length ? `이미 거래처발주서에 담긴 SKU ${data.alreadyRegistered.join(", ")}는 담지 않음` : "",
        data.alreadyQueued ? `이미 발주대기에 있던 ${data.alreadyQueued}개는 수량 그대로 둠` : "",
        data.unassigned?.length ? `거래처 미지정 ${data.unassigned.length}개(제품DB 거래처 확인)` : "",
        data.skipped?.length ? `못 넣은 SKU ${data.skipped.join(", ")}` : "",
      ].filter(Boolean).join(" · ");
      setMessage(`SKU ${data.placed.length}개를 거래처발주에 넣었습니다.${notes ? ` ${notes}` : ""}`);
      picks.clear();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "거래처발주로 보내지 못했습니다.");
    } finally { setSending(false); }
  }
  if (!count && !message && !error) return null;
  return (
    <div data-bottom-bar style={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 5, background: "#fff", borderTop: "1px solid #e5dace", padding: "10px 12px calc(10px + env(safe-area-inset-bottom))" }}>
      <div style={{ maxWidth: WMS_MOBILE_WIDTH, margin: "0 auto" }}>
        {error && <p style={{ margin: "0 0 6px", color: "#b33f35", fontSize: "12px" }}>{error}</p>}
        {message && <p style={{ margin: "0 0 6px", color: wmsColors.greenDark, fontSize: "12px" }}>{message} <a href="/wms/vendor-orders/manage" style={{ color: wmsColors.slateDark, fontWeight: 700 }}>거래처 발주서 열기 →</a></p>}
        {count > 0 && (
          <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: "8px" }}>
            <button type="button" className="softApricotButton" disabled={sending} onClick={picks.clear}>담은 것 비우기</button>
            <button type="button" className="softInkButton" disabled={sending} onClick={() => void send()}>{sending ? "보내는 중…" : `담은 ${count}개 SKU 거래처발주`}</button>
          </div>
        )}
      </div>
    </div>
  );
}

const won = (value: number) => `${value.toLocaleString("ko-KR")}원`;

/** 두 보기에서 똑같이 쓰는 상품 정보 줄(이름·옵션 / SKU·번호 / 바코드 / 매입가). 상품명을 누르면 제품링크가 열린다. */
export function ProductInfo({ name, option, skuId, warehouseNumber, barcode, priceMin, priceMax, productLink, extra }: {
  name: string; option?: string; skuId: string; warehouseNumber?: string; barcode: string; priceMin?: number; priceMax?: number; productLink?: string; extra?: React.ReactNode;
}) {
  const price = priceMax ? (priceMin && priceMin !== priceMax ? `${priceMin.toLocaleString("ko-KR")}~${won(priceMax)}` : won(priceMax)) : "";
  return (
    <div style={{ minWidth: 0 }}>
      {/* 2026-10-22: 제품링크 줄 대신 상품명을 누르면 제품 페이지가 열린다. */}
      {productLink
        ? <a href={productLink} target="_blank" rel="noreferrer" title="제품링크 열기" style={{ display: "block", fontSize: "13px", fontWeight: 700, lineHeight: 1.35, color: "inherit", textDecoration: "underline", textDecorationColor: "#c7b9a8", textUnderlineOffset: "3px" }}>{name}{option ? ` · ${option}` : ""}</a>
        : <div style={{ fontSize: "13px", fontWeight: 700, lineHeight: 1.35 }}>{name}{option ? ` · ${option}` : ""}</div>}
      <div style={{ fontSize: "12px", color: wmsColors.muted, marginTop: "3px", lineHeight: 1.45 }}>SKU {skuId ? <a href={`/wms/products/${encodeURIComponent(skuId)}`} title="제품정보 확인·수정" style={{ color: wmsColors.slateDark, fontWeight: 700, textDecoration: "underline", textUnderlineOffset: "3px" }}>{skuId}</a> : "-"}{warehouseNumber ? ` · 번호 ${warehouseNumber}` : ""}</div>
      {extra ? <div style={{ fontSize: "12px", color: wmsColors.muted, lineHeight: 1.45, whiteSpace: "nowrap" }}>{extra}</div> : null}
      <div style={{ fontSize: "12px", fontFamily: "monospace", marginTop: "2px", lineHeight: 1.45, overflowWrap: "anywhere" }}>{barcode}</div>
      {price && <div style={{ fontSize: "12px", fontWeight: 700, marginTop: "2px" }}>매입가 {price}</div>}
    </div>
  );
}
