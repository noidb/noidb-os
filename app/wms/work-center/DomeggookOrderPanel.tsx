"use client";

import { useEffect, useRef, useState } from "react";

/**
 * 2026-12-19 7번 '도매꾹 발주서 처리'. 확장(1.8.0+)이 도매꾹에서 주문 엑셀을 받아 오면 서버가 한진 업로드 파일을 만든다.
 * 지금 단계: 주문 받기 → 한진 업로드 파일 생성·드라이브 저장까지. (한진 출력·송장 입력·발송처리는 이어서 추가)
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
      if (m.status === "error") { setStatus("error"); setText(m.text || "실패했습니다."); return; }
      if (m.status === "done" && m.result?.csvBase64) {
        setText("주문을 읽고 한진 업로드 파일을 만드는 중…");
        void fetch("/api/wms/domeggook-orders/prepare", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ csvBase64: m.result.csvBase64, sourceName: m.result.fileName }) })
          .then(async response => {
            const data = await response.json().catch(() => ({})) as Prepared;
            if (!response.ok || !data.ok) throw new Error(data.error || "주문을 처리하지 못했습니다.");
            setResult(data);
            setStatus("done");
            setText(data.orderCount ? `주문 ${data.orderCount}건 확인 · 한진 업로드 파일 만듦` : (data.message || "처리할 주문이 없습니다."));
            doneRef.current?.();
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

  const color = status === "error" ? "#a33" : "#3f574b";
  return (
    <div style={{ fontSize: 13 }}>
      <p role={status === "error" ? "alert" : "status"} style={{ margin: "0 0 8px", fontWeight: 700, color }}>{status === "working" ? "진행 중 · " : status === "done" ? "완료 · " : "실패 · "}{text}</p>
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
