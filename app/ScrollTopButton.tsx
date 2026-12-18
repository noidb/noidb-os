"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { openProblemReport } from "./ProblemReportButton";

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
 * - 화면 세로 가운데 높이에서 따라다닌다(사용자 요청: 아래쪽은 잘 안 보임). 홈이 위, 맨 위로가 아래.
 * - 넓은 화면: 본문 오른쪽 바로 옆. 본문 옆에 자리가 없거나 좁은 화면(모바일)은 화면 오른쪽 가장자리.
 * - '홈'은 항상 보이고 작업센터(/wms/work-center)로 간다. 작업센터 화면에서는 숨긴다.
 * - '맨 위로'는 약 한 화면(최소 400px) 이상 내려가면 보인다.
 * - z-index는 팝업(1000 이상)보다 낮아 팝업이 열리면 팝업이 버튼을 가린다.
 */
export default function ScrollTopButton() {
  const pathname = usePathname();
  const router = useRouter();
  const groupRef = useRef<HTMLDivElement | null>(null);
  const [showTop, setShowTop] = useState(false);
  const [left, setLeft] = useState<number | null>(null);
  const lastEdgeRef = useRef<{ edge: number; vw: number } | null>(null);

  useEffect(() => {
    lastEdgeRef.current = null;
    let frame = 0;
    const update = () => {
      frame = 0;
      setShowTop(window.scrollY > Math.max(400, window.innerHeight * 0.8));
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

  // 상품등록 첫 화면("/")은 오른쪽 저장 메뉴(floatingSaveBar) 맨 위에 홈·맨 위로가 이미 있어 이 그룹을 띄우지 않는다.
  if (pathname === "/") return null;
  const showHome = pathname !== HOME_PATH;
  const topVisible = showTop;
  const style: React.CSSProperties = {};
  if (left !== null) { style.left = left; style.right = "auto"; }
  return (
    <div ref={groupRef} className="floatingNavGroup" style={style} aria-label="화면 이동">
      {showHome && (
        <button type="button" className="softBeigeButton" onClick={() => router.push(HOME_PATH)} title="작업센터 홈으로 갑니다">🏠 홈</button>
      )}
      {topVisible && (
        <button type="button" className="softBeigeButton" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })} title="화면 맨 위로 부드럽게 올라갑니다">▲ 맨 위로</button>
      )}
      {/* 2026-12-18 '문제 신고'는 항상 이 줄 맨 아래(작업센터에서도 보임). */}
      <button type="button" className="softApricotButton" data-problem-report-ui="" onClick={openProblemReport} title="지금 화면과 최근 오류를 신고함에 저장합니다">🚨 문제 신고</button>
    </div>
  );
}
