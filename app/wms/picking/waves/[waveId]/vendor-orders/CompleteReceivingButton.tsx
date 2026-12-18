"use client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { VendorOrderDraftLine } from "@/lib/wms/vendor-order/types";
import { wmsColors, wmsGhostButton, wmsPrimaryButton, wmsSecondaryButton } from "@/lib/wms/ui-tokens";

// 2026-12-11: 발주 카드(stockOnly)는 확인창 없이 한 번 클릭 → 5초 동안 '되돌리기' → 뒤에서 저장.
// 저장 중에는 같은 카드의 다른 버튼을 잠그고(onPendingChange), 실패하면 원래대로 두고 빨간 안내와 '다시 시도'를 보여 준다.
const UNDO_SECONDS = 5;
type Phase = "idle" | "undo" | "saving" | "done" | "error";

type PartialInput = { receivedQuantity: number; remainder: "close" | "wait" };
async function sendComplete(line: VendorOrderDraftLine, stock: boolean, partial?: PartialInput): Promise<VendorOrderDraftLine> {
  const r = await fetch("/api/wms/simple-receiving", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "complete", lineId: line.id, isStockReplenishment: stock, expectedUpdatedAt: line.updatedAt, expectedQuantity: line.shortageQuantity, confirmed: true, ...(partial ? { partial } : {}) }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.success || !d.line) throw Error(d.error || "입고완료 저장 실패");
  return d.line;
}

