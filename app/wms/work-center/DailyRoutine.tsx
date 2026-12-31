"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { wmsColors } from "@/lib/wms/ui-tokens";
import SupplyStatusAuditPanel from "@/app/product-registration/SupplyStatusAuditPanel";
import WimsRegistrationImportPanel from "@/app/product-registration/WimsRegistrationImportPanel";
import DomeggookOrderPanel from "./DomeggookOrderPanel";
import WarehouseRecheckCleanup from "@/app/wms/inbound/shipments/WarehouseRecheckCleanup";
import styles from "./work-center.module.css";

/**
 * 작업센터 맨 위 '최신정보 업데이트'(2026-10-21 사용자 요청).
 * 매일·수시·며칠에 한 번 하는 일이 화면 여기저기 흩어져 있어 잊기 쉬워서 한곳에 모은다.
 * - '하기': 사이트 안에서 처리(공급상태 반영·구글시트 정리·WIMS 등록상태는 원래 화면의 같은 부품을 여기서 펼쳐 바로 실행).
 * - '업데이트'(1·3·5·6번): 확장이 그 칸만 쿠팡에서 자동으로 받아 온다. 오른쪽 위 '전체 업데이트'는 전부 차례로.
 * - '바로가기'(자동이 아직 없는 2번만): 그 일을 하는 쿠팡 화면을 새 탭으로 연다.
 * - 항목마다 마지막으로 처리한 시각을 서버에 남겨 회사·집·모바일에서 같게 보인다(하기·바로가기를 누르거나 반영·정리를 마쳤을 때).
 * - 부품은 펼칠 때만 그려 화면을 열 때 느려지지 않는다.
 */
type OrdersPayload = { file?: { base64?: string; templates?: Array<{ seq: string; base64: string }> } | null; fileOrders?: string[]; waiting?: Array<{ seq: string; line: string }>; confirmedItems?: Array<{ seq: string; line: string }> };
type RoutineId = "supply-status" | "new-orders" | "receipts" | "sheet-cleanup" | "wims" | "settlement-inbound" | "domeggook-order";
type SettlementInfo = { fileCount: number; firstDate: string; lastDate: string; uploadedAt: string } | null;
const shortDate = (ymd: string) => ymd ? `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}` : "";
const timeLabel = (iso: string) => new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit" });

