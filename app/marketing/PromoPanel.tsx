"use client";

import { coupangThumbUrl } from "@/lib/wms/coupang-image";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { wmsColors, wmsGhostButton, wmsPrimaryButton } from "@/lib/wms/ui-tokens";
import type { OpportunityRow, OpportunityView } from "@/lib/wms/marketing-opportunity";
import { composePost, DISCLOSURE, TONES, type PromoTone } from "./promoText";

/**
 * 2026-12-18 '오늘의 홍보'. 쿠폰 자동 분류 결과에서 홍보할 상품을 보여 주고, 파트너스 링크를 붙여 넣으면
 * 말투 3가지 글을 만들어 '복사'하게 한다(스레드·인스타용, 자동 게시 안 함). 링크는 이 브라우저에만 저장.
 */
const API = "/api/wms/marketing-opportunity";
const LINK_KEY = "noidb-promo-links-v1";
const won = (n: number) => n.toLocaleString("ko-KR");
type Source = "coupon" | "hot" | "other";
const SOURCES: { id: Source; label: string; help: string }[] = [
  { id: "coupon", label: "쿠폰 걸린 내 상품", help: "쿠폰 자동 분류에서 할인율이 있는 상품입니다. 쿠폰 파일을 쿠팡에 올린 뒤 홍보하세요." },
  { id: "hot", label: "잘 팔림(내 상품)", help: "최근 14일 판매가 있는 상품입니다. 공급종료 표시 상품은 빠집니다." },
  { id: "other", label: "다른 판매자 상품", help: "파트너스 링크를 직접 붙여 넣으면 글을 만들어 줍니다(파트너스 API 최종승인 전)." },
];

