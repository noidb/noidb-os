"use client";

import { useEffect, useRef, useState } from "react";

/**
 * 2026-12-19 7번 '도매꾹 발주서 처리'. 확장(1.8.0+)이 도매꾹에서 주문 엑셀을 받아 오면 서버가 한진 업로드 파일을 만든다.
 * 흐름: 주문 받기 → 한진 업로드 파일 생성·드라이브 저장 → 한진 송장 자동 출력(PC 도우미, hanjinauto:run) → 한진 결과(송장번호)를 드라이브에서 읽기 → 송장 파일 생성 → 확장이 도매꾹에 송장 입력·발송처리.
 * 처음 한 번만 '한진 출력 시작'을 직접 누르고(실제 출력이라 확인), 그 뒤로는 자동으로 이어진다.
 */
type Prepared = {
  ok: boolean; error?: string; orderCount?: number; lineCount?: number; message?: string;
  orders?: Array<{ orderNo: string; receiver: string; itemName: string; totalQuantity: number }>;
  problems?: string[]; fileName?: string; driveSaved?: boolean; driveFileName?: string; driveWarning?: string;
};

export default function DomeggookOrderPanel({ onDone }: { onDone?: () => void }) {
  const [status, setStatus] = useState<"working" | "done" | "error">("working");
  const [text, setText] = useState("도매꾹에 주문 엑셀을 요청합니다…");
  const [result, setResult] = useState<Prepared | null>(null);
  const [stage, setStage] = useState<"order" | "confirm" | "print" | "ship" | "end">("order");
  const [debugText, setDebugText] = useState("");
  const ordersRef = useRef<string[]>([]);
  const startPrintRef = useRef<() => void>(() => undefined);
  const requestRef = useRef("");
  const ackRef = useRef(false);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    const requestId = `dome_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    requestRef.current = requestId;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const m = event.data as { type?: string; requestId?: string; accepted?: boolean; error?: string; step?: string; status?: string; text?: string; result?: { csvBase64?: string; fileName?: string } };
      if (!m || m.requestId !== requestRef.current) return;
      if (m.type === "NOIDB_DOME_ACK") {
        ackRef.current = true;
        try { window.sessionStorage.removeItem("noidbDomeRetry"); } catch { /* 무시 */ }
        if (!m.accepted) { setStatus("error"); setText(m.error || "확장이 시작하지 못했습니다."); }
        return;
      }
      if (m.type !== "NOIDB_DOME_STATUS") return;
      ackRef.current = true;
      if (m.status === "working") { setText(m.text || ""); return; }
      if (m.status === "error") { setStatus("error"); setText(m.text || "실패했습니다."); setStage("end"); return; }
      if (m.status === "done" && m.step === "ship") { setStatus("done"); setText(m.text || "발송처리까지 마쳤습니다."); setStage("end"); doneRef.current?.(); return; }
      if (m.status === "done" && m.result?.csvBase64) {
        setText("주문을 읽고 한진 업로드 파일을 만드는 중…");
        void fetch("/api/wms/domeggook-orders/prepare", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ csvBase64: m.result.csvBase64, sourceName: m.result.fileName }) })
          .then(async response => {
            const data = await response.json().catch(() => ({})) as Prepared;
            if (!response.ok || !data.ok) throw new Error(data.error || "주문을 처리하지 못했습니다.");
            setResult(data);
            setStatus("done");
            setText(data.orderCount ? `주문 ${data.orderCount}건 확인 · 한진 업로드 파일 만듦` : (data.message || "처리할 주문이 없습니다."));
            if (!data.orderCount) { setStage("end"); doneRef.current?.(); return; }
            if (data.problems && data.problems.length) { setStage("end"); setStatus("error"); setText("주문에 확인할 문제가 있어 한진 출력은 멈췄습니다. 위 내용을 확인해 주세요."); return; }
            ordersRef.current = (data.orders || []).map(order => order.orderNo);
            // 크롬은 사용자가 직접 누르지 않은 hanjinauto: 링크 열기를 조용히 막으므로, 항상 버튼을 한 번 누르게 한다.
            setStage("confirm");
          })
          .catch(error => { setStatus("error"); setText(error instanceof Error ? error.message : "주문을 처리하지 못했습니다."); });
      }
    };
    window.addEventListener("message", onMessage);
    window.postMessage({ type: "NOIDB_DOME_RUN", requestId, step: "download" }, window.location.origin);
    const timer = window.setTimeout(() => {
      if (ackRef.current) return;
      // 응답이 없으면 기존 연결(NOIDB_DAILY_PING)으로 확장 버전을 물어 원인을 구분하고, 진단 내용을 자동 오류 기록으로 남긴다.
      let pong: { version?: string; ok?: boolean } | null = null;
      const onPong = (event: MessageEvent) => {
        if (event.source === window && event.origin === window.location.origin && (event.data as { type?: string })?.type === "NOIDB_DAILY_PONG") pong = event.data as { version?: string; ok?: boolean };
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
        // 확장이 방금 새 버전으로 바뀌어 이 화면의 연결이 끊긴 경우가 대부분이다. 사용자가 새로고침하지 않아도 한 번 자동으로 다시 불러와 이어서 시작한다.
        try {
          if (!window.sessionStorage.getItem("noidbDomeRetry")) { window.sessionStorage.setItem("noidbDomeRetry", "1"); setText("확장 연결을 새로 맺는 중…"); window.location.reload(); return; }
        } catch { /* 저장소 없으면 안내만 */ }
        setStatus("error");
        setText(message);
        void Promise.reject(new Error(`도매꾹 확장 진단: DOME 응답 없음, DAILY 응답 ${pong ? "있음(" + JSON.stringify(pong).slice(0, 120) + ")" : "전혀 없음"}`));
      }, 2500);
    }, 8000);
    return () => { window.removeEventListener("message", onMessage); window.clearTimeout(timer); };
  }, []);

  // 한진 PC 도우미를 열고(출력), 드라이브에 남는 송장번호 결과를 기다렸다가 도매꾹 발송처리까지 이어간다.
  startPrintRef.current = () => {
    setStage("print");
    setStatus("working");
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
          const wanted = ordersRef.current;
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
  const approveFirstPrint = () => {
    try { window.localStorage.setItem("noidbDomeAutoPrintOk", "1"); } catch { /* 무시 */ }
    startPrintRef.current();
  };

  const color = status === "error" ? "#a33" : "#3f574b";
  return (
    <div style={{ fontSize: 13 }}>
      <p role={status === "error" ? "alert" : "status"} style={{ margin: "0 0 8px", fontWeight: 700, color }}>{status === "working" ? "진행 중 · " : status === "done" ? "완료 · " : "실패 · "}{text}</p>
      {stage === "confirm" && (
        <div style={{ margin: "0 0 8px" }}>
          <p style={{ margin: "0 0 6px", color: "#6b5a3f" }}>아래 버튼을 누르면 위 주문의 한진 송장을 실제로 출력하고, 도매꾹에 송장번호를 넣어 발송처리까지 합니다.</p>
          <button type="button" className="softSageButton" style={{ minHeight: 38, padding: "6px 14px", fontSize: 13 }} onClick={approveFirstPrint}>한진 출력·발송처리 시작</button>
        </div>
      )}
      {stage === "print" && (
        <p style={{ margin: "0 0 8px" }}>
          <a href="hanjinauto:run" style={{ color: "#3f574b", textDecoration: "underline" }}>한진 전용 크롬이 안 열리면 여기를 눌러 주세요</a>
        </p>
      )}
      {debugText && <p style={{ margin: "0 0 8px", fontSize: 11, color: "#8a5a4b", wordBreak: "break-all" }}>{debugText}</p>}
      {result?.problems && result.problems.length > 0 && (
        <ul style={{ margin: "0 0 8px", paddingLeft: 18, color: "#a33" }}>{result.problems.map(item => <li key={item}>{item}</li>)}</ul>
      )}
      {result?.orders && result.orders.length > 0 && (
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead><tr>{["주문번호", "받는분", "품목", "수량"].map(h => <th key={h} style={{ textAlign: "left", borderBottom: "1px solid #e5dace", padding: "3px 6px" }}>{h}</th>)}</tr></thead>
          <tbody>{result.orders.map(order => (
            <tr key={order.orderNo}>
              <td style={{ padding: "3px 6px" }}>{order.orderNo}</td><td style={{ padding: "3px 6px" }}>{order.receiver}</td>
              <td style={{ padding: "3px 6px" }}>{order.itemName}</td><td style={{ padding: "3px 6px" }}>{order.totalQuantity}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      {result?.fileName && <p style={{ margin: "8px 0 0", color: "#6b5a3f" }}>{result.driveSaved ? `드라이브 쿠팡외발주관리\\도매꾹에 저장: ${result.driveFileName || result.fileName}` : `드라이브 저장은 못 했습니다. ${result.driveWarning || ""}`}</p>}
    </div>
  );
}
