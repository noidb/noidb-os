"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { wmsColors, wmsGhostButton, wmsPrimaryButton } from "@/lib/wms/ui-tokens";
import { coupangImageUrl, coupangThumbUrl } from "@/lib/wms/coupang-image";
import type { OpportunityGroup, OpportunityRow, OpportunityView } from "@/lib/wms/marketing-opportunity";

/**
 * 2026-12-18 쿠폰 자동 분류. 쿠팡 광고센터 '상품 기회 탐색'을 확장이 전부 읽어 오면(읽기만)
 * 제품DB와 합쳐 세 묶음으로 보여 주고, 체크한 상품으로 쿠폰 파일(쿠팡 프로모션쿠폰 양식)을 만든다.
 * 마지막 결과를 기억해 바로 보여 주고, 다시 읽기는 버튼을 누를 때만.
 */
const API = "/api/wms/marketing-opportunity";
const CACHE_KEY = "noidb-marketing-opportunity-cache";
const GROUPS: { id: OpportunityGroup; label: string; help: string }[] = [
  { id: "slow", label: "재고 많고 안 나감", help: "쿠폰 대상(기본 20%). 할인율 칸을 바꾸면 저장됩니다. 0이면 쿠폰 안 검." },
  { id: "hot", label: "잘 팔림", help: "최근 14일 판매 있음. 쿠폰은 기본으로 안 걸고, 발주 늘리기·파트너스 홍보 후보로 씁니다." },
  { id: "rest", label: "그 외", help: "재고가 적고 판매도 없는 상품. 대표이미지·상품명 손보기 후보입니다." },
];
const won = (value: number) => value.toLocaleString("ko-KR");
const kst = (iso?: string | null) => (iso ? new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "");

