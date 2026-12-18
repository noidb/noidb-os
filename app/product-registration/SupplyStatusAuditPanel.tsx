"use client";

import { useEffect, useRef, useState } from "react";
import type { SupplyStatusAudit } from "@/lib/wms/supply-status-update";
import { ensureNoidbActionSession } from "@/lib/wms/noidb-action-session-client";
import { wmsColors } from "@/lib/wms/ui-tokens";

/**
 * 상품공급상태 (2026-10-07 간소화)
 * SKU ID 기준으로 제품DB의 상품명·발주가능상태·바코드만 쿠팡 최신값으로 맞춘다.
 * 신규 승인 연결은 WIMS 등록상태 화면이 맡고, 제품DB 행은 추가하지 않는다.
 * 화면을 열 때 자동으로 조회하지 않는다 — 버튼을 누를 때만 G드라이브 최신 엑셀로 확인한다.
 * (2026-10-08 확장 화면 수집은 Supplier Hub가 중간에 비워져 삭제 — 엑셀 다운로드만 쓴다.)
 */
export default function SupplyStatusAuditPanel({ onApplied, onAudited, compact = false, headless = false, autoRun = false, autoApply = false, onAutoResult }: {
  /** 2026-12-18 매일 자동 업데이트: 확인 뒤 바뀔 항목을 확인창 없이 바로 반영한다. 평소와 다르게 많으면(상품명 30건·전체 300건 초과) 멈추고 목록만 보여 준다. */
  autoApply?: boolean;
  /** 자동 반영 결과(ok=false면 이유) */
  onAutoResult?: (result: { ok: boolean; text: string }) => void;
  /** 반영이 끝난 뒤 부르는 함수(입고결과 화면: 단종·단종해제 목록 다시 계산) */
  onApplied?: () => void;
  /** 최신파일을 확인하면 SKU ID별 최신 발주가능상태를 넘긴다(입고결과 표의 '발주상태' 칸) */
  onAudited?: (latest: { orderable: Record<string, string>; fileName: string; fileMtime: string }) => void;
  /** 입고결과 화면처럼 표 사이에 한 줄로 넣을 때 */
  compact?: boolean;
  /** 작업센터 '최신정보 업데이트'(2026-10-21): 제목·확인 버튼 없이 결과만 보여 준다(바깥 '새로고침' 버튼이 확인을 대신함) */
  headless?: boolean;
  /** 화면에 나오자마자 최신파일을 확인한다 */
  autoRun?: boolean;
} = {}) {
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [audit, setAudit] = useState<SupplyStatusAudit | null>(null);
  // 바뀔 항목 목록을 종류(상품명·발주가능상태·바코드)별로 골라 본다. ""는 전체.
  const [filter, setFilter] = useState("");

  async function runAudit(preserveMessage = false): Promise<boolean> {
    if (loading) return false;
    setLoading(true);
    setError("");
    if (!preserveMessage) setMessage("");
    try {
      const response = await fetch(`/api/wms/supply-status/audit?t=${Date.now()}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "상품공급상태 확인에 실패했습니다.");
      if (data.fileFound === false) throw new Error("G드라이브에서 상품공급상태 파일을 찾지 못했습니다.");
      setAudit(data as SupplyStatusAudit);
      const audited = data as SupplyStatusAudit;
      if (audited.latestOrderable) onAudited?.({ orderable: audited.latestOrderable, fileName: audited.fileName, fileMtime: audited.fileMtime });
      setFilter("");
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "상품공급상태 확인에 실패했습니다.");
      if (autoApply && !autoApplied.current) { autoApplied.current = true; onAutoResult?.({ ok: false, text: caught instanceof Error ? caught.message : "상품공급상태 확인에 실패했습니다." }); }
      return false;
    } finally {
      setLoading(false);
    }
  }

  const autoRan = useRef(false);
  useEffect(() => {
    if (!autoRun || autoRan.current) return;
    autoRan.current = true;
    void runAudit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun]);

  // 자동 반영: 확인이 끝난 첫 결과에 한 번만
  const autoApplied = useRef(false);
  useEffect(() => {
    if (!autoApply || !audit || autoApplied.current) return;
    autoApplied.current = true;
    if (audit.changeCount === 0) { onAutoResult?.({ ok: true, text: "바꿀 항목 없음" }); return; }
    if ((audit.nameChangeCount ?? 0) > 30 || audit.changeCount > 300) {
      onAutoResult?.({ ok: false, text: `바뀔 항목이 평소보다 많아(전체 ${audit.changeCount}건·상품명 ${audit.nameChangeCount ?? 0}건) 자동 반영을 멈췄습니다. 목록을 보고 직접 반영해 주세요.` });
      return;
    }
    void applyChanges(true).then(text => onAutoResult?.(text ? { ok: true, text } : { ok: false, text: "자동 반영에 실패했습니다. 칸의 오류를 확인해 주세요." }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoApply, audit]);

  async function applyChanges(skipConfirm = false): Promise<string> {
    if (!audit || applying || audit.changeCount === 0) return "";
    const confirmed = skipConfirm || window.confirm(
      `제품DB ${audit.changeCount.toLocaleString()}건을 쿠팡 최신값으로 바꿉니다.\n\n` +
      `SKU ID가 같은 행의 상품명·발주가능상태·바코드만 바뀝니다(비관리SKU 탭은 발주가능상태만).\n` +
      `반영 전에 바뀌는 탭 전체를 백업하며, 새 행은 만들지 않습니다.`
    );
    if (!confirmed) return "";
    setApplying(true);
    setError("");
    setMessage("");
    try {
      if (!await ensureNoidbActionSession()) return "";
      const response = await fetch("/api/wms/supply-status/audit/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: "안전한 상품공급상태 변경 반영", dryRunToken: audit.dryRunToken }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "반영에 실패했습니다.");
      const done = data.applied ? `${Number(data.writtenRowCount || 0).toLocaleString()}건 반영 완료 · 백업 ${data.backupSheetName || "완료"}` : "바꿀 항목이 없습니다.";
      setMessage(done);
      await runAudit(true);
      onApplied?.();
      return done;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "반영에 실패했습니다.");
      return "";
    } finally {
      setApplying(false);
    }
  }

  const filters = [
    { key: "", label: "전체", count: audit?.changeCount ?? 0 },
    { key: "상품명", label: "상품명", count: audit?.nameChangeCount ?? 0 },
    { key: "발주가능상태", label: "발주상태", count: audit?.availabilityChangeCount ?? 0 },
    { key: "바코드", label: "바코드", count: audit?.barcodeChangeCount ?? 0 },
  ];
  const shownChanges = audit ? audit.changes.filter(change => !filter || change.fields.some(field => field.startsWith(filter))) : [];

  return (
    <section id="supply-status-audit" className="wms-automation-card" style={{ border: `1px solid ${wmsColors.border}`, borderRadius: compact ? "10px" : "14px", padding: compact ? "10px 12px" : "14px", background: wmsColors.surfaceBeige, margin: headless ? 0 : compact ? "16px 0 4px" : undefined }}>
      {headless ? (
        loading ? <p style={{ margin: 0, fontSize: "13px", color: wmsColors.muted }}>최신파일 확인 중…</p> : null
      ) : compact ? (
        <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
          <strong style={{ fontSize: "15px", fontWeight: 800, color: wmsColors.ink, flex: "1 1 220px" }}>
            상품공급상태 최신파일 반영
            <span style={{ display: "block", fontSize: "11px", fontWeight: 500, color: wmsColors.muted }}>G드라이브 상품공급상태관리 폴더의 가장 최신 파일 → 제품DB·비관리SKU 탭 발주가능상태</span>
          </strong>
          <button type="button" className="softBeigeButton" onClick={() => void runAudit()} disabled={loading} style={{ flex: "0 0 220px", minHeight: "38px", fontSize: "14px" }}>
            {loading ? "최신파일 확인 중..." : "최신파일 확인하기"}
          </button>
        </div>
      ) : (
        <>
          {/* 왼쪽 "확장 기능 받기" 버튼과 같은 높이에 맞춘 제목. 버튼처럼 보이면 안 되므로 테두리 없이 글자만 키운다. */}
          <div style={{ display: "flex", alignItems: "center", marginBottom: "4px" }}>
            <strong style={{ minHeight: "34px", display: "inline-flex", alignItems: "center", fontSize: "17px", fontWeight: 800, color: wmsColors.ink }}>상품공급상태</strong>
          </div>
          <button type="button" className="softBeigeButton" onClick={() => void runAudit()} disabled={loading} style={{ width: "100%", marginTop: "26px", fontSize: "15px" }}>
            {loading ? "업데이트 확인 중..." : "최신파일 업데이트"}
          </button>
        </>
      )}
      {error && <p style={{ color: "#c0392b", fontSize: "12px", margin: "10px 0 0" }}>{error}</p>}
      {message && <p style={{ color: wmsColors.greenDark, fontSize: "12px", margin: "10px 0 0", fontWeight: 700 }}>{message}</p>}
      {audit && (
        <div style={{ marginTop: "10px" }}>
          <p style={{ color: wmsColors.muted, fontSize: "11px", margin: "0 0 8px", wordBreak: "break-all" }}>
            {audit.fileName} · {new Date(audit.fileMtime).toLocaleString("ko-KR")}
          </p>
          {audit.changeCount === 0 ? (
            <p style={{ margin: 0, padding: "10px", borderRadius: "9px", background: wmsColors.greenSoft, color: wmsColors.greenDark, fontSize: "12px", fontWeight: 700 }}>
              제품DB·비관리SKU 탭이 쿠팡 최신 상태와 같습니다.
            </p>
          ) : (
            <>
              <button type="button" className="softPinkButton" onClick={() => void applyChanges()} disabled={applying} style={{ width: "100%", fontSize: "15px", opacity: applying ? 0.55 : 1 }}>
                {applying ? "백업 후 반영 중..." : `변경항목 ${audit.changeCount.toLocaleString()}건 반영하기`}
              </button>
              <div role="group" aria-label="변경항목 골라 보기" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "6px", marginTop: "8px" }}>
                {filters.map(item => (
                  <button
                    key={item.label}
                    type="button"
                    aria-pressed={filter === item.key}
                    disabled={item.key !== "" && item.count === 0}
                    className={filter === item.key ? "softSageButton" : "softApricotButton"}
                    onClick={() => setFilter(item.key)}
                    style={{ minHeight: "38px", padding: "6px 4px", fontSize: "12px", opacity: item.key !== "" && item.count === 0 ? 0.45 : 1 }}
                  >
                    {item.label} {item.count.toLocaleString()}
                  </button>
                ))}
              </div>
              <div style={{ display: "grid", gap: "6px", marginTop: "8px", maxHeight: "280px", overflowY: "auto" }}>
                {shownChanges.map(change => (
                  <div key={change.skuId} style={{ background: "#fff", borderRadius: "8px", padding: "8px 10px", fontSize: "12px" }}>
                    <strong>SKU {change.skuId}</strong> · {change.fields.join(" · ")}
                    <div style={{ color: wmsColors.muted }}>{change.productName}</div>
                  </div>
                ))}
              </div>
            </>
          )}
          {audit.duplicateCount > 0 && (
            <p style={{ color: wmsColors.muted, fontSize: "11px", margin: "8px 0 0" }}>
              {`같은 SKU ID가 여러 번 있어 건너뜀 ${audit.duplicateCount.toLocaleString()}건: ${audit.issues.map(issue => issue.skuId).filter(Boolean).slice(0, 10).join(", ")}`}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
