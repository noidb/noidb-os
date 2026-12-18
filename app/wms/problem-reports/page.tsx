"use client";

import { useCallback, useEffect, useState } from "react";
import { wmsColors, wmsGhostButton } from "@/lib/wms/ui-tokens";
import type { ProblemReport } from "@/lib/wms/problem-report-store";

/**
 * 2026-12-18 신고함: 화면 왼쪽 아래 '문제 신고' 버튼과 자동 기록이 쌓이는 곳.
 * 지난번 목록을 기억해 바로 보여 주고, 뒤에서 최신 목록을 다시 받아 바꾼다.
 */
const API = "/api/wms/problem-reports";
const CACHE_KEY = "noidb-problem-reports-cache";
type Filter = "open" | "done" | "all";
const kst = (iso?: string) => (iso ? new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "");

function reportText(r: ProblemReport) {
  const lines = [`[신고 ${r.id}] ${r.kind === "auto" ? "자동 기록" : "직접 신고"} · ${kst(r.createdAt)}`, `화면: ${r.url}`];
  if (r.note) lines.push(`메모: ${r.note}`);
  if (r.errors.length) lines.push("최근 오류:", ...r.errors.map(e => `- ${e.type} ${kst(e.at)}: ${e.text}`));
  return lines.join("\n");
}

