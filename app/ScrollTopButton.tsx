"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * 2026-12-11: 모든 화면 공통 '맨 위로' 버튼(루트 layout에 한 번만 둔다).
 * - 약 한 화면 높이(최소 400px) 이상 내려가면 오른쪽 아래에 나타나고, 누르면 부드럽게 맨 위로 올라간다.
 * - 화면 아래에 고정된 작업 바(data-bottom-bar 표시가 있는 요소)가 보이면 그 위로 비켜 선다.
 * - 상품등록 첫 화면("/")은 오른쪽 저장 메뉴에 이미 '맨 위로'가 있어 중복으로 띄우지 않는다.
 * - z-index는 팝업(1000 이상)보다 낮게 두어, 사진 크게 보기 등 팝업이 열리면 팝업이 버튼을 가린다.
 */
export default function ScrollTopButton() {
  const pathname = usePathname();
  const [visible, setVisible] = useState(false);
  const [bottom, setBottom] = useState(0);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const threshold = Math.max(400, window.innerHeight * 0.8);
      setVisible(window.scrollY > threshold);
      let lift = 0;
      document.querySelectorAll<HTMLElement>("[data-bottom-bar]").forEach(bar => {
        const rect = bar.getBoundingClientRect();
        if (rect.height > 0 && rect.top < window.innerHeight) lift = Math.max(lift, window.innerHeight - rect.top);
      });
      setBottom(lift);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [pathname]);

  if (pathname === "/" || !visible) return null;
  return (
    <button
      type="button"
      className="softBeigeButton scrollTopFab"
      style={bottom > 0 ? { bottom: `calc(${Math.round(bottom)}px + 12px)` } : undefined}
      onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
      title="화면 맨 위로 부드럽게 올라갑니다"
      aria-label="화면 맨 위로"
    >
      ▲ 맨 위로
    </button>
  );
}
