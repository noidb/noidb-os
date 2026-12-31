"use client";

import { discontinueMarkMessage } from "@/lib/wms/discontinue-mark-message";
import { autoSourceLabel } from "@/lib/wms/discontinue-source-label";
import { useEffect, useRef, useState } from "react";
import styles from "./shipments.module.css";
import { FolderInstallLink, OpenFolderButton } from "../../OpenFolderButton";

type Match = { skuId: string; productName: string; barcode: string; sheetName: string };
type Lookup = { code: string; matches: Match[] };
export type DiscontinueAutoRow = { skuId: string; productName: string; orderableStatus: string; key: string; reason?: string; currentStatus?: string; origin?: string; moveReason?: string; currentTab?: string };

/** 2026-11-18: 단종신청 엑셀·공문 만들기 결과(버튼 바로 아래에 계속 보여 준다) */
type MakeResult = { kind: "success" | "warn" | "error"; time: string; listKey: string; count: number; folder: string; fileNames: string[]; note: string };
const MAKE_RESULT_COLORS = {
  success: { background: "#e3ece5", border: "#b9cdbf", color: "#2f4a3a" },
  warn: { background: "#f7efdc", border: "#e3d3a8", color: "#6b531a" },
  error: { background: "#f6e3df", border: "#e2b8b0", color: "#8a2f25" },
} as const;
const koreaTime = () => new Date().toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul", hour: "numeric", minute: "2-digit", second: "2-digit" });

type LatestOrderable = { fileMtime: string; orderable: Record<string, string> } | null;
type Row = { skuId: string; productName: string; orderable: string; auto: boolean; autoKey: string; codes: string[]; sheetName: string; autoLabel?: string; autoTitle?: string };

/**
 * 단종 신청 목록 (2026-10-20 사용자 요청으로 하나로 합침).
 *
 * 예전에는 '단종 대상 SKU'(제품DB에서 자동으로 뽑힘)와 '바코드·SKU로 단종서류 만들기'(직접 붙여넣기)가
 * 서류·완료를 따로 해야 해서, 같은 SKU가 양쪽에 있는지 직접 비교하고 일을 두 번 했다.
 * 이제 표 하나에 두 출처를 같이 보여 주고(같은 SKU는 한 줄), 서류 한 번·완료 한 번으로 끝낸다.
 * 직접 입력은 예전처럼 서버에 자동 저장되어 회사·집·모바일 어디서든 이어진다(2026-10-19).
 */