export default function PromoPanel() {
  const [view, setView] = useState<OpportunityView | null>(null);
  const [source, setSource] = useState<Source>("coupon");
  const [links, setLinks] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [openSku, setOpenSku] = useState("");
  const [tone, setTone] = useState<PromoTone>("plain");
  const [copied, setCopied] = useState("");
  const [other, setOther] = useState({ name: "", price: "", link: "" });

  useEffect(() => {
    try { setLinks(JSON.parse(localStorage.getItem(LINK_KEY) || "{}")); } catch { /* 무시 */ }
    fetch(API, { cache: "no-store" }).then(r => r.json()).then(res => { if (res?.ok) setView(res.view); }).catch(() => null);
  }, []);
  const setLink = useCallback((key: string, value: string) => {
    setLinks(prev => { const next = { ...prev, [key]: value }; try { localStorage.setItem(LINK_KEY, JSON.stringify(next)); } catch { /* 무시 */ } return next; });
  }, []);
  const copy = async (id: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(id); setTimeout(() => setCopied(c => (c === id ? "" : c)), 2000); } catch { setCopied("fail"); }
  };

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (view?.rows || []).filter(r => !r.supplyEnded && (source === "coupon" ? r.group === "slow" && r.rate > 0 : source === "hot" ? r.group === "hot" : false)
      && (!q || `${r.skuId} ${r.name}`.toLowerCase().includes(q))).sort((a, b) => b.sales14 - a.sales14).slice(0, 100);
  }, [view, source, search]);

  const posts = (name: string, price: number, rate: number, link: string, own: boolean, id: string) => (
    <div style={{ display: "grid", gap: 10, padding: "10px 0" }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {TONES.map(t => <button key={t.id} onClick={() => setTone(t.id)} style={{ ...wmsGhostButton, ...(tone === t.id ? { background: wmsColors.slateDark, color: "#fff" } : {}) }}>{t.label}</button>)}
      </div>
      {(() => {
        const text = composePost(tone, { name, price, couponRate: rate, link, own });
        return (
          <div>
            <textarea readOnly value={text} rows={8} style={{ width: "100%", padding: 10, border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8, fontSize: 14 }} />
            <button style={wmsPrimaryButton} onClick={() => void copy(id, text)}>{copied === id ? "복사됨!" : "글 복사"}</button>
            {!link.trim() ? <span style={{ marginLeft: 10, color: wmsColors.warnText, fontSize: 13 }}>파트너스 링크가 비어 있습니다. 위 칸에 붙여 넣으세요.</span> : null}
          </div>
        );
      })()}
    </div>
  );

  const cell = { padding: "6px 8px", borderBottom: `1px solid ${wmsColors.border}`, fontSize: 13, verticalAlign: "middle" as const };
  return (
    <section id="promo" style={{ padding: 20, margin: "0 auto 24px", background: "#fff", border: `1px solid ${wmsColors.border}`, borderRadius: 14, color: wmsColors.ink }}>
      <h2 style={{ fontSize: 21, marginBottom: 4 }}>③ 상품 홍보 글 만들기</h2>
      <p style={{ color: wmsColors.muted, marginTop: 0 }}>상품을 고르고 파트너스 링크를 붙여 넣으면 스레드·인스타용 글을 만들어 드립니다. 복사해서 직접 올려 주세요(자동 게시 안 함).</p>
      <div style={{ background: wmsColors.warnSoft, color: wmsColors.warnText, padding: "10px 14px", borderRadius: 8, fontSize: 13, margin: "8px 0 12px", lineHeight: 1.6 }}>
        <strong>규정 확인 전</strong> — 판매자 본인 상품을 파트너스로 홍보해도 되는지는 남편분이 쿠팡파트너스에 문의 중입니다. 답이 오기 전에는 &apos;다른 판매자 상품&apos;부터 쓰는 것이 안전합니다.<br />
        · 모든 글 맨 앞줄에 &quot;{DISCLOSURE}&quot; 문구가 자동으로 들어갑니다. 내 상품 글에는 &apos;판매자 가족&apos; 표시도 같이 들어갑니다.<br />
        · 본인·가족이 파트너스 링크로 구매하면 실적 제외·수익 몰수 위험이 있으니 절대 하지 마세요. 구매를 부탁하는 글도 쓰지 마세요.
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", margin: "8px 0" }}>
        {SOURCES.map(s => <button key={s.id} onClick={() => { setSource(s.id); setOpenSku(""); }} style={{ ...wmsGhostButton, ...(source === s.id ? { background: wmsColors.slateDark, color: "#fff" } : {}) }}>{s.label}</button>)}
        {source !== "other" ? <input value={search} onChange={e => setSearch(e.target.value)} placeholder="SKU·상품명 검색" style={{ marginLeft: "auto", padding: "6px 10px", border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8 }} /> : null}
      </div>
      <p style={{ color: wmsColors.muted, fontSize: 13 }}>{SOURCES.find(s => s.id === source)?.help}</p>

      {source === "other" ? (
        <div style={{ display: "grid", gap: 8, maxWidth: 640 }}>
          <input value={other.name} onChange={e => setOther(o => ({ ...o, name: e.target.value }))} placeholder="상품 이름" style={{ padding: 8, border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8 }} />
          <input value={other.price} onChange={e => setOther(o => ({ ...o, price: e.target.value.replace(/[^\d]/g, "") }))} placeholder="가격(숫자만, 모르면 비워 두세요)" inputMode="numeric" style={{ padding: 8, border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8 }} />
          <input value={other.link} onChange={e => setOther(o => ({ ...o, link: e.target.value }))} placeholder="쿠팡파트너스 링크 붙여 넣기" style={{ padding: 8, border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8 }} />
          {other.name.trim() ? posts(other.name.trim(), Number(other.price) || 0, 0, other.link, false, "other") : <p style={{ color: wmsColors.muted }}>상품 이름을 넣으면 글이 나옵니다.</p>}
        </div>
      ) : !view ? <p style={{ color: wmsColors.muted }}>불러오는 중…</p> : !rows.length ? (
        <p style={{ color: wmsColors.muted }}>해당 상품이 없습니다. 위 &apos;① 쿠폰&apos;에서 &apos;쿠팡에서 읽기&apos;를 먼저 눌러 주세요.</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table style={{ borderCollapse: "collapse", width: "100%" }}>
            <thead><tr style={{ background: wmsColors.surface }}>{["", "SKU ID", "상품명", "판매가", "할인율", "파트너스 링크", ""].map((h, i) => <th key={i} style={{ ...cell, textAlign: "left", whiteSpace: "nowrap" }}>{h}</th>)}</tr></thead>
            <tbody>
              {rows.map((r: OpportunityRow) => (
                <Fragment key={r.skuId}>
                  <tr>
                    <td style={cell}>{r.image ? <img src={coupangThumbUrl(r.image)} alt="" width={44} height={44} style={{ objectFit: "cover", borderRadius: 6 }} /> : null}</td>
                    <td style={cell}>{r.skuId}</td>
                    <td style={{ ...cell, maxWidth: 320 }}>{r.name}</td>
                    <td style={cell}>{won(r.price)}</td>
                    <td style={cell}>{source === "coupon" ? `${r.rate}%` : "-"}</td>
                    <td style={cell}><input value={links[r.skuId] || ""} onChange={e => setLink(r.skuId, e.target.value)} placeholder="파트너스 링크" style={{ width: 220, padding: 4 }} /></td>
                    <td style={cell}><button style={{ ...wmsGhostButton, padding: "2px 10px" }} onClick={() => setOpenSku(openSku === r.skuId ? "" : r.skuId)}>{openSku === r.skuId ? "닫기" : "글 만들기"}</button></td>
                  </tr>
                  {openSku === r.skuId ? <tr><td colSpan={7} style={{ ...cell, background: wmsColors.surface }}>{posts(r.name, r.price, source === "coupon" ? r.rate : 0, links[r.skuId] || "", true, r.skuId)}</td></tr> : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {copied === "fail" ? <p style={{ color: wmsColors.warnText }}>복사에 실패했습니다. 글 칸을 눌러 전체 선택(Ctrl+A) 후 복사(Ctrl+C) 해 주세요.</p> : null}
    </section>
  );
}
