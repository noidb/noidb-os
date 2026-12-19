"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/**
 * 2026-12-18: 모든 화면 공통 '문제 신고' 버튼(루트 layout에 한 번만 둔다).
 * - 누르면 지금 보이는 화면을 캡처하고, 화면 주소·최근 오류 문구(콘솔 오류·실패한 요청)·시각을 담아 신고함에 저장한다. 메모는 선택.
 * - 처리 안 된 오류(화면이 멈추는 종류: window error / unhandledrejection)가 저절로 나면 같은 기록을 자동으로 저장한다.
 *   같은 화면·같은 문구는 30분에 한 번, 한 탭에서 최대 5건까지만(같은 오류가 반복돼 신고함이 가득 차지 않게).
 * - 위치(2026-12-18 사용자 요청 변경): 왼쪽 아래 구석은 찾기 어려워, 오른쪽 버튼 줄 맨 아래로 옮겼다.
 *   일반 화면은 ScrollTopButton의 '홈·맨 위로' 아래, 상품등록("/")은 저장 메뉴(floatingSaveBar) 맨 아래.
 *   이 컴포넌트는 신고 창·자동 기록만 맡고, 버튼은 openProblemReport()를 부른다.
 * - 신고함: /wms/problem-reports, API: /api/wms/problem-reports
 */

type LoggedError = { at: string; type: string; text: string };
const API = "/api/wms/problem-reports";
const OPEN_EVENT = "noidb:problem-report";

/** 오른쪽 버튼 줄(홈·맨 위로 아래, "/"는 저장 메뉴 맨 아래)의 '문제 신고' 버튼이 부른다. */
export function openProblemReport() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}
const MAX_LOG = 30;
const log: LoggedError[] = [];
let installed = false;
let autoHandler: ((entry: LoggedError) => void) | null = null;

function push(type: string, text: string) {
  const entry = { at: new Date().toISOString(), type, text: text.slice(0, 2000) };
  log.push(entry);
  if (log.length > MAX_LOG) log.splice(0, log.length - MAX_LOG);
  return entry;
}