const LOOKUP_MEMORY_KEY = "noidb-discontinue-code-lookup-v1";
const DRAFT_MEMORY_KEY = "noidb-discontinue-code-draft-v1";
const HELD_MEMORY_KEY = "noidb-discontinue-held-v1";
// 2026-12-31 사용자 요청: 쿠팡 접수 중 표시와 마지막 접수 결과(날짜·시간·건수)를 이 컴퓨터에 남긴다.
const SUBMIT_MEMORY_KEY = "noidb-discontinue-submit-v1";
const SUBMIT_TIMEOUT_MS = 10 * 60 * 1000;
type Submission = { status: "sending" | "done" | "failed"; startedAt: number; at: number; count: number; message: string };
function readSubmission(): Submission | null {
  try { return JSON.parse(window.localStorage.getItem(SUBMIT_MEMORY_KEY) || "null") as Submission | null; } catch { return null; }
}
const submissionTime = (at: number) => new Date(at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
const LOOKUP_MEMORY_MS = 24 * 60 * 60 * 1000;
type LookupMemory = Record<string, { at: number; matches: Match[] }>;
function readLookupMemory(): LookupMemory {
  try { return JSON.parse(window.localStorage.getItem(LOOKUP_MEMORY_KEY) || "{}") as LookupMemory; } catch { return {}; }
}
function saveLookupMemory(lookup: Lookup[]) {
  try {
    const memory = readLookupMemory();
    const now = Date.now();
    for (const entry of lookup) memory[entry.code] = { at: now, matches: entry.matches };
    // 너무 커지지 않게 최근 500개만 둔다.
    const recent = Object.entries(memory).sort((a, b) => b[1].at - a[1].at).slice(0, 500);
    window.localStorage.setItem(LOOKUP_MEMORY_KEY, JSON.stringify(Object.fromEntries(recent)));
  } catch { /* 저장 못 해도 화면은 그대로 동작 */ }
}

export default function DiscontinueByCode({ autoRows, pendingRows = [], latestOrderable, onCheckLatest, checkingLatest = false, clearing, onClearAuto, onDone }: {
  /** 쿠팡 최신 공급상태 파일로 발주상태를 다시 확인(직접 눌렀을 때만 읽음) */
  onCheckLatest?: () => void;
  checkingLatest?: boolean;
  autoRows: DiscontinueAutoRow[];
  /** 신청 완료로 비웠지만 쿠팡 발주가능상태가 아직 정상인 SKU(쿠팡 처리 대기) */
  pendingRows?: (DiscontinueAutoRow & { clearedAt: string })[];
  latestOrderable: LatestOrderable;
  clearing: boolean;
  onClearAuto: (keys: string[]) => Promise<boolean>;
  onDone: (text: string, isError: boolean) => void;
}) {
  const [text, setText] = useState("");
  // 2026-10-22: 예전에 단종으로 보낸 기록(_WMS단종기록·단종해제이력) — 다시 떠도 재고를 처음부터 다시 확인하지 않게 표시한다.
  const [sentBefore, setSentBefore] = useState<Record<string, { first: string; days: number }>>({});
  useEffect(() => {
    let alive = true;
    fetch("/api/wms/logistics/discontinue-log", { cache: "no-store" }).then(response => response.json()).then(data => { if (alive && data?.ok) setSentBefore(data.sent || {}); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
  const [busy, setBusy] = useState<"make" | "mark" | "clear" | null>(null);
  // 2026-11-18: 만들기가 끝났는지·어디에 저장됐는지가 화면 맨 아래 알림창에만 떠서 몰라 계속 눌렀다 → 버튼 바로 아래에 결과를 남겨 둔다.
  const [makeResult, setMakeResult] = useState<MakeResult | null>(null);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (busy !== "make") { setElapsed(0); return; }
    const startedAt = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => { setSubmission(readSubmission()); setNow(Date.now()); }, []);
  function saveSubmission(next: Submission | null) {
    setSubmission(next);
    setNow(Date.now());
    try {
      if (next) window.localStorage.setItem(SUBMIT_MEMORY_KEY, JSON.stringify(next));
      else window.localStorage.removeItem(SUBMIT_MEMORY_KEY);
    } catch { /* 저장 못 해도 동작 */ }
  }
  useEffect(() => {
    if (submission?.status !== "sending") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [submission?.status]);
  const timedOut = submission?.status === "sending" && now - submission.startedAt > SUBMIT_TIMEOUT_MS;
  const sending = submission?.status === "sending" && !timedOut;
  const [lookup, setLookup] = useState<Lookup[] | null>(null);
  const [lookupState, setLookupState] = useState<"idle" | "loading" | "error">("idle");
  const codes = [...new Set(text.split(/[\s,]+/).map(value => value.trim()).filter(Boolean))];
  const codesKey = codes.join("\n");
  const [saveState, setSaveState] = useState<"loading" | "saved" | "saving" | "error">("loading");
  const loaded = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lookupVersion = useRef(0);

  // 2026-12-30: 체크를 푼 SKU는 목록에 남기고 서류·완료에서만 뺀다. 처음 보는 SKU는 체크된 상태.
  const [held, setHeld] = useState<Set<string>>(new Set());
  const heldTouched = useRef(false);
  const heldTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [heldError, setHeldError] = useState(false);
  function changeHeld(next: Set<string>) {
    heldTouched.current = true;
    setHeld(next);
    const ids = [...next];
    try { window.localStorage.setItem(HELD_MEMORY_KEY, JSON.stringify(ids)); } catch { /* 저장 못 해도 동작 */ }
    if (heldTimer.current) clearTimeout(heldTimer.current);
    heldTimer.current = setTimeout(() => {
      fetch("/api/wms/logistics/discontinue-code-draft", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ held: ids }) })
        .then(response => response.json())
        .then(data => setHeldError(!data.ok))
        .catch(() => setHeldError(true));
    }, 400);
  }

  const typed = useRef(false);
  useEffect(() => {
    let cancelled = false;
    // 2026-10-21: 서버 응답을 기다리지 않고 이 브라우저에 기억해 둔 입력을 먼저 보여 준다(서버 내용이 오면 그걸로 맞춤).
    try { const remembered = window.localStorage.getItem(DRAFT_MEMORY_KEY); if (remembered) setText(current => current || remembered); } catch { /* 없음 */ }
    try { const ids = JSON.parse(window.localStorage.getItem(HELD_MEMORY_KEY) || "[]") as string[]; if (ids.length) setHeld(new Set(ids)); } catch { /* 없음 */ }
    fetch("/api/wms/logistics/discontinue-code-draft", { cache: "no-store" })
      .then(response => response.json())
      .then(data => {
        if (cancelled) return;
        if (!data.ok) throw new Error();
        // 불러오기 전에 이미 입력을 시작했으면 그 입력을 지우지 않는다.
        if (!typed.current) setText(data.text || "");
        try { window.localStorage.setItem(DRAFT_MEMORY_KEY, data.text || ""); } catch { /* 저장 못 해도 동작 */ }
        if (Array.isArray(data.held) && !heldTouched.current) {
          setHeld(new Set(data.held as string[]));
          try { window.localStorage.setItem(HELD_MEMORY_KEY, JSON.stringify(data.held)); } catch { /* 저장 못 해도 동작 */ }
        }
        loaded.current = true;
        setSaveState("saved");
      })
      // 불러오지 못했을 때 저장하면 모아 둔 목록을 덮어쓸 수 있어, 이때는 저장하지 않는다.
      .catch(() => { if (!cancelled) setSaveState("error"); });
    return () => { cancelled = true; };
  }, []);

  // 직접 넣은 코드는 잠시 뒤 자동으로 찾아서 표에 같이 보여 준다(따로 '확인' 버튼을 누르지 않아도 됨).
  // 2026-10-21: 새로고침·다시 들어올 때마다 같은 코드를 처음부터 다시 찾아 기다려야 했다 →
  // 찾은 결과를 이 브라우저에 코드별로 기억해 바로 보여 주고, 처음 보는 코드만 찾는다(기억은 하루 지나면 조용히 다시 확인).
  useEffect(() => {
    const version = ++lookupVersion.current;
    if (!codesKey) { setLookup(null); setLookupState("idle"); return; }
    const list = codesKey.split("\n");
    const memory = readLookupMemory();
    const known = list.filter(code => memory[code]);
    const fresh = known.length === list.length && known.every(code => Date.now() - memory[code].at < LOOKUP_MEMORY_MS);
    if (known.length) setLookup(known.map(code => ({ code, matches: memory[code].matches })));
    if (fresh) { setLookupState("idle"); return; }
    if (known.length !== list.length) setLookupState("loading");
    const timer = setTimeout(() => {
      fetch("/api/wms/logistics/discontinue-file-by-code", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ codes: list, check: true }) })
        .then(response => response.json())
        .then(data => {
          if (version !== lookupVersion.current) return;
          if (!data.ok) throw new Error();
          setLookup(data.lookup);
          setLookupState("idle");
          saveLookupMemory(data.lookup as Lookup[]);
        })
        .catch(() => { if (version === lookupVersion.current && known.length !== list.length) setLookupState("error"); });
    }, known.length === list.length ? 0 : 700);
    return () => clearTimeout(timer);
  }, [codesKey]);

  function saveDraft(next: string, delay = 700) {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    setSaveState("saving");
    saveTimer.current = setTimeout(() => {
      fetch("/api/wms/logistics/discontinue-code-draft", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: next }) })
        .then(response => response.json())
        .then(data => setSaveState(data.ok ? "saved" : "error"))
        .catch(() => setSaveState("error"));
    }, delay);
  }

  function changeText(next: string) {
    typed.current = true;
    setText(next);
    try { window.localStorage.setItem(DRAFT_MEMORY_KEY, next); } catch { /* 저장 못 해도 동작 */ }
    if (loaded.current) saveDraft(next, 400);
  }

  async function removeRow(row: Row) {
    if (row.auto) {
      if (!window.confirm(`SKU ${row.skuId}를 단종 신청 목록에서 뺄까요? 뺀 SKU는 아래 '신청 완료 · 쿠팡 처리 대기'로 옮겨지고, 쿠팡이 처리하면 사라집니다.`)) return;
      if (!await onClearAuto([row.autoKey])) return;
    }
    if (row.codes.length) removeCodes(row.codes);
  }

  // 직접 넣은 코드 줄만 입력칸에서 뺀다.
  function removeCodes(remove: string[]) {
    const drop = new Set(remove);
    changeText(text.split("\n").filter(line => !drop.has(line.trim())).join("\n"));
  }

  const orderableOf = (skuId: string, fallback: string) => latestOrderable ? latestOrderable.orderable[skuId] || "파일에 없음" : fallback || "미확인";
  const rows = new Map<string, Row>();
  for (const row of autoRows) rows.set(row.skuId, { skuId: row.skuId, productName: row.productName, orderable: orderableOf(row.skuId, row.orderableStatus), auto: true, autoKey: row.key, codes: [], sheetName: "", autoLabel: autoSourceLabel(row), autoTitle: row.moveReason || "" });
  for (const entry of lookup || []) for (const match of entry.matches) {
    const existing = rows.get(match.skuId);
    if (existing) existing.codes.push(entry.code);
    else rows.set(match.skuId, { skuId: match.skuId, productName: match.productName, orderable: orderableOf(match.skuId, ""), auto: false, autoKey: "", codes: [entry.code], sheetName: match.sheetName });
  }
  const list = [...rows.values()];
  const notFound = (lookup || []).filter(entry => !entry.matches.length).map(entry => entry.code);
  const working = Boolean(busy) || clearing;
  const checked = list.filter(row => !held.has(row.skuId));
  const heldCount = list.length - checked.length;
  function toggle(skuId: string) {
    const next = new Set(held);
    if (!next.delete(skuId)) next.add(skuId);
    changeHeld(next);
  }

  function download(data: { base64: string; fileName: string }) {
    const link = document.createElement("a");
    link.href = `data:application/zip;base64,${data.base64}`;
    link.download = data.fileName;
    document.body.append(link);
    link.click();
    link.remove();
  }

  // 2026-12-30: 파일·공문을 만든 뒤 크롬 확장(서플라이허브 연결)에 넘겨 쿠팡 단종신청까지 접수한다.
  // 확장(새 버전)이 이 화면에 연결돼 있는지 먼저 확인한다. 없으면 쿠팡 탭을 열지 않는다.
  function extensionReady(): Promise<boolean> {
    const requestId = `ping${Date.now()}`;
    return new Promise(resolve => {
      const done = (ok: boolean) => { window.clearTimeout(timer); window.removeEventListener("message", onMessage); resolve(ok); };
      const onMessage = (event: MessageEvent) => { if (event.source === window && event.data?.type === "NOIDB_DISCONTINUE_ACK" && event.data.requestId === requestId) done(true); };
      const timer = window.setTimeout(() => done(false), 1500);
      window.addEventListener("message", onMessage);
      window.postMessage({ type: "NOIDB_DISCONTINUE_PING", requestId }, window.location.origin);
    });
  }

  function handoffToCoupang(data: { xlsxFileName: string; xlsxBase64: string; pdfFileName: string; pdfBase64: string }, skuIds: string[]): Promise<boolean> {
    const requestId = `${Date.now()}`;
    return new Promise(resolve => {
      const finishHandoff = (ok: boolean) => { window.clearTimeout(timer); window.removeEventListener("message", onMessage); resolve(ok); };
      const onMessage = (event: MessageEvent) => {
        if (event.source === window && event.data?.type === "NOIDB_DISCONTINUE_ACK" && event.data.requestId === requestId) finishHandoff(Boolean(event.data.ok));
      };
      const timer = window.setTimeout(() => finishHandoff(false), 4000);
      window.addEventListener("message", onMessage);
      window.postMessage({ type: "NOIDB_DISCONTINUE_PUT", requestId, xlsxFileName: data.xlsxFileName, xlsxBase64: data.xlsxBase64, pdfFileName: data.pdfFileName, pdfBase64: data.pdfBase64, skuIds }, window.location.origin);
    });
  }

  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => {
    // 확장이 쿠팡 접수 결과를 알려 준다. 접수가 확인되면 목록을 자동으로 비운다(이전에는 '단종 신청 완료' 버튼을 직접 눌렀다).
    function onResult(event: MessageEvent) {
      if (event.source !== window || event.data?.type !== "NOIDB_DISCONTINUE_RESULT") return;
      const { status, message } = event.data as { status: string; message?: string };
      if (status === "done" || status === "failed" || status === "cancelled") {
        const before = readSubmission();
        saveSubmission({ status: status === "done" ? "done" : "failed", startedAt: before?.startedAt || Date.now(), at: Date.now(), count: before?.count || 0, message: message || "" });
      }
      if (status === "done") {
        setMakeResult(previous => previous ? { ...previous, kind: "success", note: `쿠팡 접수 확인 완료. ${message || ""}`.trim() } : previous);
        void finishRef.current(true);
      } else {
        setMakeResult(previous => ({ kind: "error", time: koreaTime(), listKey: previous?.listKey || "", count: previous?.count || 0, folder: previous?.folder || "", fileNames: previous?.fileNames || [], note: `쿠팡 접수가 끝나지 않았어요. 목록은 비우지 않았습니다. ${message || ""}`.trim() }));
      }
    }
    window.addEventListener("message", onResult);
    return () => window.removeEventListener("message", onResult);
  }, []);

  // 사이트 화면이 닫혀 있는 동안 쿠팡 접수가 끝났다면, 목록이 뜬 뒤 한 번만 결과를 받아 목록을 비운다.
  const resultRequested = useRef(false);
  useEffect(() => {
    if (resultRequested.current || (list.length === 0 && readSubmission()?.status !== "sending")) return;
    resultRequested.current = true;
    window.postMessage({ type: "NOIDB_DISCONTINUE_RESULT_REQUEST" }, window.location.origin);
  }, [list.length]); // eslint-disable-line react-hooks/exhaustive-deps

  async function makeFiles() {
    if (working || sending || !checked.length) return;
    // 같은 목록으로 방금 만들었다면 같은 이름 파일이 또 생기지 않게 한 번 더 물어본다.
    const listKey = checked.map(row => row.skuId).sort().join(",");
    if (makeResult && makeResult.kind !== "error" && makeResult.listKey === listKey
      && !window.confirm(`방금(${makeResult.time}) 같은 목록으로 이미 만들었어요.\n다시 만들면 같은 이름의 파일이 한 번 더 생길 수 있어요. 그래도 만들까요?`)) return;
    setMakeResult(null);
    saveSubmission(null);
    setBusy("make");
    // 파일을 만드는 동안 쿠팡 접수 탭을 먼저 연다(만든 뒤 열면 브라우저가 팝업으로 막는다). 실패하면 닫는다.
    const extensionOk = await extensionReady();
    const coupangTab = extensionOk ? window.open("https://supplier.coupang.com/plan/ticket/reportIssue/OBSOLETE_V2#noidb-discontinue", "_blank") : null;
    let handedOff = false;
    try {
      const response = await fetch("/api/wms/logistics/discontinue-file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ skuIds: checked.filter(row => row.auto).map(row => row.skuId), codes: checked.filter(row => row.codes.length).map(row => row.skuId) }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "단종신청 파일을 만들지 못했습니다.");
      if (!data.driveSaved) download(data); // 2026-11-06: 단종신청 폴더에 저장됐으면 따로 내려받지 않는다.
      handedOff = await handoffToCoupang(data, checked.map(row => row.skuId));
      if (!handedOff) { coupangTab?.close(); }
      else saveSubmission({ status: "sending", startedAt: Date.now(), at: Date.now(), count: data.count, message: "" });
      const missing = notFound.length ? `못 찾은 코드 ${notFound.length}개는 빠졌습니다.` : "";
      const markNote = discontinueMarkMessage(data.productDb).trim();
      setMakeResult({
        kind: data.driveSaved && !data.productDb?.warning ? "success" : "warn",
        time: koreaTime(), listKey, count: data.count, folder: data.driveFolder || "",
        fileNames: data.driveSaved ? (data.driveFileNames || []) : [],
        note: [data.driveSaved ? "" : `단종신청 폴더에 저장하지 못해 내 컴퓨터로 내려받았어요. ${data.driveWarning || ""}`.trim(), missing, markNote, handedOff ? "쿠팡 서플라이허브 탭에서 자동으로 접수합니다. 끝날 때까지 그 탭을 닫지 말아 주세요." : "크롬 확장이 아직 새 버전으로 바뀌지 않았어요(1시간 안에 저절로 바뀝니다). 바뀐 뒤 이 화면을 새로고침(F5)하고 다시 눌러 주세요. 파일은 폴더에 저장돼 있습니다."].filter(Boolean).join(" "),
      });
    } catch (cause) {
      if (!handedOff) coupangTab?.close();
      // 서버가 오래 걸려 응답이 끊기면 JSON을 읽지 못한다. 이때도 파일은 이미 만들어졌을 수 있어 폴더 확인을 안내한다.
      const note = cause instanceof SyntaxError || (cause instanceof TypeError && /fetch|network/i.test(cause.message))
        ? "서버 응답이 늦거나 끊겼어요. 파일이 이미 저장됐을 수 있으니 아래 '단종신청 폴더 열기'로 먼저 확인하고, 없을 때만 다시 눌러 주세요."
        : cause instanceof Error ? cause.message : "단종신청 파일을 만들지 못했습니다.";
      setMakeResult({ kind: "error", time: koreaTime(), listKey, count: 0, folder: "", fileNames: [], note });
    } finally { setBusy(null); }
  }

  // 예전에 이미 단종서류를 만든 코드: 파일 없이 제품DB 현재상태만 거래처단종으로 적는다.
  async function markOnly() {
    const targets = checked.filter(row => row.codes.length).map(row => row.skuId);
    if (working || !targets.length) return;
    setBusy("mark");
    try {
      const response = await fetch("/api/wms/logistics/discontinue-file-by-code", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ codes: targets, markOnly: true }) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "제품DB에 적지 못했습니다.");
      const missing = notFound.length ? ` 못 찾은 코드 ${notFound.length}개는 빠졌습니다.` : "";
      onDone(`직접 입력한 SKU ${data.count}건을 찾았습니다.${missing}${discontinueMarkMessage(data.productDb)}`, Boolean(data.productDb?.warning));
    } catch (cause) {
      onDone(cause instanceof Error ? cause.message : "제품DB에 적지 못했습니다.", true);
    } finally { setBusy(null); }
  }

  // 신청 완료: 체크한 SKU만 비운다(체크를 푼 것은 목록에 남김). 자동 목록에서 비운 SKU는 다시 뜨지 않는다.
  async function finish(skipConfirm = false) {
    if (working || (!autoRows.length && !text.trim()) || (list.length > 0 && !checked.length)) return;
    if (!skipConfirm && !window.confirm(`체크한 ${checked.length}건을 목록에서 비웁니다.${heldCount ? `\n체크를 푼 ${heldCount}건은 목록에 남습니다.` : ""}\n쿠팡에 단종 신청을 마친 뒤에 눌러 주세요.`)) return;
    setBusy("clear");
    try {
      const autoKeys = checked.filter(row => row.auto).map(row => row.autoKey);
      // 남길 SKU가 쓰는 입력 코드는 지우지 않는다(코드 하나가 SKU 여러 개를 가리킬 수 있음).
      const keepCodes = new Set(list.filter(row => held.has(row.skuId)).flatMap(row => row.codes));
      const dropCodes = new Set(checked.flatMap(row => row.codes).filter(code => !keepCodes.has(code)));
      // 2026-10-22: 목록을 비우기 전에, 비우는 SKU를 '거래처단종'으로 적는다(제품DB·비관리SKU·실적저조SKU 어디에 있든).
      // 예전에는 목록만 비워서 단종으로 보낸 SKU가 '과재고' 그대로 남는 일이 있었다.
      let markNote = "";
      const allCodes = heldCount ? checked.map(row => row.skuId) : [...new Set([...codes, ...autoRows.map(row => row.skuId)])];
      if (allCodes.length) {
        const response = await fetch("/api/wms/logistics/discontinue-file-by-code", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ codes: allCodes, markOnly: true, path: "단종 신청 완료(목록 비우기)" }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.ok || data.productDb?.warning) { onDone(`현재상태를 거래처단종으로 적지 못해 목록을 비우지 않았습니다. ${data.error || data.productDb?.warning || ""}`, true); return; }
        markNote = discontinueMarkMessage(data.productDb);
      }
      if (autoKeys.length && !(await onClearAuto(autoKeys))) return;
      // 체크를 푼 것이 없으면 입력칸을 통째로, 있으면 비운 SKU의 코드만 뺀다.
      const nextText = !heldCount ? "" : text.split("\n").map(line => line.split(/[\s,]+/).filter(token => token && !dropCodes.has(token)).join(" ")).filter(Boolean).join("\n");
      typed.current = true;
      setText(nextText);
      try { window.localStorage.setItem(DRAFT_MEMORY_KEY, nextText); } catch { /* 저장 못 해도 동작 */ }
      if (!heldCount) setLookup(null);
      setMakeResult(null);
      saveDraft(nextText, 0);
      onDone(`단종 신청 완료 · ${checked.length}건을 비웠습니다.${heldCount ? ` 남은 ${heldCount}건은 목록에 그대로 있어요.` : ""}${markNote}`, false);
    } finally { setBusy(null); }
  }

  const saveNote = saveState === "loading" ? "저장해 둔 입력 불러오는 중…" : saveState === "saving" ? "저장 중…" : saveState === "error" ? (loaded.current ? "저장 실패(다시 입력하면 다시 저장합니다)" : "저장해 둔 입력을 불러오지 못했습니다. 새로고침해 주세요.") : codes.length ? `직접 입력 ${codes.length}개 저장됨` : "";

  return (
    <section>
      <h2 className={styles.listTitle} style={{ marginTop: "8px" }}>단종 신청 목록 {list.length > 0 && <span>{list.length}건</span>}</h2>
      {!latestOrderable ? (
        <p className={styles.meta}>
          표의 발주상태는 쿠팡 실시간 값이 아니라 제품DB 시트에 적힌 값이에요. 시트에 아직 반영 안 된 SKU는 쿠팡에서 이미 바뀌었어도 '정상'으로 보일 수 있어요.{" "}
          {onCheckLatest && <button type="button" className="softBeigeButton" style={{ borderRadius: "8px", padding: "2px 10px", fontSize: "12px" }} disabled={checkingLatest} onClick={onCheckLatest}>{checkingLatest ? "읽는 중…" : "쿠팡 최신파일로 확인"}</button>}
        </p>
      ) : (
        <p className={styles.meta}>
          표의 발주상태는 쿠팡 최신 공급상태 파일({new Date(latestOrderable.fileMtime).toLocaleString("ko-KR")}) 기준이에요.{" "}
          {onCheckLatest && <button type="button" className="softBeigeButton" style={{ borderRadius: "8px", padding: "2px 10px", fontSize: "12px" }} disabled={checkingLatest} onClick={onCheckLatest}>{checkingLatest ? "읽는 중…" : "다시 확인"}</button>}
        </p>
      )}
      {list.length > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: "8px", margin: "8px 0 6px", flexWrap: "wrap" }}>
          <button type="button" className="softBeigeButton" style={{ borderRadius: "8px", padding: "6px 14px", fontSize: "13px", fontWeight: 800 }} disabled={working} onClick={() => changeHeld(heldCount ? new Set([...held].filter(id => !list.some(row => row.skuId === id))) : new Set([...held, ...list.map(row => row.skuId)]))}>
            {heldCount ? "전체 체크" : "전체 해제"}
          </button>
          <span className={styles.meta} style={{ margin: 0 }}>체크 {checked.length}건{heldCount ? ` · 남겨 둘 것 ${heldCount}건` : ""}{heldError ? " · 체크 저장 실패(다시 눌러 주세요)" : ""}</span>
        </div>
      )}
      {list.length > 0 ? (
        <div className={`${styles.tableWrap} ${styles.copyScroll}`}>
          <table className={`${styles.table} ${styles.copyTable}`} aria-label="단종 신청 목록">
            <thead>
              <tr>
                <th className={styles.checkCol} aria-label="선택" />
                <th>SKU ID</th>
                <th>상품명</th>
                <th className={styles.orderableCol} title={latestOrderable ? `최신파일 ${new Date(latestOrderable.fileMtime).toLocaleString("ko-KR")}` : "제품DB 값 · 작업센터 '최신정보 업데이트'에서 상품공급상태 최신파일을 반영하면 쿠팡 최신값이 됩니다"}>
                  발주상태{latestOrderable ? " (쿠팡 최신파일)" : " (제품DB 시트 값)"}
                </th>
                <th className={styles.deleteCol} aria-label="빼기" />
              </tr>
            </thead>
            <tbody>
              {list.map(row => {
                // 단종 대상은 쿠팡 발주가능상태가 '정상이 아님'이 되면 처리가 끝난 것 → 세이지로 표시
                const done = Boolean(latestOrderable?.orderable[row.skuId]) && row.orderable !== "정상" && row.orderable !== "확인필요";
                const source = row.auto ? `${row.autoLabel || "제품DB"}${row.codes.length ? " · 직접 입력" : ""}` : `직접 입력${row.sheetName && row.sheetName !== "제품DB" ? ` · ${row.sheetName}` : ""}`;
                return (
                  <tr key={row.skuId}>
                    <td className={styles.checkCol}>
                      <input type="checkbox" checked={!held.has(row.skuId)} disabled={working} onChange={() => toggle(row.skuId)} aria-label={`SKU ${row.skuId} 선택`} />
                    </td>
                    <td className={styles.skuCell}>{row.skuId}</td>
                    <td>{row.productName} <span style={{ fontSize: "12px", color: "#8a8379", whiteSpace: "nowrap" }} title={row.autoTitle || undefined}>({source})</span>
                      {sentBefore[row.skuId] && (sentBefore[row.skuId].first < today || sentBefore[row.skuId].days > 1) && (
                        <span style={{ display: "inline-block", marginLeft: "4px", fontSize: "11px", fontWeight: 800, color: "#7a3b2e", background: "#f2dfd8", borderRadius: "8px", padding: "1px 6px", whiteSpace: "nowrap" }} title="예전에 사이트에서 단종으로 보낸 기록이 있어요">
                          이미 단종 보냄 · 처음 {sentBefore[row.skuId].first.slice(5).replace("-", ".")}{sentBefore[row.skuId].days > 1 ? ` · ${sentBefore[row.skuId].days}번` : ""}
                        </span>
                      )}
                    </td>
                    <td className={`${styles.orderableCol} ${done ? styles.orderableDone : ""}`} title={done ? "쿠팡에서 처리 완료" : undefined}>{row.orderable}{done ? " ✓" : ""}</td>
                    <td className={styles.deleteCol}>
                      {/* 2026-10-21: 이미 처리했거나 단종인 SKU는 어느 출처든 여기서 뺀다(자동 목록에서 뺀 SKU는 다시 뜨지 않음). */}
                      <button type="button" className="softPinkButton" title={row.auto ? "이 SKU를 목록에서 뺍니다. 다시 뜨지 않습니다." : "직접 넣은 코드를 입력칸에서 뺍니다."} disabled={working} onClick={() => void removeRow(row)}>빼기</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className={styles.empty}>{lookupState === "loading" ? "직접 넣은 코드 찾는 중…" : "단종 신청할 SKU가 없습니다."}</p>
      )}
      {notFound.length > 0 && (
        <p className={styles.meta} style={{ color: "#b33f35" }}>
          제품DB에서 못 찾은 코드 {notFound.length}개(서류에서 빠짐): {notFound.join(", ")}{" "}
          <button type="button" className="softApricotButton" style={{ borderRadius: "8px", padding: "2px 8px", fontSize: "12px" }} disabled={working} onClick={() => removeCodes(notFound)}>입력칸에서 빼기</button>
        </p>
      )}
      {lookupState === "error" && <p className={styles.meta} style={{ color: "#b33f35" }}>직접 넣은 코드를 찾지 못했습니다. 잠시 후 입력칸을 한 번 고치면 다시 찾습니다.</p>}
      <label className={styles.meta} style={{ display: "block", marginTop: "8px", fontWeight: 700 }}>
        바코드·SKU 직접 추가 <span style={{ fontWeight: 400 }}>· 바코드(R0…)나 SKU ID를 한 줄에 하나씩 붙여넣으면 위 표에 들어가요. {saveNote}</span>
      </label>
      <textarea
        value={text}
        onChange={event => changeText(event.target.value)}
        rows={4}
        placeholder={"R016057300019\nR015747600064"}
        style={{ width: "100%", boxSizing: "border-box", border: "1px solid #d8d3cc", borderRadius: "8px", padding: "8px", fontSize: "13px", fontFamily: "inherit" }}
      />
      <div className={styles.pairButtons}>
        <button type="button" className={`softSageButton ${styles.fullButton}`} disabled={!checked.length || working || sending || lookupState === "loading"} onClick={() => void makeFiles()}>
          {busy === "make" ? `만드는 중… ${elapsed}초` : sending ? "쿠팡에 접수 중…" : `단종신청하기${list.length ? ` (${checked.length}건)` : ""}`}
        </button>
        <button type="button" className={`softPinkButton ${styles.fullButton}`} disabled={(!autoRows.length && !text.trim()) || (list.length > 0 && !checked.length) || working || lookupState === "loading"} onClick={() => void finish(false)}>
          {busy === "clear" || clearing ? "비우는 중…" : "단종 신청 완료 · 목록 비우기"}
        </button>
      </div>
      {submission && busy !== "make" && (() => {
        const colors = MAKE_RESULT_COLORS[submission.status === "done" ? "success" : submission.status === "failed" ? "error" : "warn"];
        return (
          <div role="status" style={{ marginTop: "8px", padding: "10px 12px", borderRadius: "8px", fontSize: "14px", lineHeight: 1.6, border: `1px solid ${colors.border}`, background: colors.background, color: colors.color }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
              <strong style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                {sending && <span aria-hidden="true" style={{ width: "14px", height: "14px", borderRadius: "50%", border: "2px solid currentColor", borderTopColor: "transparent", animation: "noidb-spin 0.8s linear infinite" }} />}
                {sending ? `쿠팡에 접수 중… ${Math.max(0, Math.floor((now - submission.startedAt) / 1000))}초`
                  : timedOut ? `⚠️ ${submissionTime(submission.startedAt)} · 접수 결과를 확인하지 못했어요`
                  : submission.status === "done" ? `✅ ${submissionTime(submission.at)}${submission.count ? ` · ${submission.count}건` : ""} 정상 접수 완료`
                  : `❌ ${submissionTime(submission.at)} · 접수 실패`}
              </strong>
              {!sending && <button type="button" onClick={() => saveSubmission(null)} aria-label="접수 기록 닫기" style={{ border: 0, background: "transparent", color: "inherit", cursor: "pointer", fontSize: "13px" }}>닫기</button>}
            </div>
            {sending && <div>{submission.count}건 · 쿠팡 탭에서 자동으로 접수하고 있어요.</div>}
            {timedOut && <div>쿠팡 '요청 목록'에서 접수됐는지 먼저 확인해 주세요. 확인 전에는 다시 누르지 마세요.</div>}
            {submission.status !== "sending" && submission.message && <div>{submission.message}</div>}
            {submission.status === "failed" && <div>목록은 비우지 않았습니다.</div>}
            <style>{"@keyframes noidb-spin{to{transform:rotate(360deg)}}"}</style>
          </div>
        );
      })()}
      {busy === "make" && (
        <p className={styles.meta} role="status">
          파일을 만들어 단종신청 폴더에 저장하는 중이에요. 끝나면 여기에 결과가 나옵니다. 다시 누르지 말고 기다려 주세요.{elapsed >= 20 ? " 평소보다 오래 걸리고 있어요. 1분이 넘으면 폴더를 먼저 확인해 주세요." : ""}
        </p>
      )}
      {makeResult && busy !== "make" && (
        <div role={makeResult.kind === "error" ? "alert" : "status"} style={{ marginTop: "8px", padding: "10px 12px", borderRadius: "8px", fontSize: "13px", lineHeight: 1.6, border: `1px solid ${MAKE_RESULT_COLORS[makeResult.kind].border}`, background: MAKE_RESULT_COLORS[makeResult.kind].background, color: MAKE_RESULT_COLORS[makeResult.kind].color }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", alignItems: "flex-start" }}>
            <strong>
              {makeResult.kind === "error" ? `❌ ${makeResult.time} 만들지 못했어요` : makeResult.kind === "warn" ? `⚠️ ${makeResult.time} 만들었지만 확인이 필요해요` : `✅ ${makeResult.time} 만들기 완료 · SKU ${makeResult.count}건`}
            </strong>
            <button type="button" onClick={() => setMakeResult(null)} aria-label="결과 닫기" style={{ border: 0, background: "transparent", color: "inherit", cursor: "pointer", fontSize: "13px" }}>닫기</button>
          </div>
          {makeResult.fileNames.length > 0 && (
            <div>저장 위치: {makeResult.folder}<br />{makeResult.fileNames.map(name => <span key={name} style={{ display: "block" }}>· {name}</span>)}</div>
          )}
          {makeResult.note && <div>{makeResult.note}</div>}
          {makeResult.kind !== "error" && !submission && <div>쿠팡에 신청한 뒤 '단종 신청 완료 · 목록 비우기'를 눌러 주세요. 저장된 파일은 아래 '단종신청 폴더 열기'로 볼 수 있어요.</div>}
        </div>
      )}
      <div style={{ marginTop: "8px" }}>
        <OpenFolderButton folder="discontinue" label="단종신청 폴더 열기" className={`softBeigeButton ${styles.fullButton}`} style={{ width: "100%" }} />
        <p className={styles.meta}><FolderInstallLink /></p>
      </div>
      {pendingRows.length > 0 && (
        <details style={{ marginTop: "10px", border: "1px solid #d8d3cc", borderRadius: "8px", padding: "6px 10px", background: "#f7f4f0" }}>
          <summary style={{ cursor: "pointer", fontWeight: 700, fontSize: "14px" }}>신청 완료 · 쿠팡 처리 대기 <span style={{ color: "#7a3b2e" }}>{pendingRows.length}건</span></summary>
          <p className={styles.meta} style={{ margin: "6px 0" }}>
            단종 신청을 마쳤지만 쿠팡 발주가능상태가 아직 '정상'인 SKU예요. 쿠팡이 처리해 상태가 바뀌면 자동으로 사라지고, 신청 후 14일이 지나도 정상이면 위 단종 신청 목록에 다시 올라옵니다.
          </p>
          <div className={`${styles.tableWrap} ${styles.copyScroll}`}>
            <table className={`${styles.table} ${styles.copyTable}`} aria-label="신청 완료 쿠팡 처리 대기">
              <thead><tr><th>SKU ID</th><th>상품명</th><th className={styles.orderableCol}>발주상태</th><th>신청일</th></tr></thead>
              <tbody>
                {pendingRows.map(row => {
                  const value = latestOrderable ? latestOrderable.orderable[row.skuId] || "파일에 없음" : row.orderableStatus || "미확인";
                  const done = latestOrderable && Boolean(latestOrderable.orderable[row.skuId]) && value !== "정상" && value !== "확인필요";
                  return (
                    <tr key={row.skuId}>
                      <td>{row.skuId}</td>
                      <td>{row.productName}</td>
                      <td className={`${styles.orderableCol} ${done ? styles.orderableDone : ""}`}>{value}{done ? " ✓" : ""}</td>
                      <td>{row.clearedAt ? row.clearedAt.slice(5, 10).replace("-", ".") : ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {codes.length > 0 && (
        <button type="button" className={`softApricotButton ${styles.fullButton}`} disabled={working || !checked.some(row => row.codes.length)} onClick={() => void markOnly()} style={{ width: "100%", marginTop: "8px" }}>
          {busy === "mark" ? "제품DB에 적는 중…" : "직접 입력한 SKU가 이미 신청한 단종이면 · 제품DB에 거래처단종만 입력"}
        </button>
      )}
    </section>
  );
}
