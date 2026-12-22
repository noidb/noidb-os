"use client";

import { useEffect, useRef, useState } from "react";

/**
 * 2026-12-22: 오래 열어 둔 화면이 옛 버전이라 고친 기능이 안 보이는 일을 막는다.
 * 화면을 열 때의 버전을 기억해 두었다가, 3분마다·탭으로 돌아올 때 서버 버전과 비교해 다르면 맨 위에 안내 줄을 띄운다.
 * 저절로 새로고침하지 않는다(AI 편집 중에 끊기지 않게). 버전을 알 수 없으면(개발 서버 등) 아무것도 띄우지 않는다.
 */
const RECHECK_MS = 3 * 60 * 1000;
const MIN_GAP_MS = 30 * 1000;

export default function NewVersionBanner() {
  const [stale, setStale] = useState(false);
  const first = useRef("");
  const lastChecked = useRef(0);

  useEffect(() => {
    let cancelled = false;
    async function check() {
      const now = Date.now();
      if (now - lastChecked.current < MIN_GAP_MS) return;
      lastChecked.current = now;
      try {
        const response = await fetch("/api/app-version", { cache: "no-store" });
        if (!response.ok) return;
        const data = await response.json() as { version?: string };
        const version = data.version || "";
        if (cancelled || !version) return;
        if (!first.current) first.current = version;
        else if (first.current !== version) setStale(true);
      } catch {
        // 확인하지 못했으면 아무것도 바꾸지 않는다.
      }
    }
    void check();
    const timer = setInterval(() => void check(), RECHECK_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { cancelled = true; clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, []);

  if (!stale) return null;
  return (
    <div role="status" style={{ position: "sticky", top: 0, zIndex: 2000, display: "flex", alignItems: "center", justifyContent: "center", gap: 12, flexWrap: "wrap", padding: "8px 14px", background: "#252525", color: "#fff", fontSize: 14, fontWeight: 700 }}>
      <span>새 버전이 나왔습니다. AI 편집 등 진행 중인 작업이 끝난 뒤에 눌러 주세요.</span>
      <button type="button" onClick={() => window.location.reload()}
        style={{ border: 0, borderRadius: 8, background: "#e3ede6", color: "#252525", fontWeight: 800, padding: "6px 14px", cursor: "pointer" }}>지금 새로고침</button>
    </div>
  );
}