export default function OpportunityPanel() {
  const [view, setView] = useState<OpportunityView | null>(null);
  const [tab, setTab] = useState<OpportunityGroup>("slow");
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [sortMargin, setSortMargin] = useState<"" | "desc" | "asc">("");

  const apply = useCallback((next: OpportunityView) => {
    setView(next);
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(next)); } catch { /* 저장 공간 부족은 무시 */ }
  }, []);
  const load = useCallback(async () => {
    const res = await fetch(API, { cache: "no-store" }).then(r => r.json()).catch(() => null);
    if (res?.ok) apply(res.view); else setMessage(res?.error || "목록을 불러오지 못했습니다.");
  }, [apply]);
  useEffect(() => {
    try { const cached = localStorage.getItem(CACHE_KEY); if (cached) setView(JSON.parse(cached)); } catch { /* 무시 */ }
    void load();
  }, [load]);

  // 확장 결과 받기
  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const m = event.data;
      if (m?.type === "NOIDB_OPPORTUNITY_ACK" && !m.accepted) { setBusy(""); setMessage(m.error || "확장이 요청을 받지 않았습니다."); }
      if (m?.type !== "NOIDB_OPPORTUNITY_STATUS_PUSH") return;
      if (m.status === "working" || m.status === "login") { setMessage(m.text); return; }
      if (m.status === "error") { setBusy(""); setMessage(`실패: ${m.text}`); return; }
      if (m.status === "done" && m.result?.payload) {
        setMessage("읽은 자료를 저장하고 나누는 중…");
        const res = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "save", payload: m.result.payload }) }).then(r => r.json()).catch(() => null);
        setBusy("");
        if (res?.ok) { apply(res.view); setChecked({}); setMessage(`${m.text} · 분류 완료`); } else setMessage(res?.error || "저장하지 못했습니다.");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [apply]);

  const readFromCoupang = () => {
    setBusy("read"); setMessage("확장에 요청했습니다. 쿠팡 광고센터 탭이 잠깐 열립니다…");
    window.postMessage({ type: "NOIDB_OPPORTUNITY_RUN", requestId: `opp_${Date.now()}` }, window.location.origin);
    setTimeout(() => setBusy(current => { if (current === "read") setMessage(text => text.startsWith("확장에 요청") ? "확장 응답이 없습니다. 크롬 확장 'NOID-B 서플라이허브 연결'이 1.6.1 이상인지, 이 화면을 F5로 새로고침했는지 확인해 주세요." : text); return current; }), 20000);
  };

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (view?.rows || []).filter(row => row.group === tab && (!q || `${row.skuId} ${row.name} ${row.modelName}`.toLowerCase().includes(q)));
    if (!sortMargin) return list;
    // 마진 정렬: 마진을 모르는 줄(원가·공급가 없음)은 항상 맨 아래.
    return [...list].sort((a, b) => (a.margin == null ? 1 : 0) - (b.margin == null ? 1 : 0) || (a.margin == null || b.margin == null ? 0 : sortMargin === "desc" ? b.margin - a.margin : a.margin - b.margin));
  }, [view, tab, search, sortMargin]);
  const counts = useMemo(() => Object.fromEntries(GROUPS.map(g => [g.id, (view?.rows || []).filter(row => row.group === g.id).length])), [view]);
  const isChecked = (row: OpportunityRow) => checked[row.skuId] ?? (row.group === "slow" && row.rate > 0);
  const selected = (view?.rows || []).filter(row => isChecked(row) && row.rate > 0);

  const saveRate = async (skuId: string, value: string) => {
    const rate = Number(value);
    if (!Number.isInteger(rate) || rate < 0 || rate > 90) { setMessage("할인율은 0~90 사이 정수로 넣어 주세요."); return; }
    const res = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "rates", rates: { [skuId]: rate } }) }).then(r => r.json()).catch(() => null);
    if (res?.ok) apply(res.view); else setMessage(res?.error || "할인율을 저장하지 못했습니다.");
  };
  const toggleEnded = async (skuId: string, ended: boolean, name = "") => {
    const res = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "supply-ended", skuId, ended, name }) }).then(r => r.json()).catch(() => null);
    if (res?.ok) { apply(res.view); setMessage(ended ? `SKU ${skuId}: 공급종료로 표시했습니다. 마케팅 목록·쿠폰 대상·입고결과 쿠폰에서 모두 빠집니다(위 '공급종료' 목록에서 해제 가능).` : `SKU ${skuId}: 공급종료 표시를 해제했습니다.`); } else setMessage(res?.error || "공급종료 표시를 저장하지 못했습니다.");
  };
  const makeCoupon = async () => {
    setBusy("coupon"); setMessage("");
    const res = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "coupon", skuIds: selected.map(row => row.skuId) }) }).catch(() => null);
    setBusy("");
    if (!res || !res.ok) { const j = await res?.json().catch(() => null); setMessage(j?.error || "쿠폰 파일을 만들지 못했습니다."); return; }
    const blob = await res.blob();
    const name = decodeURIComponent((res.headers.get("content-disposition") || "").match(/filename\*=UTF-8''([^;]+)/)?.[1] || "쿠폰발행.xlsx");
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); URL.revokeObjectURL(a.href);
    setMessage(`쿠폰 파일 ${name}을(를) 받았습니다(${selected.length}개 SKU). 쿠팡 서플라이허브 쿠폰 등록 화면에 올려 주세요.`);
  };

  const cell = { padding: "6px 8px", borderBottom: `1px solid ${wmsColors.border}`, fontSize: 13, verticalAlign: "middle" as const, textAlign: "center" as const };
  const number = { ...cell, fontSize: 17 };
  return (
    <section id="coupon" style={{ padding: 20, margin: "0 auto 24px", background: "#fff", border: `1px solid ${wmsColors.border}`, borderRadius: 14, color: wmsColors.ink }}>
      <h2 style={{ fontSize: 21, marginBottom: 4 }}>① 쿠폰 · 자동 분류</h2>
      <p style={{ color: wmsColors.muted, marginTop: 0 }}>
        쿠팡 광고센터 &apos;상품 기회 탐색&apos;(최근 7일 검색·클릭, 14일 판매, 쿠팡 재고)을 읽어 나눕니다. 쿠팡 설정은 바꾸지 않고 읽기만 합니다.
        단종·마케팅 제외 상품과 제품DB에 옵션ID가 없는 상품은 빠집니다.
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", margin: "12px 0" }}>
        <button style={wmsPrimaryButton} disabled={Boolean(busy)} onClick={readFromCoupang}>{busy === "read" ? "읽는 중…" : "쿠팡에서 읽기"}</button>
        <button style={wmsPrimaryButton} disabled={Boolean(busy) || !selected.length} onClick={makeCoupon}>체크한 {selected.length}개 쿠폰 파일 만들기</button>
        <span style={{ color: wmsColors.muted, fontSize: 13 }}>
          {view?.capturedAt ? `마지막 읽음 ${kst(view.capturedAt)}${view.dataBasis?.endDate ? ` · 쿠팡 기준 ${view.dataBasis.startDate}~${view.dataBasis.endDate}` : ""} · 쿠팡 ${won(view.totalCount)}개 중 옵션ID 미연결 ${won(view.unlinkedCount)} · 제외 ${won(view.excludedCount)}` : "아직 읽은 자료가 없습니다."}
        </span>
      </div>
      {view?.endedRows?.length ? (
        <details style={{ margin: "8px 0", fontSize: 13 }}>
          <summary style={{ cursor: "pointer" }}>공급종료 표시 {view.endedRows.length}개 (목록·쿠폰에서 빠짐) — 눌러서 보기·해제</summary>
          {view.endedRows.map(e => (
            <div key={e.skuId} style={{ display: "flex", gap: 8, alignItems: "center", padding: "3px 0" }}>
              <span>{e.skuId} {e.name}</span>
              <button style={{ ...wmsGhostButton, padding: "2px 8px", fontSize: 12 }} onClick={() => void toggleEnded(e.skuId, false)}>해제</button>
            </div>
          ))}
        </details>
      ) : null}
      {message ? <p style={{ background: wmsColors.surfaceBeige, padding: "8px 12px", borderRadius: 8 }}>{message}</p> : null}
      <div style={{ display: "flex", gap: 6, margin: "12px 0", flexWrap: "wrap" }}>
        {GROUPS.map(g => (
          <button key={g.id} onClick={() => setTab(g.id)} style={{ ...wmsGhostButton, ...(tab === g.id ? { background: wmsColors.slateDark, color: "#fff" } : {}) }}>{g.label} {counts[g.id] || 0}</button>
        ))}
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="SKU·상품명·모델명 검색" style={{ marginLeft: "auto", padding: "6px 10px", border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8 }} />
        <button style={wmsGhostButton} title="누를 때마다 마진 높은순 → 낮은순 → 해제" onClick={() => setSortMargin(c => c === "" ? "desc" : c === "desc" ? "asc" : "")}>마진 {sortMargin === "desc" ? "▼ 높은순" : sortMargin === "asc" ? "▲ 낮은순" : "정렬"}</button>
      </div>
      <p style={{ color: wmsColors.muted, fontSize: 13 }}>{GROUPS.find(g => g.id === tab)?.help}</p>
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%", minWidth: 840, textAlign: "center" }}>
          <thead><tr style={{ background: wmsColors.surface, color: wmsColors.muted }}>
            {([["쿠폰", 36], ["대표이미지", 108], ["상품"], ["메모", 92], ["쿠팡재고", 70], ["14일 판매(원)", 100], ["개당 마진", 82], ["할인율", 76], ["공급종료", 84]] as [string, number?][]).map(([h, width]) =>
              <th key={h} style={{ ...cell, width, fontWeight: 500, whiteSpace: "nowrap" }}>{h}</th>)}
          </tr></thead>
          <tbody>
            {rows.slice(0, 500).map(row => {
              const low = row.soldOut || row.stock < view!.slowStock;
              const memo = row.note.replace(/^잘 팔림 · /, "").replace(/^판매로 /, "");
              const sub = { color: wmsColors.muted, fontSize: 12, marginTop: 3 };
              return (
                <tr key={`${row.skuId}-${row.vendorItemId}`}>
                  <td style={cell}><input type="checkbox" checked={isChecked(row)} onChange={e => setChecked(c => ({ ...c, [row.skuId]: e.target.checked }))} /></td>
                  <td style={cell}>{row.image ? (
                    <a href={coupangImageUrl(row.image)} target="_blank" rel="noreferrer" title="누르면 크게 보기">
                      <img src={coupangThumbUrl(row.image)} alt="대표이미지" loading="lazy" width={96} height={96} style={{ display: "block", margin: "0 auto", objectFit: "cover", borderRadius: 8, border: `1px solid ${wmsColors.border}` }} />
                    </a>
                  ) : <span style={sub}>없음</span>}</td>
                  <td style={cell}>
                    <a href={`https://www.coupang.com/vp/products/${row.productId}?itemId=${row.itemId}&vendorItemId=${row.vendorItemId}`} target="_blank" rel="noreferrer" style={{ color: wmsColors.ink, fontSize: 14, lineHeight: 1.4 }}>{row.name}</a>
                    <div style={sub}>SKU {row.skuId}</div>
                    <div style={sub}>판매가 {won(row.price)} · 원가 {row.cost == null ? "-" : won(row.cost)} · 공급가 {row.supplyPrice == null ? "-" : won(row.supplyPrice)}</div>
                    <div style={sub}>7일 검색 {won(row.search7)} · 클릭 {won(row.clicks7)} · 장바구니 {won(row.cart7)}</div>
                  </td>
                  <td style={cell}>
                    <span style={/적음|품절/.test(memo) ? { display: "inline-block", background: wmsColors.warnSoft, color: wmsColors.warnText, borderRadius: 6, padding: "2px 7px" } : {}}>
                      {memo.split(" · ").map(line => <span key={line} style={{ display: "block", whiteSpace: "nowrap" }}>{line}</span>)}
                    </span>
                  </td>
                  <td style={{ ...number, color: low ? wmsColors.warn : wmsColors.ink }}>{row.soldOut ? "품절" : won(row.stock)}</td>
                  <td style={number}>{won(row.sales14)}</td>
                  <td style={{ ...number, color: row.margin == null ? wmsColors.muted : row.margin < 0 ? "#c0392b" : wmsColors.ink }} title="쿠팡공급가 − 원가(부가세 포함 기준)">{row.margin == null ? "-" : won(row.margin)}</td>
                  <td style={{ ...cell, whiteSpace: "nowrap" }}><input key={`${row.skuId}-${row.rate}`} defaultValue={row.rate} inputMode="numeric" style={{ width: 44, padding: 4, textAlign: "center", border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8 }} onBlur={e => { if (e.target.value !== String(row.rate)) void saveRate(row.skuId, e.target.value); }} /> %</td>
                  <td style={cell}><button style={{ ...wmsGhostButton, padding: "4px 8px", fontSize: 12, whiteSpace: "nowrap" }} onClick={() => void toggleEnded(row.skuId, true, row.name)}>공급종료</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length > 500 ? <p style={{ color: wmsColors.muted }}>앞 500개만 보입니다(검색으로 좁혀 주세요). 쿠폰 파일에는 체크된 전부가 들어갑니다.</p> : null}
      </div>
    </section>
  );
}
