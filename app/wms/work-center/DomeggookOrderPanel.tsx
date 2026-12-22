"use client";

import { useEffect, useRef, useState } from "react";

/**
 * 7번 '도매꾹 발주서 처리'. 두 버튼으로 나뉜다.
 * ① 주문 확인: 확장이 도매꾹에서 주문 엑셀을 받아 오면 서버가 읽어 목록만 보여 준다(파일 안 만듦). 목록은 이 PC 브라우저에 기억한다.
 * ② 발송처리: 체크한 주문만 한진 업로드 파일로 만들고 → 한진 송장 자동 출력(hanjinauto:run) → 송장번호를 드라이브에서 읽기 → 송장 파일 생성 → 확장이 도매꾹에 송장 입력·발송처리.
 */
type OrderRow = { orderNo: string; receiver: string; itemName: string; totalQuantity: number };
type Prepared = {
  ok: boolean; error?: string; orderCount?: number; lineCount?: number; message?: string;
  orders?: OrderRow[]; problems?: string[]; fileName?: string; driveSaved?: boolean; driveFileName?: string; driveWarning?: string;
};
type SavedList = { savedAt: string; csvBase64: string; orders: OrderRow[]; problems: string[]; unchecked: string[] };
const STORE_KEY = "noidbDomeList";
const REMOVED_KEY = "noidbDomeRemoved"; // 사용자가 '처리완료'로 제거했거나 도매꾹에서 이미 발송된 주문번호
function loadRemoved(): string[] {
  try { const raw = window.localStorage.getItem(REMOVED_KEY); const list = raw ? JSON.parse(raw) : []; return Array.isArray(list) ? list.map(String) : []; } catch { return []; }
}
function saveRemoved(list: string[]) {
  try { window.localStorage.setItem(REMOVED_KEY, JSON.stringify([...new Set(list)].slice(-500))); } catch { /* 무시 */ }
}

function loadSaved(): SavedList | null {
  try { const raw = window.localStorage.getItem(STORE_KEY); return raw ? JSON.parse(raw) as SavedList : null; } catch { return null; }
}

