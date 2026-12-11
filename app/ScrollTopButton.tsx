"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

const HOME_PATH = "/wms/work-center";
const GROUP_WIDTH = 92;

/** 화면 가운데 높이에서 오른쪽 끝부터 왼쪽으로 훑어, 본문(배경이 아닌 첫 요소)의 오른쪽 끝 x를 찾는다. */
function findContentRightEdge(self: HTMLElement | null): number | null {
  const vw = document.documentElement.clientWidth;
  const ys = [0.35, 0.55, 0.75].map(r => Math.round(window.innerHeight * r));
  let best: number | null = null;
  for (const y of ys) {
    for (let x = vw - 2; x > vw / 2; x -= 12) {
      const hit = document.elementFromPoint(x, y);
      if (!hit || hit === document.body || hit === document.documentElement) continue;
      if (self && self.contains(hit)) continue;
      let el: Element | null = hit;
      let skip = false;
      for (let depth = 0; el && depth < 6; depth += 1, el = el.parentElement) {
        if (el === document.body) break;
        const style = getComputedStyle(el);
        if (style.position === "fixed") { skip = true; break; }
      }
      if (skip) continue;
      // 화면 전체 폭을 덮는 바탕 틀은 본문이 아니다.
      let box: Element | null = hit;
      while (box && box !== document.body && box.getBoundingClientRect().width >= vw - 24) box = null;
      if (!box) continue;
      best = Math.max(best ?? 0, x);
      break;
    }
  }
  return best;
}

/**
 * 2026-12-11: 모든 화면 공통 '홈'·'맨 위로' 버튼(루트 layout에 한 번만 둔다).
 * - 넓은 화면: 본문 오른쪽 바로 옆 아래쪽에 붙어 따라다닌다(화면 끝에 있으면 안 보인다는 요청).
 *   본문 옆에 자리가 없거나 좁은 화면(모바일)은 화면 오른쪽 아래.
 * - '홈'은 항상 보이고 작업센터(/wms/work-center)로 간다. 작업센터 화면에서는 숨긴다.
 * - '맨 위로'는 약 한 화면(최소 400px) 이상 내려가면 보인다. 상품등록 첫 화면("/")은 저장 메뉴에 이미 있어 숨긴다.
 * - 화면 아래 고정 작업 바(data-bottom-bar)가 보이면 그 위로 비켜 선다.
 * - z-index는 팝업(1000 이상)보다 낮아 팝업이 열리면 팝업이 버튼을 가린다.
 */
export default function ScrollTopButton() {
  const pathname = usePathname();
  const router = useRouter();
  const groupRef = useRef<HTMLDivElement | null>(null);
  const [showTop, setShowTop] = useState(false);
  const [bottom, setBottom] = useState(0);
  const [left, setLeft] = useState<number | null>(null);
  const lastEdgeRef = useRef<{ edge: number; vw: number } | null>(null);

  useEffect(() => {
    lastEdgeRef.current = null;
    let frame = 0;
    const update = () => {
      frame = 0;
      setShowTop(window.scrollY > Math.max(400, window.innerHeight * 0.8));
      let lift = 0;
      document.querySelectorAll<HTMLElement>("[data-bottom-bar]").forEach(bar => {
        const rect = bar.getBoundingClientRect();
        if (rect.height > 0 && rect.top < window.innerHeight) lift = Math.max(lift, window.innerHeight - rect.top);
      });
      setBottom(lift);
      const vw = document.documentElement.clientWidth;
      if (vw <= 760) { setLeft(null); return; }
      // 화면 아래쪽처럼 본문이 안 보이는 순간에는 마지막으로 찾은 본문 위치를 그대로 쓴다.
      const found = findContentRightEdge(groupRef.current);
      if (found !== null) lastEdgeRef.current = { edge: found, vw };
      const edge = lastEdgeRef.current && lastEdgeRef.current.vw === vw ? lastEdgeRef.current.edge : null;
      const next = edge === null ? null : Math.round(edge + 14);
      setLeft(next !== null && next + GROUP_WIDTH <= vw - 6 ? next : null);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    const timer = window.setTimeout(schedule, 800);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.clearTimeout(timer);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [pathname]);

  const showHome = pathname !== HOME_PATH;
  const topVisible = showTop && pathname !== "/";
  if (!showHome && !topVisible) return null;
  const style: React.CSSProperties = {};
  if (left !== null) { style.left = left; style.right = "auto"; }
  if (bottom > 0) style.bottom = `calc(${Math.round(bottom)}px + 12px)`;
  return (
    <div ref={groupRef} className="floatingNavGroup" style={style} aria-label="화면 이동">
      {showHome && (
        <button type="button" className="softBeigeButton" onClick={() => router.push(HOME_PATH)} title="작업센터 홈으로 갑니다">🏠 홈</button>
      )}
      {topVisible && (
        <button type="button" className="softBeigeButton" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} title="화면 맨 위로 부드럽게 올라갑니다">▲ 맨 위로</button>
      )}
    </div>
  );
}
