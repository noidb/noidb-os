"use client";

import { coupangImageUrl } from "@/lib/wms/coupang-image";
import { useCallback, useEffect, useState } from "react";
import { wmsColors, wmsGhostButton, wmsPrimaryButton } from "@/lib/wms/ui-tokens";

/**
 * 2026-12-18 SNS 자동화 1단계. 하루 계획표(6개)·글 초안·댓글 답글 초안. 자동 게시는 다음 단계(스레드·인스타 연결 후).
 * 링크는 일반 링크로 시험하다가 '파트너스 모드'로 바꾸면 파트너스 링크로만 바뀌고 대가성 문구가 자동으로 붙는다.
 */
const API = "/api/wms/sns-plan";
interface Draft { id: string; time: string; platform: "threads" | "instagram"; kind: string; text: string; final: string; skipped?: string; productId?: string; productName?: string; image?: string; done?: boolean }
interface State { settings: { linkMode: "normal" | "partners"; partnersLinks: Record<string, string>; familyAccount: boolean }; date: string; drafts: Draft[] }
const KIND: Record<string, string> = { question: "질문", poll: "투표", tip: "팁", daily: "일상", product: "상품" };
const PLATFORM = { threads: "스레드", instagram: "인스타" };

export default function SnsPanel() {
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [comment, setComment] = useState("");
  const [replies, setReplies] = useState<string[]>([]);
  const [linkInput, setLinkInput] = useState<Record<string, string>>({});

  const call = useCallback(async (payload: object) => {
    const res = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }).then(r => r.json()).catch(() => null);
    if (!res?.ok) throw new Error(res?.error || "요청에 실패했습니다.");
    return res;
  }, []);
  useEffect(() => { void fetch(API, { cache: "no-store" }).then(r => r.json()).then(r => { if (r?.ok) setState(r.state); }).catch(() => undefined); }, []);

  const run = async (name: string, fn: () => Promise<void>) => { setBusy(name); setMessage(""); try { await fn(); } catch (e) { setMessage(e instanceof Error ? e.message : String(e)); } setBusy(""); };
  const generate = () => run("gen", async () => {
    const r = await call({ action: "generate" }); setState(r.state);
    setMessage(r.noProducts ? "소통 글만 만들었습니다. 위 ① 쿠폰에서 '쿠팡에서 읽기'를 먼저 하면 상품 글도 들어갑니다." : "오늘 글 초안을 만들었습니다. 올릴 시간에 '복사' 해서 붙여 넣으세요.");
  });
  const saveSettings = (settings: Partial<State["settings"]>) => run("set", async () => { const r = await call({ action: "settings", settings: { ...state?.settings, ...settings } }); setState(r.state); });
  const copy = async (d: Draft) => { await navigator.clipboard.writeText(d.final).catch(() => undefined); setMessage(`${d.time} 글을 복사했습니다.`); };
  const toggleDone = (d: Draft) => run("done", async () => { const r = await call({ action: "done", id: d.id, done: !d.done }); setState(r.state); });
  const makeReplies = () => run("reply", async () => { const r = await call({ action: "reply", comment }); setReplies(r.replies); });
  const partners = state?.settings.linkMode === "partners";
  const products = (state?.drafts || []).filter(d => d.productId);
  const box = { padding: 12, border: `1px solid ${wmsColors.border}`, borderRadius: 10, background: "#fff", marginBottom: 8 } as const;

  return (
    <section id="promo" style={{ margin: "0 auto 24px", padding: 20, border: `1px solid ${wmsColors.border}`, borderRadius: 14, background: "#fff", color: wmsColors.ink }}>
      <h2 style={{ fontSize: 21, margin: "0 0 4px" }}>② 홍보 · SNS 하루 계획</h2>
      <p style={{ color: wmsColors.muted, marginTop: 0 }}>스레드·인스타 글을 하루 6개(소통 글 4 + 상품 글 2) 자동으로 짜 줍니다. 지금은 복사해서 올리는 단계이고, 계정 연결 후 자동 게시로 바뀝니다.</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", margin: "12px 0" }}>
        <button style={wmsPrimaryButton} disabled={Boolean(busy)} onClick={generate}>{busy === "gen" ? "글 쓰는 중…" : state?.drafts.length ? "오늘 글 다시 만들기" : "오늘 글 만들기"}</button>
        <span style={{ color: wmsColors.muted, fontSize: 13 }}>{state?.date ? `${state.date} 계획` : ""} · 링크 방식: <b>{partners ? "쿠팡파트너스(대가성 문구 자동)" : "일반 링크(시험)"}</b></span>
      </div>
      {message ? <p style={{ background: wmsColors.surfaceBeige, padding: "8px 12px", borderRadius: 8 }}>{message}</p> : null}
      {(state?.drafts || []).map(d => (
        <div key={d.id} style={{ ...box, opacity: d.done ? 0.55 : 1 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 6 }}>
            <b>{d.time}</b><span>{PLATFORM[d.platform]} · {KIND[d.kind] || d.kind}</span>
            {d.productName ? <span style={{ color: wmsColors.muted, fontSize: 12 }}>{d.productName}</span> : null}
            <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
              <button style={wmsGhostButton} onClick={() => void copy(d)}>복사</button>
              <button style={wmsGhostButton} onClick={() => toggleDone(d)}>{d.done ? "취소" : "올렸어요"}</button>
            </span>
          </div>
          {d.platform === "instagram" && d.image ? <p style={{ fontSize: 12, color: wmsColors.muted, margin: "0 0 6px" }}>인스타는 사진이 필요합니다: <a href={coupangImageUrl(d.image)} target="_blank" rel="noreferrer">상품 사진 열기</a></p> : null}
          <div style={{ whiteSpace: "pre-wrap", fontSize: 14 }}>{d.final}</div>
          {d.skipped ? <p style={{ color: "#a33", fontSize: 12, margin: "6px 0 0" }}>{d.skipped}</p> : null}
        </div>
      ))}
      <details style={{ margin: "14px 0" }}>
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>링크 방식 바꾸기 (일반 링크 ↔ 쿠팡파트너스)</summary>
        <div style={{ padding: "10px 0", fontSize: 13 }}>
          <p style={{ margin: "0 0 8px" }}>일반 링크로 시험해서 잘 되면 &apos;파트너스 모드&apos;로 바꾸세요. 파트너스 모드에서는 링크 앞에 대가성 문구가 글 맨 앞에 자동으로 붙고, 파트너스 링크가 없는 상품 글은 링크 없이 표시됩니다.</p>
          <label style={{ display: "block", marginBottom: 6 }}><input type="checkbox" checked={partners} onChange={e => void saveSettings({ linkMode: e.target.checked ? "partners" : "normal" })} /> 파트너스 모드 사용</label>
          <label style={{ display: "block", marginBottom: 8 }}><input type="checkbox" checked={state?.settings.familyAccount !== false} onChange={e => void saveSettings({ familyAccount: e.target.checked })} /> 남편 계정이라 &apos;판매자 가족&apos; 문구도 넣기</label>
          {products.map(d => (
            <div key={d.id} style={{ display: "flex", gap: 6, marginBottom: 4, alignItems: "center" }}>
              <span style={{ flex: "0 0 40%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.productName}</span>
              <input placeholder="파트너스 링크 붙여넣기" value={linkInput[d.productId!] ?? state?.settings.partnersLinks[d.productId!] ?? ""} onChange={e => setLinkInput(v => ({ ...v, [d.productId!]: e.target.value }))} style={{ flex: 1, padding: "5px 8px", border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 6 }} />
              <button style={wmsGhostButton} onClick={() => void saveSettings({ partnersLinks: { ...state?.settings.partnersLinks, ...linkInput } })}>저장</button>
            </div>
          ))}
        </div>
      </details>
      <h3 style={{ fontSize: 16, margin: "16px 0 6px" }}>댓글 답글 초안</h3>
      <textarea value={comment} onChange={e => setComment(e.target.value)} placeholder="받은 댓글을 붙여 넣으세요" rows={2} style={{ width: "100%", padding: 8, border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 8, boxSizing: "border-box" }} />
      <div style={{ margin: "8px 0" }}><button style={wmsPrimaryButton} disabled={Boolean(busy) || !comment.trim()} onClick={makeReplies}>{busy === "reply" ? "쓰는 중…" : "답글 초안 만들기"}</button></div>
      {replies.map((r, i) => (
        <div key={i} style={{ ...box, display: "flex", gap: 8, alignItems: "center" }}>
          <span style={{ flex: 1 }}>{r}</span>
          <button style={wmsGhostButton} onClick={() => void navigator.clipboard.writeText(r).then(() => setMessage("답글을 복사했습니다."))}>복사</button>
        </div>
      ))}
    </section>
  );
}
