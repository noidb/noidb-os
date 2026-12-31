// 1.5.3(2026-12-18) NOID-B 작업센터 ↔ 확장 연결(매일 최신정보 업데이트 자동 실행).
// 사이트가 보낸 NOIDB_DAILY_RUN·NOIDB_DAILY_PING을 확장에 넘기고, 단계별 진행(NOIDB_DAILY_STATUS)을 사이트로 돌려준다.
(() => {
  "use strict";
  const post = message => window.postMessage(message, window.location.origin);
  window.addEventListener("message", async event => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const m = event.data;
    if (m?.type === "NOIDB_DAILY_PING") {
      try { post({ type: "NOIDB_DAILY_PONG", ...(await chrome.runtime.sendMessage({ type: "NOIDB_DAILY_PING" })) }); }
      catch { post({ type: "NOIDB_DAILY_PONG", ok: false }); }
      return;
    }
    if (m?.type === "NOIDB_DAILY_STOP") {
      try { const res = await chrome.runtime.sendMessage({ type: "NOIDB_DAILY_STOP", requestId: m.requestId }); if (res?.ok) post({ type: "NOIDB_DAILY_STOPPED", requestId: m.requestId }); }
      catch { /* 사이트가 응답 없음으로 안내한다 */ }
      return;
    }
    if (m?.type !== "NOIDB_DAILY_RUN") return;
    try {
      const res = await chrome.runtime.sendMessage({ type: "NOIDB_DAILY_RUN", requestId: m.requestId, steps: m.steps, options: m.options });
      post({ type: "NOIDB_DAILY_ACK", requestId: m.requestId, accepted: res?.accepted === true, steps: res?.steps || [], error: res?.error || "" });
    } catch {
      post({ type: "NOIDB_DAILY_ACK", requestId: m.requestId, accepted: false, error: "확장 연결이 없습니다. 이 페이지를 F5로 새로고침해 주세요." });
    }
  });
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === "NOIDB_DAILY_STATUS") post(message);
  });
})();
