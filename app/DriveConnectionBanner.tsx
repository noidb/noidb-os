"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { wmsColors } from "@/lib/wms/ui-tokens";

/**
 * 2026-12-03: 구글 드라이브 연결이 끊기면(만료·취소·미연결) 사이트 맨 위에 안내 줄과 '다시 연결' 버튼을 띄운다.
 * 파일 만드는 버튼을 누른 뒤에야 다운로드로 빠지는 일을 막는다. 화면을 열 때, 탭으로 돌아올 때, 그리고 10분마다 확인한다.
 * 확인이 안 되는 상황(인터넷 끊김 등)에서는 아무것도 띄우지 않는다.
 */
const RECHECK_MS = 10 * 60 * 1000;
const MIN_GAP_MS = 60 * 1000;

type Problem = "expired" | "notConnected" | null;

export default function DriveConnectionBanner() {
  const pathname = usePathname();
  const [problem, setProblem] = useState<Problem>(null);
  const lastChecked = useRef(0);
  const hidden = pathname?.startsWith("/login");

  useEffect(() => {
    if (hidden) return;
    let cancelled = false;
    async function check(force = false) {
      const now = Date.now();
      if (!force && now - lastChecked.current < MIN_GAP_MS) return;
      lastChecked.current = now;
      try {
        const response = await fetch("/api/auth/google-drive/status?light=1", { cache: "no-store" });
        if (!response.ok) return;
        const data = await response.json() as { configured?: boolean; connected?: boolean; expired?: boolean };
        if (cancelled || !data.configured) return;
        setProblem(data.expired ? "expired" : data.connected ? null : "notConnected");
      } catch {
        // 확인하지 못했으면 기존 표시를 그대로 둔다.
      }
    }
    void check(true);
    const timer = window.setInterval(() => void check(true), RECHECK_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [hidden]);

  if (hidden || !problem) return null;
  return (
    <div role="alert" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, padding: "10px 16px", background: wmsColors.warnSoft, color: wmsColors.warnText, borderBottom: `1px solid ${wmsColors.warnSoftBorder}`, fontWeight: 700, lineHeight: 1.5 }}>
      <span>{problem === "expired" ? "구글 드라이브 연결이 끊겼습니다. 이대로 파일을 만들면 G드라이브에 저장되지 않고 컴퓨터로 내려받아져요." : "구글 드라이브가 연결되어 있지 않습니다. 연결해야 파일이 G드라이브에 바로 저장돼요."}</span>
      <a className="softSageButton" href="/api/auth/google-drive/start" target="_blank" rel="noopener noreferrer" style={{ textDecoration: "none" }}>다시 연결</a>
      <span style={{ fontWeight: 500 }}>연결을 마친 뒤 이 줄은 몇 분 안에 저절로 사라집니다. (사라지지 않으면 화면을 새로고침하세요)</span>
    </div>
  );
}
