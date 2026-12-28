"use client";

import { useEffect, useRef } from "react";

/**
 * 2026-12-29 사진 칸 확대: 칸을 누른 뒤 휠로 확대·축소, 끌어서 위치 이동.
 * 확대했으면 칸에 보이는 부분만 맡긴다(cropRegion).
 */
export type View = { zoom: number; x: number; y: number };
export const FULL_VIEW: View = { zoom: 1, x: 0, y: 0 };
type Size = { width: number; height: number };
/** 원본에서 잘라 쓸 부분(0~1 비율). */
export type Region = { left: number; top: number; width: number; height: number };

/** zoom 1일 때 사진이 칸에서 차지하는 비율(object-fit: contain). */
function fitted(image: Size, box: Size) {
  const scale = Math.min(box.width / image.width, box.height / image.height);
  return { w: (image.width * scale) / box.width, h: (image.height * scale) / box.height };
}

function clamp(view: View, image: Size, box: Size): View {
  const zoom = Math.min(8, Math.max(1, view.zoom));
  const fit = fitted(image, box);
  const maxX = Math.max(0, (fit.w * zoom - 1) / 2);
  const maxY = Math.max(0, (fit.h * zoom - 1) / 2);
  return { zoom, x: Math.min(maxX, Math.max(-maxX, view.x)), y: Math.min(maxY, Math.max(-maxY, view.y)) };
}

export function cropRegion(view: View, image: Size, box: Size): Region | undefined {
  if (view.zoom <= 1 || !box.width || !box.height) return undefined;
  const fit = fitted(image, box);
  const w = fit.w * view.zoom, h = fit.h * view.zoom;
  const left = 0.5 + view.x - w / 2, top = 0.5 + view.y - h / 2;
  const x0 = Math.max(0, -left / w), y0 = Math.max(0, -top / h);
  const x1 = Math.min(1, (1 - left) / w), y1 = Math.min(1, (1 - top) / h);
  return { left: x0, top: y0, width: x1 - x0, height: y1 - y0 };
}

export default function ZoomPhoto({ src, alt, image, view, active, onChange }: { src: string; alt: string; image: Size; view: View; active: boolean; onChange: (next: View) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const state = useRef({ view, image, active, onChange });
  state.current = { view, image, active, onChange };
  const drag = useRef<{ x: number; y: number; view: View } | null>(null);

  /** factor만큼 확대. (cx, cy)는 칸 가운데 기준 위치(비율)이고 그 점은 제자리에 둔다. */
  const zoomBy = (factor: number, cx = 0, cy = 0) => {
    const box = ref.current!.getBoundingClientRect();
    const { view: now, image: size, onChange: change } = state.current;
    const zoom = Math.min(8, Math.max(1, now.zoom * factor));
    const ratio = zoom / now.zoom;
    const next = clamp({ zoom, x: cx - (cx - now.x) * ratio, y: cy - (cy - now.y) * ratio }, size, box);
    state.current.view = next;
    change(next);
  };

  useEffect(() => {
    const element = ref.current!;
    // 화면 스크롤을 막아야 해서 passive: false로 직접 건다. 칸을 누르기 전에는 평소처럼 스크롤된다.
    const onWheel = (event: WheelEvent) => {
      if (!state.current.active) return;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      zoomBy(event.deltaY < 0 ? 1.15 : 1 / 1.15, (event.clientX - box.left) / box.width - 0.5, (event.clientY - box.top) / box.height - 0.5);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const button = { minWidth: 34, height: 30, minHeight: 0, borderRadius: 8, border: "1px solid #cfc0b0", background: "#fff", cursor: "pointer", fontSize: 13, fontWeight: 800, padding: "0 8px" } as const;
  return <div ref={ref} style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden", touchAction: active ? "none" : "auto", cursor: view.zoom > 1 ? "grab" : "pointer" }}
    onPointerDown={event => { if (!active || view.zoom <= 1 || event.target instanceof HTMLButtonElement) return; drag.current = { x: event.clientX, y: event.clientY, view }; event.currentTarget.setPointerCapture(event.pointerId); }}
    onPointerMove={event => {
      if (!drag.current) return;
      const box = event.currentTarget.getBoundingClientRect();
      onChange(clamp({ zoom: drag.current.view.zoom, x: drag.current.view.x + (event.clientX - drag.current.x) / box.width, y: drag.current.view.y + (event.clientY - drag.current.y) / box.height }, image, box));
    }}
    onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
    <img src={src} alt={alt} draggable={false} style={{ display: "block", width: "100%", height: "100%", objectFit: "contain", transform: `translate(${view.x * 100}%, ${view.y * 100}%) scale(${view.zoom})` }} />
    {active && <div style={{ position: "absolute", left: 0, right: 0, bottom: 4, display: "flex", justifyContent: "center", gap: 4 }}>
      <button type="button" aria-label={`${alt} 축소`} style={button} onClick={() => zoomBy(1 / 1.3)}>－</button>
      <button type="button" aria-label={`${alt} 확대`} style={button} onClick={() => zoomBy(1.3)}>＋</button>
      {view.zoom > 1 && <button type="button" style={button} onClick={() => onChange(FULL_VIEW)}>원래대로</button>}
    </div>}
  </div>;
}
