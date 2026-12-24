"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadImageElement, warpQuad, type Pt } from "@/lib/product-patch";

export type PatchCandidate = { key: string; label: string; thumb: string; load: () => Promise<string | null> };

const box: React.CSSProperties = { background: "#fffdf9", borderRadius: 12, padding: 14, maxWidth: "96vw", maxHeight: "96vh", overflow: "auto", display: "grid", gap: 10 };
const btn: React.CSSProperties = { height: 34, padding: "0 14px", border: "1px solid #d8d3cc", borderRadius: 8, background: "#e9ddcf", fontWeight: 700, cursor: "pointer" };
const btnMain: React.CSSProperties = { ...btn, background: "#252525", color: "#fff", borderColor: "#252525" };
const rowLabel: React.CSSProperties = { display: "grid", gridTemplateColumns: "150px minmax(160px, 1fr) 48px", alignItems: "center", gap: 8, fontSize: 12, fontWeight: 700 };
const CORNERS = ["① 왼쪽 위", "② 오른쪽 위", "③ 오른쪽 아래", "④ 왼쪽 아래"];

type Overlay = { canvas: HTMLCanvasElement; x: number; y: number; alpha: number } | null;

/** 사진을 크게 보며 네 모서리를 찍는 화면: 휠 확대, 끌어 이동(빈 곳), 점은 끌어서 미세 조정, 찍는 위치는 오른쪽 위 돋보기로 확인. */
function PointPicker({ image, points, onChange, overlay }: { image: HTMLImageElement; points: Pt[]; onChange: (points: Pt[]) => void; overlay?: Overlay }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const loupeRef = useRef<HTMLCanvasElement>(null);
  const VW = typeof window === "undefined" ? 800 : Math.min(860, Math.round(window.innerWidth * 0.9));
  const VH = typeof window === "undefined" ? 520 : Math.min(560, Math.round(window.innerHeight * 0.56));
  const fit = Math.min(VW / image.naturalWidth, VH / image.naturalHeight);
  const [view, setView] = useState({ s: fit, ox: (VW - image.naturalWidth * fit) / 2, oy: (VH - image.naturalHeight * fit) / 2 });
  const viewRef = useRef(view); viewRef.current = view;
  const [hover, setHover] = useState<Pt | null>(null);
  const dragIdx = useRef(-1);
  const pan = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(null);

  const toImage = useCallback((cx: number, cy: number): Pt => ({ x: (cx - viewRef.current.ox) / viewRef.current.s, y: (cy - viewRef.current.oy) / viewRef.current.s }), []);
  const local = (event: { clientX: number; clientY: number }) => { const r = canvasRef.current!.getBoundingClientRect(); return { x: event.clientX - r.left, y: event.clientY - r.top }; };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const r = canvas.getBoundingClientRect();
      const cx = event.clientX - r.left, cy = event.clientY - r.top;
      const v = viewRef.current;
      const s = Math.max(fit * 0.5, Math.min(fit * 40, v.s * (event.deltaY < 0 ? 1.2 : 1 / 1.2)));
      const k = s / v.s;
      setView({ s, ox: cx - (cx - v.ox) * k, oy: cy - (cy - v.oy) * k });
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [fit]);

  const paint = (ctx: CanvasRenderingContext2D, s: number, ox: number, oy: number, w: number, h: number, withPoints: boolean) => {
    ctx.fillStyle = "#222"; ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, ox, oy, image.naturalWidth * s, image.naturalHeight * s);
    if (overlay) {
      ctx.save(); ctx.globalAlpha = overlay.alpha;
      ctx.drawImage(overlay.canvas, ox + overlay.x * s, oy + overlay.y * s, overlay.canvas.width * s, overlay.canvas.height * s);
      ctx.restore();
    }
    if (!withPoints) return;
    if (points.length > 1) {
      ctx.strokeStyle = "rgba(224,48,154,.9)"; ctx.lineWidth = 1.5; ctx.beginPath();
      points.forEach((p, i) => { const x = ox + p.x * s, y = oy + p.y * s; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
      if (points.length === 4) ctx.closePath();
      ctx.stroke();
    }
    points.forEach((p, i) => {
      const x = ox + p.x * s, y = oy + p.y * s;
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = "#e0309a"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = "#e0309a"; ctx.font = "bold 12px sans-serif"; ctx.fillText(String(i + 1), x + 10, y - 8);
    });
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = VW; canvas.height = VH;
    paint(canvas.getContext("2d")!, view.s, view.ox, view.oy, VW, VH, true);
    const loupe = loupeRef.current;
    if (loupe && hover) {
      const L = 150, z = 6;
      loupe.width = L; loupe.height = L;
      const lctx = loupe.getContext("2d")!;
      paint(lctx, z, L / 2 - hover.x * z, L / 2 - hover.y * z, L, L, false);
      lctx.strokeStyle = "rgba(224,48,154,.95)"; lctx.lineWidth = 1;
      lctx.beginPath(); lctx.moveTo(L / 2, 0); lctx.lineTo(L / 2, L); lctx.moveTo(0, L / 2); lctx.lineTo(L, L / 2); lctx.stroke();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, points, overlay, view, hover, VW, VH]);

  const hit = (cx: number, cy: number) => {
    const v = viewRef.current;
    return points.findIndex(p => Math.hypot(v.ox + p.x * v.s - cx, v.oy + p.y * v.s - cy) <= 12);
  };

  return (
    <div style={{ position: "relative", width: VW, height: VH, maxWidth: "100%", lineHeight: 0 }}>
      <canvas ref={canvasRef} style={{ width: VW, height: VH, borderRadius: 8, cursor: "crosshair", touchAction: "none", display: "block" }}
        onPointerDown={event => {
          const { x, y } = local(event);
          event.currentTarget.setPointerCapture(event.pointerId);
          const idx = hit(x, y);
          if (idx >= 0) { dragIdx.current = idx; return; }
          pan.current = { x, y, ox: viewRef.current.ox, oy: viewRef.current.oy, moved: false };
        }}
        onPointerMove={event => {
          const { x, y } = local(event);
          const p = toImage(x, y);
          if (dragIdx.current >= 0) {
            const next = points.slice(); next[dragIdx.current] = p; onChange(next); setHover(p); return;
          }
          if (pan.current) {
            const dx = x - pan.current.x, dy = y - pan.current.y;
            if (Math.abs(dx) + Math.abs(dy) > 4) pan.current.moved = true;
            if (pan.current.moved) setView(v => ({ ...v, ox: pan.current!.ox + dx, oy: pan.current!.oy + dy }));
          }
          setHover(p);
        }}
        onPointerUp={event => {
          const { x, y } = local(event);
          if (dragIdx.current >= 0) { dragIdx.current = -1; return; }
          const st = pan.current; pan.current = null;
          if (st && !st.moved && points.length < 4) onChange([...points, toImage(x, y)]);
        }}
        onPointerLeave={() => { if (dragIdx.current < 0 && !pan.current) setHover(null); }} />
      {hover && <canvas ref={loupeRef} style={{ position: "absolute", top: 8, right: 8, width: 150, height: 150, borderRadius: 8, border: "2px solid #fff", boxShadow: "0 2px 8px rgba(0,0,0,.4)", pointerEvents: "none" }} />}
      <div style={{ position: "absolute", left: 8, bottom: 8, display: "flex", gap: 6, lineHeight: 1 }}>
        <button type="button" style={{ ...btn, height: 28, padding: "0 10px", fontSize: 12 }} onClick={() => setView({ s: fit, ox: (VW - image.naturalWidth * fit) / 2, oy: (VH - image.naturalHeight * fit) / 2 })}>전체 보기</button>
        <button type="button" style={{ ...btn, height: 28, padding: "0 10px", fontSize: 12 }} disabled={!points.length} onClick={() => onChange(points.slice(0, -1))}>점 하나 취소</button>
        <button type="button" style={{ ...btn, height: 28, padding: "0 10px", fontSize: 12 }} disabled={!points.length} onClick={() => onChange([])}>점 모두 지우기</button>
      </div>
    </div>
  );
}