export default function ProblemReportsPage() {
  const [reports, setReports] = useState<ProblemReport[]>([]);
  const [filter, setFilter] = useState<Filter>("open");
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [zoom, setZoom] = useState("");
  const [confirmDelete, setConfirmDelete] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(API, { cache: "no-store" });
      const data = await response.json() as { ok?: boolean; reports?: ProblemReport[]; error?: string };
      if (!response.ok || !data.ok) throw new Error(data.error || "신고함을 불러오지 못했습니다.");
      setReports(data.reports || []);
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(data.reports || [])); } catch { /* 저장 공간 부족은 무시 */ }
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "신고함을 불러오지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    try { const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "[]"); if (Array.isArray(cached)) setReports(cached); } catch { /* 없음 */ }
    void load();
  }, [load]);

  const change = async (method: "PATCH" | "DELETE", ids: string[], done?: boolean) => {
    const response = await fetch(API, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, done }) });
    const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: string };
    if (!response.ok || !data.ok) { setMessage(data.error || "저장하지 못했습니다."); return; }
    await load();
  };

  const copy = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); setMessage(`${label} 복사했어요.`); }
    catch { setMessage("복사하지 못했어요."); }
  };

  const openCount = reports.filter(r => r.status === "open").length;
  const shown = reports.filter(r => filter === "all" || r.status === filter);

  return <main style={{ maxWidth: 1000, margin: "0 auto", padding: 16, boxSizing: "border-box", color: wmsColors.ink, overflowWrap: "anywhere" }}>
    <a href="/wms/work-center" style={{ color: wmsColors.slateDark }}>← 작업센터</a>
    <h1 style={{ marginBottom: 4 }}>신고함</h1>
    <p style={{ marginTop: 0, color: wmsColors.muted, fontSize: 13 }}>화면 왼쪽 아래 <b>🚨 문제 신고</b>로 보낸 신고와, 화면 오류가 나서 자동으로 기록된 것이 여기 쌓여요. 고친 뒤 <b>처리 완료</b>를 눌러 주세요.</p>
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", marginBottom: 12 }}>
      {(([["open", `처리 안 함 ${openCount}`], ["done", "처리 완료"], ["all", "전체"]]) as [Filter, string][]).map(([key, label]) =>
        <button key={key} type="button" onClick={() => setFilter(key)} style={{ ...wmsGhostButton, ...(filter === key ? { background: wmsColors.slateDark, color: "#fff", borderColor: wmsColors.slateDark } : {}) }}>{label}</button>)}
      <button type="button" style={wmsGhostButton} onClick={() => void load()} disabled={loading}>{loading ? "확인 중…" : "새로 확인"}</button>
      {openCount > 0 && <button type="button" style={wmsGhostButton} onClick={() => void copy(reports.filter(r => r.status === "open").map(reportText).join("\n\n"), "처리 안 한 신고 전부")}>처리 안 한 신고 전부 복사</button>}
    </div>
    {message && <p role="status" style={{ padding: "8px 12px", borderRadius: 8, background: wmsColors.surfaceBeige, fontSize: 13 }}>{message}</p>}
    {!shown.length && !loading && <p>{filter === "open" ? "처리할 신고가 없어요." : "신고가 없어요."}</p>}
    <div style={{ display: "grid", gap: 12 }}>
      {shown.map(r => <article key={r.id} style={{ border: `1px solid ${r.status === "open" ? wmsColors.warn : wmsColors.border}`, borderRadius: 12, padding: 12, background: r.status === "open" ? "#fff" : wmsColors.surface, display: "grid", gridTemplateColumns: r.hasShot ? "minmax(0,220px) 1fr" : "1fr", gap: 12 }}>
        {r.hasShot && <button type="button" onClick={() => setZoom(r.id)} style={{ padding: 0, border: `1px solid ${wmsColors.border}`, borderRadius: 8, background: "#f7f3ee", cursor: "zoom-in", alignSelf: "start" }}>
          <img src={`${API}?shot=${encodeURIComponent(r.id)}`} alt="신고 화면" loading="lazy" style={{ display: "block", width: "100%", maxHeight: 180, objectFit: "contain" }} />
        </button>}
        <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", fontSize: 12 }}>
            <span style={{ padding: "2px 8px", borderRadius: 999, background: r.kind === "auto" ? wmsColors.bronzeSoft : wmsColors.warnSoft, color: r.kind === "auto" ? wmsColors.bronze : wmsColors.warnText, fontWeight: 800 }}>{r.kind === "auto" ? "자동 기록" : "직접 신고"}</span>
            <span>{kst(r.createdAt)}</span>
            {r.status === "done" && <span style={{ color: wmsColors.greenDark, fontWeight: 800 }}>✓ 처리 완료 {kst(r.doneAt)}</span>}
            <span style={{ color: wmsColors.muted }}>#{r.id}</span>
          </div>
          {r.note && <p style={{ margin: 0, fontWeight: 700 }}>{r.note}</p>}
          <a href={r.url} style={{ fontSize: 12, color: wmsColors.slateDark }}>{r.title ? `${r.title} · ` : ""}{r.url.replace(/^https?:\/\/[^/]+/, "") || "/"}</a>
          {r.errors.length > 0 ? <details style={{ fontSize: 12 }}>
            <summary style={{ cursor: "pointer" }}>오류 문구 {r.errors.length}건 · 마지막: {r.errors[r.errors.length - 1].text.split("\n")[0].slice(0, 80)}</summary>
            <ul style={{ margin: "6px 0 0", paddingLeft: 16, whiteSpace: "pre-wrap", maxHeight: 220, overflow: "auto" }}>{r.errors.slice().reverse().map((e, i) => <li key={i} style={{ marginBottom: 4 }}><b>{e.type}</b> {kst(e.at)}<br />{e.text}</li>)}</ul>
          </details> : <span style={{ fontSize: 12, color: wmsColors.muted }}>기록된 오류 문구 없음</span>}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
            {r.status === "open"
              ? <button type="button" style={{ ...wmsGhostButton, background: wmsColors.green, color: "#fff", borderColor: wmsColors.green }} onClick={() => void change("PATCH", [r.id], true)}>처리 완료</button>
              : <button type="button" style={wmsGhostButton} onClick={() => void change("PATCH", [r.id], false)}>다시 열기</button>}
            <button type="button" style={wmsGhostButton} onClick={() => void copy(reportText(r), "신고 내용")}>내용 복사</button>
            {confirmDelete === r.id
              ? <button type="button" style={{ ...wmsGhostButton, color: wmsColors.warnText, borderColor: wmsColors.warn }} onClick={() => { setConfirmDelete(""); void change("DELETE", [r.id]); }}>정말 삭제</button>
              : <button type="button" style={{ ...wmsGhostButton, color: wmsColors.muted }} onClick={() => setConfirmDelete(r.id)}>삭제</button>}
          </div>
        </div>
      </article>)}
    </div>
    {zoom && <div role="dialog" aria-modal="true" onClick={() => setZoom("")} style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,.75)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16, cursor: "zoom-out" }}>
      <img src={`${API}?shot=${encodeURIComponent(zoom)}`} alt="신고 화면 크게" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", background: "#fff", borderRadius: 8 }} />
    </div>}
  </main>;
}