export default function CompleteReceivingButton({ line, onSaved, stockOnly = false, style, onPendingChange }: { line: VendorOrderDraftLine; onSaved: (line: VendorOrderDraftLine) => void; stockOnly?: boolean; style?: CSSProperties; onPendingChange?: (pending: boolean) => void }) {
  const [open, setOpen] = useState(false), [stock, setStock] = useState(Boolean(line.isStockReplenishment)), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [phase, setPhase] = useState<Phase>("idle"), [left, setLeft] = useState(UNDO_SECONDS);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const queued = useRef<VendorOrderDraftLine | null>(null);
  const onSavedRef = useRef(onSaved); onSavedRef.current = onSaved;
  const pendingRef = useRef(onPendingChange); pendingRef.current = onPendingChange;
  // 2026-12-18 '수량 수정': 이번에 받은 수량을 입력하고 남은 수량 처리를 그때그때 고른다.
  // 카드 남기기 = 받은 만큼 빼고 남은 수량으로 카드 유지(거래처가 나머지 보내줄 때), 카드 삭제 = 그게 다(더 안 옴, 재발주 대기에도 안 넣음).
  const [editing, setEditing] = useState(false), [qtyText, setQtyText] = useState(""), [partialBusy, setPartialBusy] = useState(false), [partialError, setPartialError] = useState(""), [partialNote, setPartialNote] = useState("");
  const pending = phase === "undo" || phase === "saving" || partialBusy;
  // The dialog opens instantly from the line already on screen; the server re-checks it on save.
  const beforeQuantity = line.receivedQuantity || 0, quantity = line.shortageQuantity;
  const waitingQuantity = !line.receivingCompletedAt && beforeQuantity > 0 && beforeQuantity < quantity ? quantity - beforeQuantity : 0;

  useEffect(() => { pendingRef.current?.(pending); }, [pending]);
  useEffect(() => {
    if (!pending) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pending]);
  useEffect(() => {
    if (phase !== "done") return;
    const id = setTimeout(() => setPhase(current => current === "done" ? "idle" : current), 3000);
    return () => clearTimeout(id);
  }, [phase]);
  // 되돌리기 시간 중에 카드가 화면에서 사라지면(필터·이동) 누른 뜻대로 바로 저장한다.
  useEffect(() => () => {
    if (timer.current) clearInterval(timer.current);
    const target = queued.current; queued.current = null;
    if (target) void sendComplete(target, true).then(saved => onSavedRef.current(saved)).catch(() => undefined);
  }, []);

  function stopTimer() { if (timer.current) { clearInterval(timer.current); timer.current = null; } }
  async function saveQueued() {
    stopTimer();
    const target = queued.current; queued.current = null;
    if (!target) return;
    setPhase("saving");
    try { const saved = await sendComplete(target, true); setPhase("done"); onSavedRef.current(saved); }
    catch (e) { setError(e instanceof Error ? e.message : "입고완료 저장 실패"); setPhase("error"); }
  }
  function startQuick() {
    if (pending) return;
    setError(""); queued.current = line; setLeft(UNDO_SECONDS); setPhase("undo");
    let remaining = UNDO_SECONDS;
    stopTimer();
    timer.current = setInterval(() => { remaining -= 1; setLeft(remaining); if (remaining <= 0) void saveQueued(); }, 1000);
  }
  function undo() { stopTimer(); queued.current = null; setPhase("idle"); }

  function openEditor() {
    if (pending) return;
    setPartialError(""); setPartialNote(""); setQtyText(""); setEditing(true);
  }
  // 입력칸은 '이번에 받은 수량'. 서버에는 지금까지 받은 수량(누적)으로 보낸다.
  const remainingBefore = Math.max(0, quantity - beforeQuantity);
  const typedQuantity = qtyText.trim() === "" ? NaN : Number(qtyText);
  const typedValid = Number.isSafeInteger(typedQuantity) && typedQuantity >= 0;
  const leftQuantity = typedValid ? Math.max(0, remainingBefore - typedQuantity) : 0;
  async function savePartial(remainder: PartialInput["remainder"]) {
    if (partialBusy || !typedValid) return;
    if (typedQuantity > remainingBefore) { setPartialError(`남은 수량 ${remainingBefore}개보다 많이 입력했습니다. 다 왔다면 '입고완료'를 눌러 주세요.`); return; }
    setPartialBusy(true); setPartialError("");
    try {
      const saved = await sendComplete(line, true, { receivedQuantity: beforeQuantity + typedQuantity, remainder });
      setEditing(false);
      setPartialNote(remainder === "close" ? `이번에 받은 ${typedQuantity}개를 저장하고 카드를 정리했습니다(남은 ${leftQuantity}개는 안 옴).` : `이번에 받은 ${typedQuantity}개를 저장했습니다. 카드는 남은 ${leftQuantity}개로 남겨 둡니다.`);
      onSavedRef.current(saved);
    } catch (e) { setPartialError(e instanceof Error ? e.message : "받은 수량 저장 실패"); }
    finally { setPartialBusy(false); }
  }

  async function complete() {
    if (busy) return; setBusy(true); setError("");
    try { const saved = await sendComplete(line, stock); setOpen(false); onSaved(saved); }
    catch (e) { setError(e instanceof Error ? e.message : "입고완료 저장 실패"); } finally { setBusy(false); }
  }

  if (stockOnly) {
    const base = { minHeight: "48px", fontSize: "13px", width: "100%", ...style };
    return <>
      {phase === "undo" ? <button type="button" onClick={undo} style={{ ...wmsSecondaryButton, ...base, border: `2px solid ${wmsColors.warn}` }}>되돌리기 ({left}초)</button>
        : phase === "saving" ? <button type="button" disabled style={{ ...wmsPrimaryButton, ...base, opacity: .75 }}>✓ 입고완료 · 저장 중…</button>
        : phase === "done" ? <button type="button" disabled style={{ ...wmsPrimaryButton, ...base, opacity: .75 }}>✓ 입고완료 저장됨</button>
        : <div style={{ display: "flex", flexDirection: "column", gap: 4, width: "100%", height: "100%" }}>
            <button type="button" onClick={startQuick} disabled={partialBusy} style={{ ...wmsPrimaryButton, ...base, flex: 1, height: "auto" }}>{phase === "error" ? "입고완료 다시 시도" : "입고완료"}</button>
            <button type="button" onClick={openEditor} disabled={partialBusy} style={{ ...wmsGhostButton, minHeight: 30, padding: "0 6px", fontSize: 12, width: "100%" }}>수량 수정</button>
          </div>}
      {waitingQuantity > 0 && !editing && <p style={{ gridColumn: "1 / -1", margin: 0, fontSize: 14, fontWeight: 800, color: wmsColors.warn }}>남은 수량 {waitingQuantity}개 기다리는 중 <span style={{ fontSize: 12, fontWeight: 600, color: wmsColors.muted }}>(주문 {quantity}개 중 {beforeQuantity}개 받음 · 다 오면 &apos;입고완료&apos;, 또 일부만 오면 &apos;수량 수정&apos;)</span></p>}
      {partialNote && !editing && <p role="status" style={{ gridColumn: "1 / -1", margin: 0, fontSize: 12, color: wmsColors.muted }}>{partialNote}</p>}
      {editing && <div style={{ gridColumn: "1 / -1", border: `1px solid ${wmsColors.borderStrong}`, borderRadius: 10, padding: 10, display: "grid", gap: 8, background: "#fbf8f4" }}>
        <label style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, fontSize: 13, fontWeight: 700 }}>
          {beforeQuantity > 0 ? `남은 ${remainingBefore}개 중 이번에 받은 수량` : `주문 ${quantity}개 중 이번에 받은 수량`}
          <input className="wms-input" type="number" inputMode="numeric" min={0} max={remainingBefore} value={qtyText} disabled={partialBusy} autoFocus onChange={e => { setQtyText(e.target.value); setPartialError(""); }} style={{ width: 70, minHeight: 40, textAlign: "center", fontSize: 16, fontWeight: 800 }} />개
        </label>
        {typedValid && typedQuantity < remainingBefore && <>
          <p style={{ margin: 0, fontSize: 12, color: wmsColors.muted }}>남은 {leftQuantity}개는 어떻게 할까요?</p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
            <button type="button" disabled={partialBusy || typedQuantity <= 0} onClick={() => void savePartial("wait")} style={{ ...wmsPrimaryButton, minHeight: 44, fontSize: 12 }}>{partialBusy ? "저장 중…" : `카드 남기기 (남은 ${leftQuantity}개)`}</button>
            <button type="button" disabled={partialBusy} onClick={() => void savePartial("close")} style={{ ...wmsSecondaryButton, minHeight: 44, fontSize: 12 }}>{partialBusy ? "저장 중…" : "카드 삭제 (더 안 옴)"}</button>
          </div>
          <p style={{ margin: 0, fontSize: 11, color: wmsColors.muted, lineHeight: 1.5 }}>카드 남기기: 거래처가 나머지를 나중에 보내 줄 때. 카드에 남은 {leftQuantity}개가 표시되고, 오면 &apos;입고완료&apos;를 누르면 됩니다. 카드 삭제: 재고가 없어 그게 다일 때. 받은 수량만 기록하고 카드를 정리합니다.</p>
        </>}
        {typedValid && typedQuantity >= remainingBefore && <p style={{ margin: 0, fontSize: 12, color: wmsColors.muted }}>남은 수량이 다 왔으면 위의 &apos;입고완료&apos;를 눌러 주세요.</p>}
        {partialError && <p role="alert" style={{ margin: 0, fontSize: 12, fontWeight: 700, color: wmsColors.warn }}>{partialError}</p>}
        <button type="button" disabled={partialBusy} onClick={() => setEditing(false)} style={{ ...wmsGhostButton, minHeight: 36, fontSize: 12 }}>닫기</button>
      </div>}
      {phase === "undo" && <p style={{ gridColumn: "1 / -1", margin: 0, fontSize: 12, color: wmsColors.muted }}>{UNDO_SECONDS}초 뒤 입고완료가 저장됩니다. 잘못 눌렀으면 &apos;되돌리기&apos;를 누르세요.</p>}
      {phase === "error" && <p role="alert" style={{ gridColumn: "1 / -1", margin: 0, fontSize: 13, fontWeight: 700, color: wmsColors.warn }}>입고완료가 저장되지 않았습니다: {error}</p>}
    </>;
  }

  return <>
    <button type="button" disabled={busy} style={{ ...wmsPrimaryButton, minHeight: "48px", fontSize: "13px", width: "100%", ...style }} onClick={() => { setError(""); setStock(Boolean(line.isStockReplenishment)); setOpen(true); }}>입고완료</button>
    {open && <div style={{ position: "fixed", inset: 0, zIndex: 85, background: "rgba(37,37,37,.6)", display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}><section role="dialog" aria-modal="true" aria-label="입고완료 확인" style={{ width: "100%", maxWidth: 420, maxHeight: "85dvh", overflowY: "auto", boxSizing: "border-box", background: "white", borderRadius: 14, padding: 18 }}>
      <h3>입고완료</h3><strong>SKU {line.skuId} · {line.productName}</strong>
      <p>누적 받은 수량 {beforeQuantity} → {quantity}개</p>
      <label style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 44, fontSize: 14 }}><input type="checkbox" checked={stock} disabled={busy} onChange={e => setStock(e.target.checked)} style={{ width: 22, height: 22 }} />재고보충 주문 (미납분재발주요청 제외)</label>
      <p style={{ fontSize: 13, lineHeight: 1.6 }}>{stock ? "입고완료 후 진행 발주 목록에서 빠지고 입고이력에 남습니다." : "입고기록을 저장합니다. 미입고분에서 온 상품은 미납분재발주요청으로 이동해 취합하세요."}</p>
      <p style={{ fontSize: 12, color: wmsColors.muted }}>제품DB 현재고와 원가는 변경하지 않습니다.</p>
      {error && <p role="alert" style={{ color: wmsColors.warn }}>{error}</p>}
      <div style={{ display: "flex", gap: 8 }}><button type="button" disabled={busy} onClick={() => setOpen(false)} style={{ ...wmsGhostButton, flex: 1 }}>취소</button><button type="button" disabled={busy} onClick={() => void complete()} style={{ ...wmsPrimaryButton, flex: 1 }}>{busy ? "저장 중…" : "확인 · 입고완료"}</button></div>
    </section></div>}
  </>;
}