export default function DomeggookOrderPanel({ onDone, autoCheck }: { onDone?: () => void; autoCheck?: boolean }) {
  const [status, setStatus] = useState<"idle" | "working" | "done" | "error">("idle");
  const [text, setText] = useState("");
  const [saved, setSaved] = useState<SavedList | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [stage, setStage] = useState<"list" | "check" | "print" | "ship" | "end">("list");
  const [debugText, setDebugText] = useState("");
  const wantedRef = useRef<string[]>([]);
  const requestRef = useRef("");
  const ackRef = useRef(false);
  const savedRef = useRef<SavedList | null>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const checkedRef = useRef<Record<string, boolean>>({});
  checkedRef.current = checked;

  const applySaved = (value: SavedList | null) => {
    savedRef.current = value;
    setSaved(value);
    const map: Record<string, boolean> = {};
    (value?.orders || []).forEach(order => { map[order.orderNo] = !(value?.unchecked || []).includes(order.orderNo); });
    setChecked(map);
  };
  const persistChecks = (map: Record<string, boolean>) => {
    setChecked(map);
    const current = savedRef.current;
    if (!current) return;
    const next = { ...current, unchecked: current.orders.filter(order => !map[order.orderNo]).map(order => order.orderNo) };
    savedRef.current = next;
    try { window.localStorage.setItem(STORE_KEY, JSON.stringify(next)); } catch { /* 무시 */ }
  };

  const [removedCount, setRemovedCount] = useState(0);
  // 목록에서 주문을 빼고(처리완료 표시) 기억해 둔다. 다음 '발주가져오기'에서도 다시 나타나지 않는다.
  const removeOrders = (nos: string[]) => {
    const current = savedRef.current;
    if (!current || !nos.length) return;
    const removed = [...loadRemoved(), ...nos];
    saveRemoved(removed); setRemovedCount(new Set(removed).size);
    const orders = current.orders.filter(order => !nos.includes(order.orderNo));
    const next = { ...current, orders, unchecked: current.unchecked.filter(no => !nos.includes(no)) };
    try { window.localStorage.setItem(STORE_KEY, JSON.stringify(next)); } catch { /* 무시 */ }
    applySaved(next);
    setStatus("done"); setText(`${nos.length}건을 목록에서 뺐습니다(처리완료로 표시).`);
  };
  const restoreRemoved = () => {
    saveRemoved([]); setRemovedCount(0);
    try { window.localStorage.removeItem(STORE_KEY); } catch { /* 무시 */ }
    applySaved(null); setStatus("done"); setText("제거했던 주문 기록을 지웠습니다. 위 '발주가져오기'로 다시 가져오세요.");
  };

  const startCheck = () => {
    setStage("check"); setStatus("working"); setDebugText("");
    setText("도매꾹에 주문 엑셀을 요청합니다…");
    const requestId = `dome_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    requestRef.current = requestId;
    ackRef.current = false;
    window.postMessage({ type: "NOIDB_DOME_RUN", requestId, step: "download" }, window.location.origin);
    window.setTimeout(() => {
      if (ackRef.current) return;
      let pong: { version?: string } | null = null;
      const onPong = (event: MessageEvent) => {
        if (event.source === window && event.origin === window.location.origin && (event.data as { type?: string })?.type === "NOIDB_DAILY_PONG") pong = event.data as { version?: string };
      };
      window.addEventListener("message", onPong);
      window.postMessage({ type: "NOIDB_DAILY_PING" }, window.location.origin);
      window.setTimeout(() => {
        window.removeEventListener("message", onPong);
        if (ackRef.current) return;
        const version = (pong as { version?: string } | null)?.version;
        const message = version
          ? `크롬 확장이 아직 옛 버전(${version})입니다. 1~2분 뒤 이 페이지를 Ctrl+F5로 새로고침하고 다시 눌러 주세요.`
          : "크롬 확장 'NOID-B 서플라이허브 연결'이 이 화면과 연결되어 있지 않습니다. 이 페이지를 Ctrl+F5로 새로고침한 뒤 다시 눌러 주세요.";
        try {
          if (!window.sessionStorage.getItem("noidbDomeRetry")) { window.sessionStorage.setItem("noidbDomeRetry", "1"); setText("확장 연결을 새로 맺는 중…"); window.location.reload(); return; }
        } catch { /* 저장소 없으면 안내만 */ }
        setStatus("error"); setStage("list"); setText(message);
        void Promise.reject(new Error(`도매꾹 확장 진단: DOME 응답 없음, DAILY 응답 ${pong ? "있음(" + JSON.stringify(pong).slice(0, 120) + ")" : "전혀 없음"}`));
      }, 2500);
    }, 8000);
  };

  // 새로고침: 저장된 목록이 있으면 도매꾹 화면의 주문번호만 훑어 새 주문이 있을 때만 엑셀을 새로 받는다.
  const startRefresh = () => {
    if (!savedRef.current || !savedRef.current.orders.length) { startCheck(); return; }
    setStage("check"); setStatus("working"); setDebugText(""); setText("도매꾹에 새 주문이 있는지 확인합니다…");
    const requestId = `dome_peek_${Date.now()}`;
    requestRef.current = requestId;
    ackRef.current = false;
    window.postMessage({ type: "NOIDB_DOME_RUN", requestId, step: "peek" }, window.location.origin);
    window.setTimeout(() => {
      if (ackRef.current) return;
      setStage("list"); setStatus("error"); setText("확장이 응답하지 않습니다. 페이지를 Ctrl+F5로 새로고침한 뒤 다시 눌러 주세요.");
    }, 8000);
  };

  // 한진 PC 도우미를 열고(출력), 드라이브에 남는 송장번호 결과를 기다렸다가 도매꾹 발송처리까지 이어간다.
  const startPrint = () => {
    setStage("print"); setStatus("working");
    setText("한진 송장을 출력하는 중입니다. 한진 전용 크롬 창이 열리면 그대로 두세요(최대 15분 기다림)…");
    const since = new Date().toISOString();
    const link = document.createElement("a");
    link.href = "hanjinauto:run";
    link.click();
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      if (Date.now() - startedAt > 15 * 60 * 1000) { window.clearInterval(timer); setStatus("error"); setText("15분 안에 한진 출력 결과가 확인되지 않았습니다. 한진 화면을 확인해 주세요."); setStage("end"); return; }
      void fetch(`/api/wms/domeggook-orders/result?since=${encodeURIComponent(since)}`, { cache: "no-store" })
        .then(response => response.json())
        .then((data: { ok?: boolean; pending?: boolean; error?: string; printOk?: boolean; note?: string; trackings?: Array<{ orderNo: string; trackingNo: string }>; debug?: unknown }) => {
          if (!data.ok || data.pending) return;
          window.clearInterval(timer);
          const wanted = wantedRef.current;
          const got = (data.trackings || []).filter(item => wanted.includes(String(item.orderNo)));
          if (!data.printOk || got.length < wanted.length) {
            setStatus("error"); setStage("end");
            setText(`한진에서 송장번호를 ${got.length}/${wanted.length}건만 읽었습니다. ${data.note || ""} 자동 발송은 멈췄습니다.`);
            setDebugText(JSON.stringify(data.debug || {}).slice(0, 1200));
            void Promise.reject(new Error(`도매꾹 한진 결과 부족: ${JSON.stringify(data).slice(0, 1500)}`));
            return;
          }
          setStage("ship");
          setText("송장번호를 읽었습니다. 도매꾹 송장 파일을 만드는 중…");
          return fetch("/api/wms/domeggook-orders/invoice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trackings: got }) })
            .then(async response => {
              const invoice = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; fileBase64?: string; fileName?: string };
              if (!response.ok || !invoice.ok || !invoice.fileBase64) throw new Error(invoice.error || "송장 파일을 만들지 못했습니다.");
              const requestId = `dome_ship_${Date.now()}`;
              requestRef.current = requestId;
              ackRef.current = false;
              setText("도매꾹에 송장번호를 입력하고 발송처리하는 중…");
              window.postMessage({ type: "NOIDB_DOME_RUN", requestId, step: "ship", options: { sellDeliveryBase64: invoice.fileBase64, fileName: invoice.fileName, orderNos: wanted } }, window.location.origin);
            });
        })
        .catch(error => { window.clearInterval(timer); setStatus("error"); setStage("end"); setText(error instanceof Error ? error.message : "송장 처리에 실패했습니다."); });
    }, 6000);
  };

  // ② 발송처리 버튼: 체크한 주문만 한진 업로드 파일로 만든 뒤 한진 출력을 연다.
  const startShip = async () => {
    const current = savedRef.current;
    if (!current) return;
    const picked = current.orders.filter(order => checkedRef.current[order.orderNo]).map(order => order.orderNo);
    if (!picked.length) { setStatus("error"); setText("체크한 주문이 없습니다."); return; }
    setStatus("working"); setStage("check"); setText("체크한 주문으로 한진 업로드 파일을 만드는 중…"); setDebugText("");
    try {
      const response = await fetch("/api/wms/domeggook-orders/prepare", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ csvBase64: current.csvBase64, sourceName: `도매꾹주문_${current.savedAt.slice(0, 10)}.csv`, onlyOrderNos: picked }) });
      const data = await response.json().catch(() => ({})) as Prepared;
      if (!response.ok || !data.ok) throw new Error(data.error || "주문을 처리하지 못했습니다.");
      if (data.problems && data.problems.length) { setStage("list"); setStatus("error"); setText(`체크한 주문에 확인할 문제가 있어 멈췄습니다: ${data.problems.join(" / ")}`); return; }
      if (!data.driveSaved) { setStage("list"); setStatus("error"); setText(`드라이브에 한진 업로드 파일을 저장하지 못했습니다. ${data.driveWarning || ""}`); return; }
      wantedRef.current = picked;
      startPrint();
    } catch (error) { setStage("list"); setStatus("error"); setText(error instanceof Error ? error.message : "주문을 처리하지 못했습니다."); }
  };

  useEffect(() => {
    const first = loadSaved();
    applySaved(first);
    setRemovedCount(new Set(loadRemoved()).size);
    // 저장해 둔 주문 파일로 목록 글자(상품명 등)만 다시 만든다. 도매꾹에서 새로 받지 않는다.
    if (first?.csvBase64) {
      void fetch("/api/wms/domeggook-orders/prepare", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ csvBase64: first.csvBase64, previewOnly: true }) })
        .then(response => response.json())
        .then((data: Prepared) => {
          if (!data.ok || !data.orders || !savedRef.current) return;
          const hidden = loadRemoved();
          const next = { ...savedRef.current, orders: data.orders.filter(order => !hidden.includes(order.orderNo)), problems: data.problems || [] };
          savedRef.current = next; setSaved(next);
        }).catch(() => undefined);
    }
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const m = event.data as { type?: string; requestId?: string; accepted?: boolean; error?: string; step?: string; status?: string; text?: string; result?: { csvBase64?: string; fileName?: string } };
      if (!m || m.requestId !== requestRef.current) return;
      if (m.type === "NOIDB_DOME_ACK") {
        ackRef.current = true;
        try { window.sessionStorage.removeItem("noidbDomeRetry"); } catch { /* 무시 */ }
        if (!m.accepted) {
          // 옛 확장(1.8.3 이하)은 새 주문 확인 단계를 몰라서, 그때는 예전처럼 목록을 새로 받는다.
          if (/실행할 단계/.test(m.error || "") && requestRef.current.startsWith("dome_peek_")) { startCheck(); return; }
          setStatus("error"); setStage("list"); setText(m.error || "확장이 시작하지 못했습니다.");
        }
        return;
      }
      if (m.type !== "NOIDB_DOME_STATUS") return;
      ackRef.current = true;
      if (m.status === "working") { setText(m.text || ""); return; }
      if (m.status === "error") { setStatus("error"); setText(m.text || "실패했습니다."); setStage("end"); return; }
      if (m.status === "done" && m.step === "peek") {
        const seen = ((m.result as { orderNos?: string[] } | undefined)?.orderNos || []).map(String);
        const known = (savedRef.current?.orders || []).map(order => order.orderNo);
        const fresh = seen.filter(no => !known.includes(no));
        setStage("list");
        if (fresh.length) { setText(`새 주문 ${fresh.length}건이 있어 목록을 새로 가져옵니다…`); startCheck(); return; }
        setStatus("done");
        const gone = known.filter(no => !seen.includes(no));
        if (gone.length) { removeOrders(gone); setText(`새 주문은 없습니다. 도매꾹에서 이미 발송된 주문 ${gone.length}건(${gone.join(", ")})을 목록에서 뺐습니다.`); }
        else setText("변경사항이 없습니다. 기존 목록 그대로입니다.");
        return;
      }
      if (m.status === "done" && m.step === "ship") {
        setStatus("done"); setText(m.text || "발송처리까지 마쳤습니다."); setStage("end");
        try { window.localStorage.removeItem(STORE_KEY); } catch { /* 무시 */ }
        applySaved(null);
        doneRef.current?.();
        return;
      }
      if (m.status === "done" && m.result?.csvBase64) {
        const csvBase64 = m.result.csvBase64;
        setText("주문을 읽는 중…");
        void fetch("/api/wms/domeggook-orders/prepare", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ csvBase64, previewOnly: true }) })
          .then(async response => {
            const data = await response.json().catch(() => ({})) as Prepared;
            if (!response.ok || !data.ok) throw new Error(data.error || "주문을 처리하지 못했습니다.");
            const previous = savedRef.current?.unchecked || [];
            const hidden = loadRemoved();
            const next: SavedList = { savedAt: new Date().toISOString(), csvBase64, orders: (data.orders || []).filter(order => !hidden.includes(order.orderNo)), problems: data.problems || [], unchecked: previous.filter(no => (data.orders || []).some(order => order.orderNo === no)) };
            const hiddenCount = (data.orders || []).length - next.orders.length;
            try { window.localStorage.setItem(STORE_KEY, JSON.stringify(next)); } catch { /* 무시 */ }
            applySaved(next);
            setStage("list"); setStatus("done");
            setText(next.orders.length ? `주문 ${next.orders.length}건을 가져왔습니다${hiddenCount ? `(제거해 둔 ${hiddenCount}건 제외)` : ""}. 발송할 주문만 체크하고 '발송처리'를 누르세요.` : "처리할 주문이 없습니다.");
          })
          .catch(error => { setStatus("error"); setStage("list"); setText(error instanceof Error ? error.message : "주문을 처리하지 못했습니다."); });
      }
    };
    window.addEventListener("message", onMessage);
    if (autoCheck) startRefresh();
    return () => window.removeEventListener("message", onMessage);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const busy = stage !== "list" && stage !== "end";
  const color = status === "error" ? "#a33" : "#3f574b";
  const orders = saved?.orders || [];
  const pickedCount = orders.filter(order => checked[order.orderNo]).length;
  const small = { height: 36, minHeight: 36, padding: "0 14px", fontSize: 13, fontWeight: 800, lineHeight: 1, whiteSpace: "nowrap", boxSizing: "border-box" } as const;
  return (
    <div style={{ fontSize: 13 }}>
      {text && <p role={status === "error" ? "alert" : "status"} style={{ margin: "0 0 8px", fontWeight: 700, color }}>{status === "working" ? "진행 중 · " : status === "done" ? "완료 · " : status === "error" ? "실패 · " : ""}{text}</p>}
      {stage === "print" && (
        <p style={{ margin: "0 0 8px" }}>
          <a href="hanjinauto:run" style={{ color: "#3f574b", textDecoration: "underline" }}>한진 전용 크롬이 안 열리면 여기를 눌러 주세요</a>
        </p>
      )}
      {debugText && <p style={{ margin: "0 0 8px", fontSize: 11, color: "#8a5a4b", wordBreak: "break-all" }}>{debugText}</p>}
      {saved?.problems && saved.problems.length > 0 && (
        <ul style={{ margin: "0 0 8px", paddingLeft: 18, color: "#a33" }}>{saved.problems.map(item => <li key={item}>{item}</li>)}</ul>
      )}
      {orders.length > 0 && (
        <>
          <div style={{ display: "flex", gap: 8, margin: "0 0 8px", flexWrap: "wrap", alignItems: "center" }}>
            <button type="button" className="softBeigeButton" style={small} disabled={busy} onClick={() => persistChecks(Object.fromEntries(orders.map(order => [order.orderNo, true])))}>전체 선택</button>
            <button type="button" className="softBeigeButton" style={small} disabled={busy} onClick={() => persistChecks(Object.fromEntries(orders.map(order => [order.orderNo, false])))}>전체 해제</button>
            <button type="button" className="softBeigeButton" style={small} disabled={busy || !pickedCount} title="도매꾹에서 이미 발송처리한 주문을 목록에서만 뺍니다. 실제 발송은 하지 않습니다." onClick={() => removeOrders(orders.filter(order => checked[order.orderNo]).map(order => order.orderNo))}>체크한 주문 목록에서 제거</button>
            <span style={{ color: "#6b5a3f" }}>{pickedCount}/{orders.length}건 선택</span>
            <button type="button" className="softPinkButton" style={{ ...small, marginLeft: "auto" }} disabled={busy || !pickedCount} onClick={() => void startShip()}>체크한 주문 발송처리</button>
          </div>
          <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed" }}>
            <colgroup><col style={{ width: 30 }} /><col style={{ width: 96 }} /><col style={{ width: 84 }} /><col /><col style={{ width: 48 }} /><col style={{ width: 60 }} /></colgroup>
            <thead><tr>{["", "주문번호", "받는분", "품목", "수량", ""].map((h, index) => <th key={index} style={{ textAlign: "left", borderBottom: "1px solid #e5dace", padding: "4px 6px 4px 4px", whiteSpace: "nowrap" }}>{h}</th>)}</tr></thead>
            <tbody>{orders.map(order => (
              <tr key={order.orderNo}>
                <td style={{ padding: "5px 4px", verticalAlign: "top" }}><input type="checkbox" disabled={busy} checked={!!checked[order.orderNo]} onChange={event => persistChecks({ ...checked, [order.orderNo]: event.target.checked })} /></td>
                <td style={{ padding: "5px 6px 5px 4px", verticalAlign: "top" }}>{order.orderNo}</td>
                <td style={{ padding: "5px 6px 5px 4px", verticalAlign: "top", wordBreak: "keep-all", overflowWrap: "anywhere" }}>{order.receiver}</td>
                <td style={{ padding: "5px 10px 5px 4px", verticalAlign: "top", wordBreak: "keep-all", overflowWrap: "anywhere", lineHeight: 1.4 }}>{order.itemName}</td>
                <td style={{ padding: "5px 6px 5px 4px", verticalAlign: "top" }}>{order.totalQuantity}</td>
                <td style={{ padding: "3px 0", verticalAlign: "top" }}><button type="button" className="softBeigeButton" style={{ height: 28, minHeight: 28, padding: "0 8px", fontSize: 12, fontWeight: 800, lineHeight: 1, whiteSpace: "nowrap", boxSizing: "border-box" }} disabled={busy} title="이미 발송처리한 주문을 목록에서 뺍니다" onClick={() => removeOrders([order.orderNo])}>제거</button></td>
              </tr>
            ))}</tbody>
          </table>
          <p style={{ margin: "6px 0 0", color: "#6b5a3f", fontSize: 12 }}>가져온 시각 {new Date(saved?.savedAt || Date.now()).toLocaleString("ko-KR")} · 위 '발주가져오기'는 새 주문이 있을 때만 다시 가져옵니다.{removedCount > 0 && <> · 제거해 둔 주문 {removedCount}건 <button type="button" onClick={restoreRemoved} style={{ border: 0, background: "none", color: "#3f574b", textDecoration: "underline", cursor: "pointer", fontSize: 12, padding: 0 }}>기록 지우기</button></>}</p>
        </>
      )}
      {orders.length === 0 && !text && <p style={{ margin: 0, color: "#6b5a3f" }}>위 '발주가져오기'를 누르면 도매꾹 주문을 가져옵니다.</p>}
    </div>
  );
}