export default function DailyRoutine() {
  const [open, setOpen] = useState<RoutineId | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [doneAt, setDoneAt] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);
  // 2026-12-15: 6번 입고상세내역 폴더 반영 정보(파일 수·입고 날짜 범위)
  const [settlement, setSettlement] = useState<SettlementInfo>(null);
  const [settlementBusy, setSettlementBusy] = useState(false);
  useEffect(() => {
    let active = true;
    // 2026-10-21: 마지막 처리 시각은 이 브라우저에 기억해 둔 것을 먼저 보여 주고 서버 값으로 맞춘다.
    try { const remembered = JSON.parse(window.localStorage.getItem("noidb-daily-routine-done") || "null"); if (remembered) { setDoneAt(remembered); setLoaded(true); } } catch { /* 없음 */ }
    void fetch("/api/wms/daily-routine", { cache: "no-store" }).then(async response => {
      const data = await response.json().catch(() => ({}));
      if (active && response.ok && data.ok) { setDoneAt(data.doneAt || {}); setSettlement(data.settlement || null); try { window.localStorage.setItem("noidb-daily-routine-done", JSON.stringify(data.doneAt || {})); } catch { /* 저장 못 해도 동작 */ } }
    }).catch(() => {}).finally(() => { if (active) setLoaded(true); });
    return () => { active = false; };
  }, []);
  /** 마지막 처리 시각 남기기. 화면은 바로 바꾸고 저장은 뒤에서 한다(실패해도 작업은 막지 않음). */
  const mark = useCallback((id: RoutineId) => {
    setDoneAt(current => ({ ...current, [id]: new Date().toISOString() }));
    void fetch("/api/wms/daily-routine", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }), keepalive: true })
      .then(async response => { const data = await response.json().catch(() => ({})); if (response.ok && data.ok) { setDoneAt(data.doneAt || {}); try { window.localStorage.setItem("noidb-daily-routine-done", JSON.stringify(data.doneAt || {})); } catch { /* 저장 못 해도 동작 */ } } })
      .catch(() => {});
  }, []);

  /** 6번 '처리했어요': 처리 시각을 남기면서 서버가 Drive 입고상세내역 폴더를 바로 읽어 새 엑셀을 반영한다. */
  const confirmSettlement = useCallback(async () => {
    setSettlementBusy(true);
    setNote(null);
    try {
      const response = await fetch("/api/wms/daily-routine", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "settlement-inbound" }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.error || "저장하지 못했습니다.");
      setDoneAt(data.doneAt || {});
      setSettlement(data.settlement || null);
      try { window.localStorage.setItem("noidb-daily-routine-done", JSON.stringify(data.doneAt || {})); } catch { /* 저장 못 해도 동작 */ }
      const info = data.settlement as SettlementInfo;
      const range = info?.lastDate ? ` · ${shortDate(info.firstDate)}~${shortDate(info.lastDate)} 입고까지 반영` : "";
      if (data.settlementError) setNote({ text: `처리 시각은 남겼지만 입고상세내역 폴더를 읽지 못했습니다. (${data.settlementError})`, error: true });
      else if (data.settlementChanged) setNote({ text: `새 입고상세내역 파일을 반영했습니다${range}. 입고결과의 가짜 미납이 자동으로 빠집니다.` });
      else setNote({ text: `처리 시각을 남겼습니다. 폴더에 새 파일은 없었어요${range}. 받은 엑셀을 구글드라이브 쿠팡데이터 → 입고상세내역 폴더에 넣었는지 확인해 주세요.` });
    } catch (error) {
      setNote({ text: error instanceof Error ? error.message : "저장하지 못했습니다.", error: true });
    } finally {
      setSettlementBusy(false);
    }
  }, []);

  // 2026-10-23: 확장 'WIMS 전체를 NOID-B로 전송'이 열어 준 주소(?open=wims)는 WIMS 칸을 바로 펼쳐 전송 내용을 받는다.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("open") !== "wims") return;
    setOpen("wims");
    mark("wims");
    const timer = window.setTimeout(() => document.getElementById("routine-wims")?.scrollIntoView({ block: "start" }), 150);
    return () => window.clearTimeout(timer);
  }, [mark]);

  // 2026-12-18 매일 자동 업데이트(1차: 3번 입고결과·5번 WIMS). 확장(1.5.3+)이 쿠팡 탭 하나로 차례대로 실행하고 단계별 결과를 돌려준다.
  // 성공한 단계는 마지막 처리 시각을 남긴다. 로그인이 풀려 있으면 확장이 쿠팡 탭에서 로그인을 기다렸다가 이어서 한다.
  const [auto, setAuto] = useState<Partial<Record<RoutineId, { status: string; text: string }>>>({});
  const [autoRunning, setAutoRunning] = useState(false);
  // 2026-12-22 사용자 요청: 업데이트가 돌고 있는지 알 수 있게 칸마다 경과 시간·마지막 변화·N/M 막대·멈춤 의심 안내를 보여 준다(화면만 계산, 확장 변경 없음).
  const progressRef = useRef<Partial<Record<RoutineId, { status: string; text: string; startedAt: number; changedAt: number }>>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const nowMs = Date.now();
    for (const key of Object.keys(progressRef.current) as RoutineId[]) if (!auto[key]) delete progressRef.current[key];
    for (const [key, value] of Object.entries(auto) as Array<[RoutineId, { status: string; text: string }]>) {
      const before = progressRef.current[key];
      if (!before || before.status === "done" || before.status === "error") progressRef.current[key] = { status: value.status, text: value.text, startedAt: nowMs, changedAt: nowMs };
      else if (before.status !== value.status || before.text !== value.text) progressRef.current[key] = { ...before, status: value.status, text: value.text, changedAt: nowMs };
    }
    setNowTick(nowMs);
  }, [auto]);
  const anyActive = Object.values(auto).some(value => value && value.status !== "done" && value.status !== "error" && value.status !== "confirm");
  useEffect(() => {
    if (!anyActive) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [anyActive]);
  const [supplyAutoApply, setSupplyAutoApply] = useState(false);
  // 1번 자동 반영이 끝나면 4번 구글시트 정리의 옮길 행 목록을 펼쳐 보여 준다(첫 주는 보기만, 옮기기는 직접).
  const onSupplyAutoResult = useCallback((result: { ok: boolean; text: string }) => {
    setSupplyAutoApply(false);
    setAuto(current => ({ ...current, "supply-status": { status: result.ok ? "done" : "error", text: result.text } }));
    if (!result.ok) return;
    mark("supply-status");
    setAuto(current => ({ ...current, "sheet-cleanup": { status: "confirm", text: "옮길 행 목록을 읽는 중입니다." } }));
    setRunKey(value => value + 1);
    setOpen("sheet-cleanup");
  }, [mark]);
  // 4번 안내는 자동 업데이트가 펼친 경우에만 바꾼다(직접 누른 정리는 원래대로 위쪽 알림만).
  const setSheetAuto = (status: string, text: string) => setAuto(current => current["sheet-cleanup"] ? { ...current, "sheet-cleanup": { status, text } } : current);
  // 2번: 확인 단계 없이 확장이 발주수량 그대로 자동 확정한다. 수량 이상인 발주서만 멈추고(ordersWaiting), 확정한 목록은 남겨 둔다(ordersConfirmed).
  const [ordersWaiting, setOrdersWaiting] = useState<Array<{ seq: string; line: string }>>([]);
  const [ordersConfirmed, setOrdersConfirmed] = useState<{ at: string; items: Array<{ seq: string; line: string }> } | null>(() => {
    if (typeof window === "undefined") return null;
    try { return JSON.parse(window.localStorage.getItem("noidb-orders-confirmed-last") || "null"); } catch { return null; }
  });
  const autoRequestRef = useRef("");
  const autoRepliedRef = useRef(false);
  // 확장이 방금 갱신돼 연결이 끊겼으면 화면을 한 번 자동 새로고침하고 같은 업데이트를 이어서 실행한다(사용자가 F5를 누르지 않게).
  const lastStartRef = useRef<{ ids?: RoutineId[]; options?: Record<string, unknown> } | null>(null);
  const reloadAndRetryRef = useRef<() => boolean>(() => false);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const m = event.data as { type?: string; requestId?: string; step?: string; status?: string; text?: string; accepted?: boolean; error?: string };
      if (!m?.requestId || m.requestId !== autoRequestRef.current) return;
      autoRepliedRef.current = true;
      if (m.type === "NOIDB_DAILY_ACK") {
        if (!m.accepted) {
          if (/확장 연결이 없습니다/.test(m.error || "") && reloadAndRetryRef.current()) return;
          setAutoRunning(false); setNote({ text: m.error || "확장이 자동 업데이트를 시작하지 못했습니다.", error: true });
        }
        return;
      }
      if (m.type !== "NOIDB_DAILY_STATUS") return;
      if (m.step === "all") {
        setAutoRunning(false);
        setNote({ text: m.status === "finished" ? "업데이트를 마쳤습니다." : "업데이트 중 실패한 단계가 있습니다. 각 칸의 이유를 확인해 주세요.", error: m.status !== "finished" });
        return;
      }
      const step = (m.step === "settlement" ? "settlement-inbound" : m.step === "supply" ? "supply-status" : m.step === "orders" ? "new-orders" : m.step) as RoutineId;
      // 1번은 확장이 읽은 전체 SKU를 드라이브에 파일로 저장한 뒤, 1번 칸을 열어 기존 '최신파일 확인'으로 자동 반영한다.
      const supplyRows = (m as { result?: { payload?: { rows?: unknown } } }).result?.payload?.rows;
      if (step === "supply-status" && m.status === "done" && Array.isArray(supplyRows)) {
        setAuto(current => ({ ...current, [step]: { status: "working", text: `[2단계 드라이브에 파일 저장 중] ${m.text || ""}` } }));
        void fetch("/api/wms/supply-status/auto-file", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rows: supplyRows }) })
          .then(async response => {
            const data = await response.json().catch(() => ({}));
            if (autoRequestRef.current !== m.requestId) return; // 중단했으면 반영하지 않는다
            if (!response.ok || !data.ok) throw new Error(data.error || "상품공급상태 파일을 저장하지 못했습니다.");
            setAuto(current => ({ ...current, [step]: { status: "working", text: `[3단계 제품DB 반영 확인 중] ${data.fileName} 저장 완료` } }));
            setSupplyAutoApply(true);
            setRunKey(value => value + 1);
            setOpen("supply-status");
          })
          .catch(error => setAuto(current => ({ ...current, [step]: { status: "error", text: error instanceof Error ? error.message : "저장하지 못했습니다." } })));
        return;
      }
      // 2번은 확장이 발주확정한 뒤 받은 발주서 zip을 서버가 드라이브에 저장·반영하고 발주묶음까지 만든다.
      // 일부 확정이 실패해도 받은 파일은 반영한다(실패 이유는 함께 보여 줌).
      const ordersPayload = (m as { result?: { payload?: OrdersPayload } }).result?.payload;
      if (step === "new-orders" && (m.status === "done" || m.status === "error") && ordersPayload) {
        setOrdersWaiting(ordersPayload.waiting || []);
        if (ordersPayload.confirmedItems?.length) {
          const record = { at: new Date().toLocaleString("ko-KR"), items: ordersPayload.confirmedItems };
          setOrdersConfirmed(record);
          try { window.localStorage.setItem("noidb-orders-confirmed-last", JSON.stringify(record)); } catch { /* 저장 공간 부족은 무시 */ }
        }
        const failText = m.status === "error" ? ` · 실패: ${m.text || ""}` : "";
        if (!ordersPayload.file?.base64) {
          setAuto(current => ({ ...current, [step]: { status: m.status === "done" ? "done" : "error", text: `${m.text || ""}${failText}` } }));
          if (m.status === "done") mark(step);
          return;
        }
        setAuto(current => ({ ...current, [step]: { status: "working", text: "발주서 파일 반영·발주묶음 만드는 중…" } }));
        void fetch("/api/wms/purchase-orders-auto", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ base64: ordersPayload.file.base64, purchaseOrderNumbers: ordersPayload.fileOrders || [], templates: ordersPayload.file.templates || [] }) })
          .then(async response => {
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.ok) throw new Error(data.error || "발주서를 반영하지 못했습니다.");
            const bundles = [...(data.created || []).map((t: string) => `새 묶음 ${t}`), ...(data.merged || []).map((t: string) => `합침 ${t}`)];
            const text = `${m.text || ""} · 새 발주서 ${data.added}건 반영${bundles.length ? ` · ${bundles.join(", ")}` : " · 새로 묶을 발주서 없음"}${data.missing?.length ? ` · 못 읽은 발주서 ${data.missing.join(", ")}` : ""}${data.templatesSaved ? ` · 업로드 양식 ${data.templatesSaved}개 저장` : ""}${data.templateErrors?.length ? ` · 양식 저장 실패 ${data.templateErrors.join(", ")}` : ""}${failText}`;
            setAuto(current => ({ ...current, [step]: { status: m.status === "done" ? "done" : "error", text } }));
            if (m.status === "done") mark(step);
          })
          .catch(error => setAuto(current => ({ ...current, [step]: { status: "error", text: `${error instanceof Error ? error.message : "반영하지 못했습니다."}${failText}` } })));
        return;
      }
      // 6번은 확장이 읽어 온 표를 서버에 합친 뒤에 완료로 보여 준다.
      const table = (m as { result?: { payload?: unknown } }).result?.payload;
      if (step === "settlement-inbound" && m.status === "done" && table) {
        setAuto(current => ({ ...current, [step]: { status: "working", text: `${m.text || ""} · 저장 중…` } }));
        void fetch("/api/wms/daily-routine", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "settlement-inbound", table }) })
          .then(async response => {
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.ok) throw new Error(data.error || "입고상세내역을 저장하지 못했습니다.");
            setDoneAt(data.doneAt || {}); setSettlement(data.settlement || null);
            try { window.localStorage.setItem("noidb-daily-routine-done", JSON.stringify(data.doneAt || {})); } catch { /* 저장 못 해도 동작 */ }
            setAuto(current => ({ ...current, [step]: { status: "done", text: `${m.text || ""} · 입고결과 가짜 미납에 반영` } }));
          })
          .catch(error => setAuto(current => ({ ...current, [step]: { status: "error", text: error instanceof Error ? error.message : "저장하지 못했습니다." } })));
        return;
      }
      setAuto(current => ({ ...current, [step]: { status: m.status || "", text: m.text || "" } }));
      if (m.status === "done") mark(step);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [mark]);
  // 2026-12-22: 확장의 '모두 끝났어요' 신호가 사라지면 버튼이 계속 회색이던 문제. 진행 중이면 확장에 주기적으로 물어보고, 확장이 쉬고 있다고 하면 잠금을 푼다.
  useEffect(() => {
    if (!autoRunning) return;
    const onPong = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const m = event.data as { type?: string; ok?: boolean; running?: unknown };
      if (m?.type !== "NOIDB_DAILY_PONG") return;
      if (m.ok === false || m.running === null) setAutoRunning(false);
    };
    window.addEventListener("message", onPong);
    const timer = window.setInterval(() => window.postMessage({ type: "NOIDB_DAILY_PING" }, window.location.origin), 8000);
    return () => { window.removeEventListener("message", onPong); window.clearInterval(timer); };
  }, [autoRunning]);
  // 확장에 보내는 단계 이름(6번은 'settlement')과 화면 칸 id
  const AUTO_STEPS: Array<{ step: string; id: RoutineId }> = [{ step: "supply", id: "supply-status" }, { step: "orders", id: "new-orders" }, { step: "receipts", id: "receipts" }, { step: "wims", id: "wims" }, { step: "settlement", id: "settlement-inbound" }];
  // 2026-12-18 사용자 요청: 오른쪽 위 '전체 업데이트'(매주 월요일)는 전부, 칸마다 '업데이트'는 그 칸만 실행한다.
  const startAuto = useCallback((onlyIds?: RoutineId[], options?: Record<string, unknown>) => {
    const targets = onlyIds?.length ? AUTO_STEPS.filter(item => onlyIds.includes(item.id)) : AUTO_STEPS;
    if (!targets.length) return;
    const requestId = `daily_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    autoRequestRef.current = requestId;
    autoRepliedRef.current = false;
    lastStartRef.current = { ids: onlyIds, options };
    setAutoRunning(true);
    setNote({ text: `${onlyIds?.length ? "업데이트" : "전체 업데이트"}를 시작합니다. 쿠팡 탭이 열리고 끝나면 이 화면으로 돌아옵니다.` });
    setAuto(Object.fromEntries(targets.map(item => [item.id, { status: "waiting", text: targets.length > 1 ? "차례를 기다리는 중" : "확장에 요청을 보내는 중" }])));
    // 2026-12-18 사용자 결정: 6번은 주 1회(월요일 정기 업데이트)라 누락 없게 항상 최근 31일 전부 읽는다(확장 기본값).
    window.postMessage({ type: "NOIDB_DAILY_RUN", requestId, steps: targets.map(item => item.step), options }, window.location.origin);
    // 확장이 없거나 옛 버전이면 응답이 없다.
    window.setTimeout(() => {
      if (autoRequestRef.current !== requestId) return;
      if (autoRepliedRef.current) return;
      if (reloadAndRetryRef.current()) return;
      setAutoRunning(false);
      setAuto({});
      setNote({ text: "크롬 확장 'NOID-B 서플라이허브 연결'이 응답하지 않습니다. 이 페이지를 F5로 새로고침한 뒤 다시 눌러 주세요.", error: true });
    }, 8000);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 2026-12-31 사용자 요청: 잘못 눌렀을 때 '중단'. 화면은 바로 멈추고, 확장에는 진행 중인 쿠팡 탭을 닫으라고 알린다.
  const stopAuto = useCallback(() => {
    const requestId = autoRequestRef.current;
    autoRequestRef.current = "";
    try { window.sessionStorage.removeItem("noidbDailyRetry"); } catch { /* 무시 */ }
    setAutoRunning(false);
    setAuto({});
    setSupplyAutoApply(false);
    let answered = false;
    const onStopped = (event: MessageEvent) => {
      if (event.source === window && event.data?.type === "NOIDB_DAILY_STOPPED" && event.data.requestId === requestId) answered = true;
    };
    window.addEventListener("message", onStopped);
    window.postMessage({ type: "NOIDB_DAILY_STOP", requestId }, window.location.origin);
    setNote({ text: "중단하는 중…" });
    window.setTimeout(() => {
      window.removeEventListener("message", onStopped);
      setNote(answered ? { text: "업데이트를 중단했습니다. 이미 끝난 처리(발주확정 등)는 그대로입니다." } : { text: "화면은 중단했지만 확장이 응답하지 않았습니다. 업데이트가 열어 둔 쿠팡 탭을 닫아 주세요.", error: true });
    }, 2000);
  }, []);

  reloadAndRetryRef.current = () => {
    try {
      if (window.sessionStorage.getItem("noidbDailyRetry")) return false; // 이미 한 번 다시 시도함
      window.sessionStorage.setItem("noidbDailyRetry", JSON.stringify({ ...(lastStartRef.current || {}), at: Date.now() }));
      setNote({ text: "확장 연결이 끊겨 화면을 자동으로 새로고침하고 이어서 실행합니다…" });
      window.setTimeout(() => window.location.reload(), 600);
      return true;
    } catch { return false; }
  };
  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem("noidbDailyRetry");
      if (!raw) return;
      const saved = JSON.parse(raw) as { ids?: RoutineId[]; options?: Record<string, unknown>; at?: number };
      if (!saved.at || Date.now() - saved.at > 60000) { window.sessionStorage.removeItem("noidbDailyRetry"); return; }
      const timer = window.setTimeout(() => { startAuto(saved.ids, saved.options); window.setTimeout(() => window.sessionStorage.removeItem("noidbDailyRetry"), 15000); }, 1500);
      return () => window.clearTimeout(timer);
    } catch { /* 무시 */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 7번이 확장 연결을 새로 맺으려고 화면을 다시 불렀다면, 다시 불린 뒤 자동으로 7번을 이어서 시작한다.
  useEffect(() => {
    try {
      if (window.localStorage.getItem("noidbDomeList")) setOpen(prev => prev || "domeggook-order");
      if (window.sessionStorage.getItem("noidbDomeRetry") === "1") { setDomeKey(value => value + 1); setOpen("domeggook-order"); }
    } catch { /* 무시 */ }
  }, []);
  // '새로고침'·'정리행 미리보기'를 다시 누르면 같은 칸을 처음부터 다시 실행한다(부품을 새로 그림).
  const [runKey, setRunKey] = useState(0);
  const [domeKey, setDomeKey] = useState(0);
  const items: Array<{ id: RoutineId; title: string; summary: string; label: string; rerun?: boolean; shortcut?: string; siteLink?: string; body?: ReactNode; onDo?: () => void; busy?: boolean; extra?: string }> = [
    {
      id: "supply-status", title: "상품공급상태 최신파일 반영",
      summary: "쿠팡에서 상품공급상태 파일을 받아 G드라이브에 올린 뒤, 제품DB·비관리SKU 탭 발주가능상태를 맞춥니다.",
      shortcut: "https://supplier.coupang.com/plan/ticket",
      // 2026-10-21: '새로고침'이 곧 '최신파일 확인하기' — 누르면 바로 확인하고 결과(반영할 항목)만 보여 준다.
      label: "새로고침", rerun: true,
      body: <SupplyStatusAuditPanel key={runKey} headless autoRun autoApply={supplyAutoApply} onAutoResult={onSupplyAutoResult} onAudited={() => mark("supply-status")} onApplied={() => mark("supply-status")} />,
    },
    {
      id: "new-orders", title: "신규발주서 다운로드·발주확정",
      summary: "'업데이트'를 누르면 쿠팡 새 발주서(매입용 제외)를 발주수량 그대로 확정하고, 발주서 파일을 받아 발주묶음까지 만듭니다. 쉽먼트는 하지 않습니다.",
      shortcut: "https://supplier.coupang.com/po-web/purchase/order/list",
      label: "발주서작업", siteLink: "/wms/logistics/new-orders",
    },
    {
      id: "receipts", title: "입고결과 가져오기",
      summary: "'업데이트'를 누르면 쿠팡 쉽먼트 화면에서 입고결과를 자동으로 가져옵니다. '결과보기'에서 입고결과를 처리합니다.",
      shortcut: "https://supplier.coupang.com/ibs/asn/active",
      label: "결과보기", siteLink: "/wms/vendor-orders?tab=results",
    },
    {
      id: "sheet-cleanup", title: "구글시트 정리",
      summary: "제품DB·비관리SKU 탭 사이에 옮길 행(단종 → 비관리SKU, 재고있음 → 제품DB)을 정리합니다.",
      // 2026-10-21: 누르면 바로 정리할 행 목록을 보여 준다.
      label: "정리행 미리보기", rerun: true,
      body: <WarehouseRecheckCleanup key={runKey} embedded autoLoad onClose={() => setOpen(null)} onDone={(text, isError) => { setNote({ text, error: isError }); setSheetAuto(isError ? "error" : "done", isError ? text : "시트 정리를 마쳤습니다."); if (!isError) { mark("sheet-cleanup"); setOpen(null); } }}
        onLoaded={(moves, fills, blocked) => {
          if (blocked) setSheetAuto("error", "목록 위의 빨간 안내를 확인해 주세요. 지금은 정리할 수 없습니다.");
          else if (!moves && !fills) setSheetAuto("done", "옮길 행이 없습니다. 누를 것이 없어요.");
          else setSheetAuto("confirm", `아래 분홍색 '정리 실행' 버튼을 눌러 주세요(옮길 행 ${moves}건${fills ? ` · 채울 칸 ${fills}칸` : ""}). 목록이 안 보이면 '정리행 미리보기'를 누르세요.`);
        }} />,
    },
    {
      id: "wims", title: "WIMS 상품등록상태 확인",
      summary: "'업데이트'를 누르면 WIMS 등록 결과를 자동으로 가져옵니다.",
      label: "결과보기",
      body: <WimsRegistrationImportPanel />,
    },
    {
      // 2026-12-15 사용자 요청: 쉽먼트 마감 기록에 입고 0건으로 찍힌 가짜 미납을 걸러 내려면 정산 입고상세내역 엑셀을 주기적으로 넣어야 한다.
      id: "settlement-inbound", title: "입고상세내역 다운",
      summary: "'업데이트'를 누르면 쿠팡 입고상세내역(최근 31일)을 자동으로 읽어 반영합니다. 엑셀을 직접 폴더에 넣었다면 '처리했어요'를 누르세요. 입고결과에서 실제로 들어온 상품의 가짜 미납이 자동으로 빠집니다.",
      shortcut: "https://supplier.coupang.com/scm/receive/detail",
      label: settlementBusy ? "폴더 확인 중…" : "처리했어요", onDo: () => void confirmSettlement(), busy: settlementBusy,
      extra: settlement?.fileCount ? `폴더 파일 ${settlement.fileCount}개${settlement.lastDate ? ` · ${shortDate(settlement.firstDate)}~${shortDate(settlement.lastDate)} 입고까지 반영` : ""}` : undefined,
    },
    {
      // 2026-12-19 사용자 요청: 도매꾹 주문이 들어오면 누르는 7번. 도매꾹에서 주문 엑셀을 받아 한진 업로드 파일까지 만든다(한진 출력·송장 입력·발송처리는 이어서 추가).
      id: "domeggook-order", title: "도매꾹 발주서 처리",
      summary: "가져온 주문은 계속 남아 있습니다. '발주가져오기'는 새 주문이 있을 때만 다시 가져옵니다. 발송할 주문만 체크하고 '발송처리'를 누르세요.",
      label: "발주가져오기", onDo: () => { setDomeKey(value => value + 1); setOpen("domeggook-order"); },
      body: <DomeggookOrderPanel key={domeKey} autoCheck={domeKey > 0} onDone={() => mark("domeggook-order")} />,
    },
  ];

  return (
    <section aria-label="최신정보 업데이트" className={styles.panel}>
      <div className={styles.panelHead}>
        <h2 className={styles.panelTitle}>최신정보 업데이트</h2>
        {autoRunning
          ? <button type="button" className="softPinkButton" onClick={stopAuto}>업데이트 중단</button>
          : <button type="button" className={styles.btnInk} onClick={() => startAuto()}>전체 업데이트</button>}
      </div>
      {note && <p role={note.error ? "alert" : "status"} className={styles.panelNote} style={{ color: note.error ? "#a33" : "#3f574b" }}>{note.text}</p>}
      <div className={styles.rtList}>
        {items.map((item, index) => {
          const isOpen = open === item.id;
          // 2026-12-18: 자동으로 받을 수 있는 칸(1·3·5·6)은 '바로가기' 대신 그 칸만 받는 '업데이트' 버튼. 2번처럼 자동이 없는 칸만 바로가기.
          const canAuto = AUTO_STEPS.some(step => step.id === item.id);
          // 2026-12-24 버튼은 두 가지 모양만: 큰 동작(윤곽선+강조색)과 보조(회색). 한 칸에 버튼이 하나뿐이면 큰 동작.
          const mainClass = styles.btnSage;
          const sideButton = canAuto
            ? <button type="button" className={styles.btnBeige} disabled={autoRunning} onClick={() => startAuto([item.id])}>{autoRunning && auto[item.id] && auto[item.id]?.status !== "done" && auto[item.id]?.status !== "error" ? "업데이트 중…" : "업데이트"}</button>
            : item.shortcut
              ? <a className={styles.btnBeige} href={item.shortcut} target="_blank" rel="noreferrer" onClick={() => { if (!item.onDo) mark(item.id); }}>바로가기</a>
              : null;
          // 하기: 사이트 화면으로 이동(siteLink) 또는 이 자리에서 펼치기(body)
          const doButton = item.onDo
            ? <button type="button" className={mainClass} disabled={item.busy} onClick={item.onDo}>{item.label}</button>
            : item.siteLink
            ? <Link className={mainClass} href={item.siteLink} onClick={() => mark(item.id)}>{item.label}</Link>
            : item.rerun
              ? <button type="button" className={mainClass} onClick={() => { setRunKey((value) => value + 1); setOpen(item.id); }}>{item.label}</button>
              : <button type="button" className={mainClass} aria-expanded={isOpen} onClick={() => { if (!isOpen) mark(item.id); setOpen(isOpen ? null : item.id); }}>{isOpen ? "접기" : item.label}</button>;
          return (
            <article key={item.id} id={`routine-${item.id}`} className={styles.rtItem}>
              <div className={styles.rtRow}>
                <span className={`${styles.rtNum} ${[styles.rtNum1, styles.rtNum2, styles.rtNum3][index % 3]}`}>{index + 1}</span>
                <div className={styles.rtMain}>
                  <div className={styles.rtTitleLine}>
                    <strong className={styles.rtTitle}>{item.title}</strong>
                  </div>
                  <span className={styles.rtMeta}>
                    {!loaded ? "마지막 처리 확인 중…" : doneAt[item.id] ? `마지막 처리 ${timeLabel(doneAt[item.id])}` : "마지막 처리 기록 없음"}
                  </span>
                  {item.extra && <span className={styles.rtMeta}>{item.extra}</span>}
                  {auto[item.id] && <span role={auto[item.id]?.status === "error" ? "alert" : "status"} style={{ display: "block", fontSize: 12, marginTop: 2, fontWeight: 700, color: auto[item.id]?.status === "error" || auto[item.id]?.status === "login" ? "#a33" : "#3f574b" }}>자동: {auto[item.id]?.status === "done" ? "완료 · " : auto[item.id]?.status === "error" ? "실패 · " : ""}{auto[item.id]?.text}</span>}
                  {auto[item.id] && auto[item.id]?.status !== "done" && auto[item.id]?.status !== "error" && auto[item.id]?.status !== "confirm" && (() => {
                    const info = progressRef.current[item.id];
                    if (!info) return null;
                    const sec = (ms: number) => { const total = Math.max(0, Math.floor(ms / 1000)); return total >= 60 ? `${Math.floor(total / 60)}분 ${total % 60}초` : `${total}초`; };
                    const match = /([\d,]+)\s*\/\s*([\d,]+)/.exec(info.text || "");
                    const done = match ? Number(match[1].replace(/,/g, "")) : 0;
                    const total = match ? Number(match[2].replace(/,/g, "")) : 0;
                    const waitingLogin = info.status === "login";
                    const stuckMs = item.id === "settlement-inbound" ? 3 * 60000 : 5 * 60000;
                    const quiet = nowTick - info.changedAt;
                    const stuck = info.status === "working" && quiet > stuckMs;
                    return (
                      <span style={{ display: "block", marginTop: 3 }}>
                        {total > 0 && done <= total && (
                          <span aria-hidden style={{ display: "block", height: 6, borderRadius: 3, background: "#e5dace", overflow: "hidden", maxWidth: 260 }}>
                            <span style={{ display: "block", height: "100%", width: `${Math.min(100, Math.round((done / total) * 100))}%`, background: "#3f574b" }} />
                          </span>
                        )}
                        <span style={{ display: "block", fontSize: 11, color: wmsColors.muted, marginTop: 2 }}>
                          {info.status === "waiting" ? (Object.keys(auto).length > 1 ? "앞 단계가 끝나길 기다리는 중" : "확장의 응답을 기다리는 중(끊겼으면 자동으로 새로고침)") : `진행 중 · 시작한 지 ${sec(nowTick - info.startedAt)}${total > 0 ? ` · ${done}/${total}` : ""}`}{info.status === "working" ? ` · 마지막 변화 ${sec(quiet)} 전` : ""}
                        </span>
                        {waitingLogin && <span style={{ display: "block", fontSize: 12, fontWeight: 700, color: "#a33", marginTop: 2 }}>쿠팡 탭에서 로그인해 주세요. 로그인하면 이어서 진행합니다.</span>}
                        {stuck && <span role="alert" style={{ display: "block", fontSize: 12, fontWeight: 700, color: "#a33", marginTop: 2 }}>멈춘 것 같아요. {sec(quiet)}째 변화가 없습니다. 쿠팡 탭이 열려 있는지 확인하고, 계속 그대로면 이 화면을 F5로 새로고침한 뒤 '업데이트'를 다시 눌러 주세요.</span>}
                      </span>
                    );
                  })()}
                  {item.id === "new-orders" && ordersWaiting.length > 0 && (
                    <span role="alert" style={{ display: "block", marginTop: 6, padding: "8px 10px", border: "1px solid #e5b4b4", borderRadius: 8, background: "#fff" }}>
                      <span style={{ display: "block", fontSize: 12, fontWeight: 700, color: "#a33" }}>수량이 이상해서 자동 확정하지 않은 발주서 {ordersWaiting.length}건 (쿠팡에서 직접 확인해 주세요)</span>
                      {ordersWaiting.map(order => <span key={order.seq} style={{ display: "block", fontSize: 12, color: wmsColors.muted }}>{order.line}</span>)}
                    </span>
                  )}
                  {item.id === "new-orders" && ordersConfirmed && ordersConfirmed.items.length > 0 && (
                    <details style={{ marginTop: 6, fontSize: 12, color: wmsColors.muted }}>
                      <summary style={{ cursor: "pointer", fontWeight: 700, color: wmsColors.ink }}>마지막 자동 발주확정 {ordersConfirmed.items.length}건 ({ordersConfirmed.at})</summary>
                      {ordersConfirmed.items.map(order => <span key={order.seq} style={{ display: "block" }}>{order.line}</span>)}
                    </details>
                  )}
                  {canAuto && item.shortcut && auto[item.id]?.status === "error" && <a href={item.shortcut} target="_blank" rel="noreferrer" className={`${styles.btnBeige} ${styles.btnSmall}`} style={{ marginTop: 6 }}>쿠팡 화면 직접 열기</a>}
                </div>
                <div className={styles.rtActions}>
                  {doButton}
                  {sideButton}
                </div>
              </div>
              {isOpen && item.body && (
                <div style={{ marginTop: 12 }}>
                  {item.body}
                  {item.id === "supply-status" && (
                    <button type="button" className={styles.btnBeige} style={{ width: "100%", marginTop: 8 }} onClick={() => setOpen(null)}>닫기</button>
                  )}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