function describe(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}${value.stack ? `\n${value.stack.split("\n").slice(1, 4).join("\n")}` : ""}`;
  if (typeof value === "string") return value;
  try { return JSON.stringify(value).slice(0, 500); } catch { return String(value); }
}

// 오류로 보지 않을 흔한 잡음(브라우저·확장 프로그램이 내는 것).
const NOISE = /ResizeObserver loop|^Script error\.?$|chrome-extension:\/\/|moz-extension:\/\/|AbortError|The user aborted|signal is aborted/i;

function installCollectors() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const originalError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    try {
      const text = args.map(describe).join(" ");
      if (!NOISE.test(text)) push("콘솔 오류", text);
    } catch { /* 기록 실패는 무시 */ }
    originalError(...args);
  };
  window.addEventListener("error", event => {
    // 이미지 등 리소스 로드 실패는 error 이벤트가 window로 오지 않는다(캡처 단계 아님). 스크립트 오류만 온다.
    const where = event.filename ? ` (${event.filename.replace(location.origin, "")}:${event.lineno})` : "";
    const text = `${event.message || describe(event.error)}${where}`;
    if (NOISE.test(text)) return;
    const entry = push("처리 안 된 오류", event.error instanceof Error ? `${describe(event.error)}${where}` : text);
    autoHandler?.(entry);
  });
  window.addEventListener("unhandledrejection", event => {
    const text = describe(event.reason);
    if (NOISE.test(text)) return;
    const entry = push("처리 안 된 오류", text);
    autoHandler?.(entry);
  });
  const originalFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || (typeof input === "object" && "method" in input ? input.method : "GET") || "GET").toUpperCase();
    const short = url.replace(location.origin, "").split("?")[0].slice(0, 200);
    const skip = short.startsWith(API);
    try {
      const response = await originalFetch(input, init);
      if (!response.ok && !skip) {
        let detail = "";
        try { detail = (await response.clone().text()).replace(/\s+/g, " ").trim().slice(0, 300); } catch { /* 본문 못 읽음 */ }
        if (detail.startsWith("<")) detail = ""; // 오류 화면 HTML은 문구가 아니라 뺀다.
        push("실패한 요청", `${method} ${short} → ${response.status}${detail ? ` ${detail}` : ""}`);
      }
      return response;
    } catch (error) {
      if (!skip && !NOISE.test(describe(error))) push("실패한 요청", `${method} ${short} → 연결 실패 (${describe(error).split("\n")[0]})`);
      throw error;
    }
  };
}

function pageBackground() {
  for (const el of [document.body, document.documentElement]) {
    const color = getComputedStyle(el).backgroundColor;
    if (color && color !== "transparent" && !/rgba\(\s*0,\s*0,\s*0,\s*0\s*\)/.test(color)) return color;
  }
  return "#ffffff";
}

/**
 * 지금 보이는 화면만 JPEG로 찍는다. 실패하면 null(신고는 캡처 없이 저장).
 * 2026-12-19: 실패 이유를 오류 기록('캡처 실패')에 남기고, 큰 화면(예 2560px)은 크기를 줄이고 사진을 빼서 최대 3번까지 다시 시도한다.
 */
async function captureScreen(): Promise<string | null> {
  const reasons: string[] = [];
  try {
    const { toJpeg } = await import("html-to-image");
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const sx = window.scrollX;
    const sy = window.scrollY;
    const blank = "data:image/gif;base64,R0lGODlhAQABAIAAAMzMzAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==";
    const run = (quality: number, ratio: number, noMedia: boolean) => toJpeg(document.body, {
      width: vw,
      height: vh,
      quality,
      pixelRatio: ratio,
      backgroundColor: pageBackground(),
      skipFonts: true,
      imagePlaceholder: blank,
      style: { transform: `translate(${-sx}px, ${-sy}px)`, transformOrigin: "top left", margin: "0" },
      filter: node => {
        if (!(node instanceof HTMLElement)) return true;
        if (node.dataset.problemReportUi !== undefined) return false;
        // 화면 밖 사진은 빼서 빨리 찍는다(사진이 많은 화면에서 느려지지 않게). 재시도 때는 사진·영상을 모두 뺀다.
        if (node instanceof HTMLImageElement || node instanceof HTMLCanvasElement || node instanceof HTMLVideoElement) {
          if (noMedia) return false;
          const rect = node.getBoundingClientRect();
          if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) return false;
        }
        return true;
      },
    });
    const withTimeout = (promise: Promise<string>, ms: number) => Promise.race([promise, new Promise<null>(resolve => setTimeout(() => resolve(null), ms))]);
    const attempts: Array<[number, number, boolean, number]> = [
      [0.7, Math.min(window.devicePixelRatio || 1, 1.25), false, 12000],
      [0.5, 0.5, true, 10000],
      [0.4, 0.3, true, 10000],
    ];
    for (let i = 0; i < attempts.length; i += 1) {
      const [quality, ratio, noMedia, ms] = attempts[i];
      try {
        let shot = await withTimeout(run(quality, ratio, noMedia), ms);
        if (shot && shot.length > 3_500_000 && i === 0) shot = await withTimeout(run(0.5, 0.8, false), ms);
        if (!shot) { reasons.push(`${i + 1}번째: ${ms / 1000}초 안에 못 끝남`); continue; }
        if (shot.length > 3_900_000) { reasons.push(`${i + 1}번째: 용량 초과(${Math.round(shot.length / 1000)}KB)`); continue; }
        if (reasons.length) push("캡처 재시도 성공", `${reasons.join(" / ")} → ${i + 1}번째(작게·사진 제외)로 성공, 화면 ${vw}x${vh}`);
        return shot;
      } catch (error) {
        const detail = error instanceof Event ? `이미지 읽기 실패(${(error.target as { src?: string } | null)?.src?.slice(0, 80) || "알 수 없음"})` : describe(error).split("\n")[0];
        reasons.push(`${i + 1}번째: ${detail}`);
      }
    }
  } catch (error) {
    reasons.push(`준비 실패: ${describe(error).split("\n")[0]}`);
  }
  push("캡처 실패", `${reasons.join(" / ") || "알 수 없음"} (화면 ${window.innerWidth}x${window.innerHeight}, 배율 ${window.devicePixelRatio || 1})`);
  return null;
}

async function sendReport(kind: "manual" | "auto", note: string, screenshot: string | null) {
  const response = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind,
      note,
      screenshot,
      url: location.href,
      title: document.title,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      errors: log.slice(-MAX_LOG),
    }),
  });
  const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; id?: string };
  if (!response.ok || !data.ok) throw new Error(data.error || "신고를 저장하지 못했습니다.");
  return data.id || "";
}

const AUTO_KEY = "noidb-problem-auto-sent";
function shouldAutoSend(text: string): boolean {
  try {
    const key = `${location.pathname}|${text.slice(0, 160)}`;
    const now = Date.now();
    const record = JSON.parse(sessionStorage.getItem(AUTO_KEY) || "{}") as Record<string, number>;
    const sentCount = Object.keys(record).length;
    if (record[key] && now - record[key] < 30 * 60_000) return false;
    if (sentCount >= 5 && !record[key]) return false;
    record[key] = now;
    sessionStorage.setItem(AUTO_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

const formatTime = (date: Date) => date.toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export default function ProblemReportButton() {
  const pathname = usePathname();
  const [busy, setBusy] = useState<"" | "capture" | "send">("");
  const [draft, setDraft] = useState<{ shot: string | null; at: Date; url: string; errors: LoggedError[] } | null>(null);
  const [note, setNote] = useState("");
  const [toast, setToast] = useState("");
  const autoBusy = useRef(false);
  const startRef = useRef<() => Promise<void>>(async () => undefined);

  useEffect(() => {
    const open = () => void startRef.current();
    window.addEventListener(OPEN_EVENT, open);
    return () => window.removeEventListener(OPEN_EVENT, open);
  }, []);

  useEffect(() => {
    installCollectors();
    autoHandler = entry => {
      if (autoBusy.current || !shouldAutoSend(entry.text)) return;
      autoBusy.current = true;
      // 오류 직후 화면이 바뀌는 걸 담기 위해 잠깐 기다렸다가 찍는다.
      window.setTimeout(async () => {
        try {
          const shot = await captureScreen();
          await sendReport("auto", "", shot);
          setToast("화면 오류가 나서 신고함에 자동으로 기록했어요.");
        } catch { /* 자동 신고 실패는 조용히 넘어간다 */ }
        finally { autoBusy.current = false; }
      }, 1500);
    };
    return () => { autoHandler = null; };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  if (pathname === "/login") return null;

  const start = async () => {
    if (busy) return;
    setBusy("capture");
    const at = new Date();
    const shot = await captureScreen();
    setDraft({ shot, at, url: location.href, errors: log.slice(-MAX_LOG) });
    setNote("");
    setBusy("");
  };

  startRef.current = start;

  const submit = async () => {
    if (!draft || busy) return;
    setBusy("send");
    try {
      await sendReport("manual", note.trim(), draft.shot);
      setDraft(null);
      setToast("신고했어요. 신고함에서 볼 수 있어요.");
    } catch (error) {
      setToast(error instanceof Error ? error.message : "신고를 저장하지 못했습니다.");
    } finally {
      setBusy("");
    }
  };

  return <>
    {draft && <div data-problem-report-ui="" className="problemReportOverlay" role="dialog" aria-modal="true" aria-label="문제 신고" onClick={event => { if (event.target === event.currentTarget && !busy) setDraft(null); }}>
      <div className="problemReportDialog">
        <h2>문제 신고</h2>
        <p className="problemReportMeta">{formatTime(draft.at)} · {draft.url.replace(location.origin, "") || "/"}</p>
        {draft.shot ? <img src={draft.shot} alt="신고할 화면" className="problemReportShot" /> : <p className="problemReportWarn">화면 캡처를 못 했어요. 주소와 오류 문구만 저장됩니다.</p>}
        <details className="problemReportErrors">
          <summary>최근 오류 문구 {draft.errors.length}건 {draft.errors.length ? "(눌러서 보기)" : "— 없음"}</summary>
          {draft.errors.length > 0 && <ul>{draft.errors.slice().reverse().map((e, i) => <li key={i}><b>{e.type}</b> {new Date(e.at).toLocaleTimeString("ko-KR")}<br />{e.text}</li>)}</ul>}
        </details>
        <label className="problemReportNote">
          메모 (선택)
          <input value={note} onChange={event => setNote(event.target.value)} maxLength={300} placeholder="예) 저장 버튼 눌렀는데 아무 반응 없어요" autoFocus onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) void submit(); }} />
        </label>
        <div className="problemReportActions">
          <a href="/wms/problem-reports">신고함 보기</a>
          <span />
          <button type="button" className="problemReportCancel" onClick={() => setDraft(null)} disabled={busy === "send"}>취소</button>
          <button type="button" className="problemReportSend" onClick={() => void submit()} disabled={busy === "send"}>{busy === "send" ? "보내는 중…" : "신고하기"}</button>
        </div>
      </div>
    </div>}

    {toast && <div data-problem-report-ui="" className="problemReportToast" role="status">{toast}</div>}
  </>;
}
