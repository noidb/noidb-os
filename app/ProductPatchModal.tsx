"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cutOutProduct, drawPatch, estimateTilt, loadImageElement, renderComposite, trimPatch, type Place, type Rect } from "@/lib/product-patch";

export type PatchCandidate = { key: string; label: string; thumb: string; load: () => Promise<string | null> };

const box: React.CSSProperties = { background: "#fffdf9", borderRadius: 12, padding: 14, maxWidth: "96vw", maxHeight: "94vh", overflow: "auto", display: "grid", gap: 10 };
const btn: React.CSSProperties = { height: 34, padding: "0 14px", border: "1px solid #d8d3cc", borderRadius: 8, background: "#e9ddcf", fontWeight: 700, cursor: "pointer" };
const btnMain: React.CSSProperties = { ...btn, background: "#252525", color: "#fff", borderColor: "#252525" };
const rowLabel: React.CSSProperties = { display: "grid", gridTemplateColumns: "120px minmax(160px, 1fr) 48px", alignItems: "center", gap: 8, fontSize: 12, fontWeight: 700 };

/** 2026-12-24 상품 붙이기: ① 가져올 사진 고르기 → ② 상품을 네모로 고르기(배경은 자동으로 지움) → ③ 대상 사진 위에 끌어 맞추고 저장. AI 비용 0원. */
export default function ProductPatchModal({ targetUrl, candidates, onSave, onClose }: { targetUrl: string; candidates: PatchCandidate[]; onSave: (dataUrl: string) => void; onClose: () => void }) {
  const [step, setStep] = useState<"pick" | "cut" | "place">("pick");
  const [busy, setBusy] = useState("");
  const [sourceImg, setSourceImg] = useState<HTMLImageElement | null>(null);
  const [sourceUrl, setSourceUrl] = useState("");
  const [rect, setRect] = useState<Rect | null>(null);
  const [tolerance, setTolerance] = useState(80);
  const [trimTop, setTrimTop] = useState(0);
  const [trimBottom, setTrimBottom] = useState(0);
  const [cut, setCut] = useState<HTMLCanvasElement | null>(null);
  const [targetImg, setTargetImg] = useState<HTMLImageElement | null>(null);
  const [place, setPlace] = useState<Place>({ cx: 0.5, cy: 0.5, scale: 0.1, angle: 0, gain: 1 });
  const [error, setError] = useState("");
  const srcWrapRef = useRef<HTMLDivElement>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLCanvasElement>(null);
  const placeDrag = useRef<{ x: number; y: number } | null>(null);
  const downOnOverlay = useRef(false);
  const patch = useMemo(() => (cut ? trimPatch(cut, trimTop / 100, trimBottom / 100) : null), [cut, trimTop, trimBottom]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => { void loadImageElement(targetUrl).then(setTargetImg).catch(() => setError("대상 사진을 불러오지 못했습니다.")); }, [targetUrl]);

  async function choose(candidate: PatchCandidate) {
    setBusy("사진을 불러오는 중…"); setError("");
    try {
      const url = await candidate.load();
      if (!url) throw new Error("사진을 읽지 못했습니다.");
      const img = await loadImageElement(url);
      setSourceUrl(url); setSourceImg(img); setRect(null); setCut(null); setStep("cut");
    } catch (e) { setError(e instanceof Error ? e.message : "사진을 읽지 못했습니다."); }
    setBusy("");
  }

  // 네모를 바꾸거나 강도를 바꾸면 배경을 다시 지운다.
  useEffect(() => {
    if (!sourceImg || !rect || rect.w < 12 || rect.h < 12) { setCut(null); return; }
    const timer = window.setTimeout(() => { try { setCut(cutOutProduct(sourceImg, rect, tolerance)); } catch { setCut(null); } }, 120);
    return () => window.clearTimeout(timer);
  }, [sourceImg, rect, tolerance]);

  // 오려낸 결과 미리보기(체크무늬 위)
  useEffect(() => {
    const canvas = previewRef.current;
    if (!canvas || step !== "cut") return;
    const ctx = canvas.getContext("2d")!;
    const W = 300, H = 380;
    canvas.width = W; canvas.height = H;
    for (let y = 0; y < H; y += 12) for (let x = 0; x < W; x += 12) { ctx.fillStyle = ((x + y) / 12) % 2 ? "#e6e6e6" : "#fafafa"; ctx.fillRect(x, y, 12, 12); }
    if (!patch) return;
    const s = Math.min(W / patch.width, H / patch.height);
    ctx.drawImage(patch, (W - patch.width * s) / 2, (H - patch.height * s) / 2, patch.width * s, patch.height * s);
  }, [patch, step]);

  // 붙일 자리 화면
  const stageW = typeof window === "undefined" ? 640 : Math.min(720, Math.round(window.innerWidth * 0.9), Math.round(window.innerHeight * 0.66 * (targetImg ? targetImg.naturalWidth / targetImg.naturalHeight : 1)));
  const stageH = targetImg ? Math.round(stageW * targetImg.naturalHeight / targetImg.naturalWidth) : stageW;
  useEffect(() => {
    const canvas = stageRef.current;
    if (!canvas || step !== "place" || !targetImg) return;
    canvas.width = stageW; canvas.height = stageH;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(targetImg, 0, 0, stageW, stageH);
    if (patch) drawPatch(ctx, stageW, stageH, patch, place);
  }, [step, targetImg, patch, place, stageW, stageH]);

  function toNatural(event: { clientX: number; clientY: number }) {
    const img = srcWrapRef.current?.querySelector("img");
    if (!img || !sourceImg) return null;
    const r = img.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - r.left) / r.width)) * sourceImg.naturalWidth;
    const y = Math.max(0, Math.min(1, (event.clientY - r.top) / r.height)) * sourceImg.naturalHeight;
    return { x, y };
  }

  async function save() {
    if (!patch) return;
    setBusy("붙이는 중…");
    try { onSave(await renderComposite(targetUrl, patch, place)); } catch { setError("붙이지 못했습니다. 다시 눌러 주세요."); }
    setBusy("");
  }

  const selStyle = (() => {
    if (!rect || !sourceImg) return null;
    return { left: `${(rect.x / sourceImg.naturalWidth) * 100}%`, top: `${(rect.y / sourceImg.naturalHeight) * 100}%`, width: `${(rect.w / sourceImg.naturalWidth) * 100}%`, height: `${(rect.h / sourceImg.naturalHeight) * 100}%` };
  })();

  return createPortal(
    <div role="dialog" aria-label="상품 붙이기" onPointerDown={event => { downOnOverlay.current = event.target === event.currentTarget; }} onClick={event => { if (event.target === event.currentTarget && downOnOverlay.current) onClose(); }}
      style={{ position: "fixed", inset: 0, zIndex: 500, background: "rgba(20,20,20,.82)", display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
      <div style={box} onClick={event => event.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <strong style={{ fontSize: 15 }}>상품 붙이기 · {step === "pick" ? "1/3 가져올 사진 고르기" : step === "cut" ? "2/3 상품을 네모로 고르기" : "3/3 붙일 자리 맞추기"}</strong>
          <button type="button" style={btn} onClick={onClose}>닫기</button>
        </div>
        {error && <div style={{ color: "#b3261e", fontSize: 12, fontWeight: 700 }}>{error}</div>}
        {busy && <div style={{ fontSize: 12, color: "#5a544d" }}>{busy}</div>}

        {step === "pick" && (
          <>
            <div style={{ fontSize: 12, color: "#5a544d" }}>상품이 또렷하게 나온 사진을 누르세요. (제품 칸 · 보관한 AI 사진 · 위쪽 사진 목록)</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, maxWidth: 760 }}>
              {candidates.length === 0 && <span style={{ fontSize: 12 }}>가져올 사진이 없습니다.</span>}
              {candidates.map(candidate => (
                <button key={candidate.key} type="button" onClick={() => void choose(candidate)} style={{ width: 112, padding: 4, border: "1px solid #d8d3cc", borderRadius: 8, background: "#f4f1ec", cursor: "pointer", display: "grid", gap: 4 }} title={candidate.label}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={candidate.thumb} alt={candidate.label} style={{ width: "100%", height: 96, objectFit: "cover", borderRadius: 6 }} />
                  <span style={{ fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{candidate.label}</span>
                </button>
              ))}
            </div>
          </>
        )}

        {step === "cut" && sourceImg && (
          <>
            <div style={{ fontSize: 12, color: "#5a544d" }}>붙일 상품을 <b>끌어서 네모</b>로 감싸세요. 배경은 자동으로 지워집니다. 고리·체인까지 넣어도 됩니다(아래에서 덜어낼 수 있음).</div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
              <div ref={srcWrapRef} style={{ position: "relative", lineHeight: 0, cursor: "crosshair", touchAction: "none", userSelect: "none" }}
                onPointerDown={event => { const p = toNatural(event); if (!p) return; dragStart.current = p; event.currentTarget.setPointerCapture(event.pointerId); setRect({ x: p.x, y: p.y, w: 0, h: 0 }); }}
                onPointerMove={event => { const s = dragStart.current; const p = toNatural(event); if (!s || !p) return; setRect({ x: Math.min(s.x, p.x), y: Math.min(s.y, p.y), w: Math.abs(p.x - s.x), h: Math.abs(p.y - s.y) }); }}
                onPointerUp={() => { dragStart.current = null; }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={sourceUrl} alt="가져올 사진" draggable={false} style={{ maxWidth: "min(52vw, 560px)", maxHeight: "60vh", borderRadius: 8 }} />
                {selStyle && <div style={{ position: "absolute", ...selStyle, border: "2px solid #e0309a", background: "rgba(224,48,154,.12)", pointerEvents: "none" }} />}
              </div>
              <div style={{ display: "grid", gap: 8 }}>
                <canvas ref={previewRef} style={{ width: 300, height: 380, borderRadius: 8, border: "1px solid #d8d3cc" }} />
                <label style={rowLabel}>배경 지우기 강도<input type="range" min={0} max={100} value={tolerance} onChange={event => setTolerance(Number(event.target.value))} /><span>{tolerance}</span></label>
                <label style={rowLabel}>위쪽 덜어내기<input type="range" min={0} max={60} value={trimTop} onChange={event => setTrimTop(Number(event.target.value))} /><span>{trimTop}%</span></label>
                <label style={rowLabel}>아래쪽 덜어내기<input type="range" min={0} max={60} value={trimBottom} onChange={event => setTrimBottom(Number(event.target.value))} /><span>{trimBottom}%</span></label>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" style={btn} onClick={() => setStep("pick")}>다른 사진 고르기</button>
              <button type="button" style={btnMain} disabled={!patch} onClick={() => {
                if (!patch || !targetImg) return;
                // 기울어 찍힌 상품은 자동으로 똑바로 세운 상태에서 시작한다(회전 막대로 다시 맞출 수 있음).
                const tilt = Math.round(estimateTilt(patch) * 2) / 2;
                setPlace({ cx: 0.5, cy: 0.5, scale: 0.08, angle: -tilt, gain: 1 });
                setStep("place");
              }}>다음: 붙일 자리 맞추기</button>
            </div>
          </>
        )}

        {step === "place" && targetImg && patch && (
          <>
            <div style={{ fontSize: 12, color: "#5a544d" }}>상품을 <b>끌어서</b> 원래 상품 위에 올리고, 아래 막대로 <b>크기·회전·밝기</b>를 맞추세요. 마우스 휠로도 크기가 바뀝니다. 원래 상품이 삐져나오지 않게 완전히 덮어 주세요. 가져온 사진이 정면에 가까울수록 자연스럽습니다.</div>
            <canvas ref={stageRef} style={{ width: stageW, height: stageH, borderRadius: 8, cursor: "move", touchAction: "none", maxWidth: "100%" }}
              onPointerDown={event => { placeDrag.current = { x: event.clientX, y: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId); }}
              onPointerMove={event => { const s = placeDrag.current; if (!s) return; placeDrag.current = { x: event.clientX, y: event.clientY }; setPlace(current => ({ ...current, cx: current.cx + (event.clientX - s.x) / stageW, cy: current.cy + (event.clientY - s.y) / stageH })); }}
              onPointerUp={() => { placeDrag.current = null; }}
              onWheel={event => { setPlace(current => ({ ...current, scale: Math.max(0.01, Math.min(0.9, current.scale * (event.deltaY < 0 ? 1.04 : 1 / 1.04))) })); }} />
            <label style={rowLabel}>크기<input type="range" min={1} max={60} step={0.1} value={place.scale * 100} onChange={event => setPlace({ ...place, scale: Number(event.target.value) / 100 })} /><span>{(place.scale * 100).toFixed(1)}%</span></label>
            <label style={rowLabel}>회전<input type="range" min={-45} max={45} step={0.5} value={place.angle} onChange={event => setPlace({ ...place, angle: Number(event.target.value) })} /><span>{place.angle}°</span></label>
            <label style={rowLabel}>밝기<input type="range" min={60} max={140} value={Math.round(place.gain * 100)} onChange={event => setPlace({ ...place, gain: Number(event.target.value) / 100 })} /><span>{Math.round(place.gain * 100)}%</span></label>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" style={btn} onClick={() => setStep("cut")}>뒤로</button>
              <button type="button" style={btnMain} onClick={() => void save()}>붙이기 저장</button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