/**
 * 2026-12-24 상품 붙이기(네 모서리 방식, AI 비용 0원):
 * ① 가져올 사진 고르기 → ② 가져올 사진에서 상품 네 모서리 찍기 → ③ 착용컷에서 원래 상품 네 모서리 찍기(원근에 맞춰 자동 변형, 겹쳐 보기) → 저장.
 */
export default function ProductPatchModal({ targetUrl, candidates, onSave, onClose }: { targetUrl: string; candidates: PatchCandidate[]; onSave: (dataUrl: string) => void; onClose: () => void }) {
  const [step, setStep] = useState<"pick" | "src" | "dst">("pick");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [sourceImg, setSourceImg] = useState<HTMLImageElement | null>(null);
  const [targetImg, setTargetImg] = useState<HTMLImageElement | null>(null);
  const [srcPts, setSrcPts] = useState<Pt[]>([]);
  const [dstPts, setDstPts] = useState<Pt[]>([]);
  const [gain, setGain] = useState(100);
  const [alpha, setAlpha] = useState(100);
  const downOnOverlay = useRef(false);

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
      setSourceImg(await loadImageElement(url)); setSrcPts([]); setStep("src");
    } catch (e) { setError(e instanceof Error ? e.message : "사진을 읽지 못했습니다."); }
    setBusy("");
  }

  const warped = useMemo(() => {
    if (!sourceImg || srcPts.length !== 4 || dstPts.length !== 4) return null;
    try { return warpQuad(sourceImg, srcPts, dstPts, gain / 100); } catch { return null; }
  }, [sourceImg, srcPts, dstPts, gain]);

  function save() {
    if (!targetImg || !warped) return;
    const canvas = document.createElement("canvas");
    canvas.width = targetImg.naturalWidth; canvas.height = targetImg.naturalHeight;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(targetImg, 0, 0);
    ctx.drawImage(warped.canvas, warped.x, warped.y);
    onSave(canvas.toDataURL("image/jpeg", 0.95));
  }

  const nextLabel = (list: Pt[]) => (list.length < 4 ? `다음에 찍을 곳: ${CORNERS[list.length]}` : "네 점을 모두 찍었습니다. 점을 끌어서 미세하게 맞출 수 있습니다.");

  return createPortal(
    <div role="dialog" aria-label="상품 붙이기" onPointerDown={event => { downOnOverlay.current = event.target === event.currentTarget; }} onClick={event => { if (event.target === event.currentTarget && downOnOverlay.current) onClose(); }}
      style={{ position: "fixed", inset: 0, zIndex: 500, background: "rgba(20,20,20,.82)", display: "flex", alignItems: "center", justifyContent: "center", padding: 8 }}>
      <div style={box} onClick={event => event.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <strong style={{ fontSize: 15 }}>상품 붙이기 · {step === "pick" ? "1/3 가져올 사진 고르기" : step === "src" ? "2/3 가져올 사진에서 상품 네 모서리 찍기" : "3/3 착용컷에서 원래 상품 네 모서리 찍기"}</strong>
          <button type="button" style={btn} onClick={onClose}>닫기</button>
        </div>
        {error && <div style={{ color: "#b3261e", fontSize: 12, fontWeight: 700 }}>{error}</div>}
        {busy && <div style={{ fontSize: 12, color: "#5a544d" }}>{busy}</div>}

        {step === "pick" && (
          <>
            <div style={{ fontSize: 12, color: "#5a544d" }}>상품이 또렷하게 나온 사진을 누르세요. (제품 칸 · 보관한 AI 사진 · 위쪽 사진 목록) 정면에 가까울수록 자연스럽습니다.</div>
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

        {step === "src" && sourceImg && (
          <>
            <div style={{ fontSize: 12, color: "#5a544d" }}><b>{nextLabel(srcPts)}</b> · 상품을 똑바로 세웠을 때의 방향 기준, 상품 본체(테두리 포함)의 바깥 모서리를 순서대로 누르세요. 휠로 확대, 빈 곳을 끌면 이동, 점은 끌어서 옮길 수 있습니다.</div>
            <PointPicker image={sourceImg} points={srcPts} onChange={setSrcPts} />
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" style={btn} onClick={() => setStep("pick")}>다른 사진 고르기</button>
              <button type="button" style={btnMain} disabled={srcPts.length !== 4} onClick={() => setStep("dst")}>다음: 착용컷에서 맞추기</button>
            </div>
          </>
        )}

        {step === "dst" && targetImg && (
          <>
            <div style={{ fontSize: 12, color: "#5a544d" }}><b>{nextLabel(dstPts)}</b> · 같은 순서로 착용컷의 원래 상품 모서리를 누르세요. 네 점을 찍으면 가져온 상품이 자동으로 맞춰 겹쳐 보입니다. 확대해서 점을 끌어 정밀하게 맞추세요.</div>
            <PointPicker image={targetImg} points={dstPts} onChange={setDstPts} overlay={warped ? { canvas: warped.canvas, x: warped.x, y: warped.y, alpha: alpha / 100 } : null} />
            <label style={rowLabel}>겹쳐 보기(원래 상품이 비침)<input type="range" min={0} max={100} value={alpha} onChange={event => setAlpha(Number(event.target.value))} /><span>{alpha}%</span></label>
            <label style={rowLabel}>붙이는 상품 밝기<input type="range" min={60} max={140} value={gain} onChange={event => setGain(Number(event.target.value))} /><span>{gain}%</span></label>
            <div style={{ fontSize: 11, color: "#77716a" }}>네모 밖(고리·체인 등)은 착용컷 그대로 남습니다. 저장하면 겹쳐 보기와 상관없이 100%로 붙습니다.</div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" style={btn} onClick={() => setStep("src")}>뒤로(가져온 점 고치기)</button>
              <button type="button" style={btnMain} disabled={!warped} onClick={save}>붙이기 저장</button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
