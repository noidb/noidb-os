// 1.8.0(2026-12-19) NOID-B 작업센터 7번 '도매꾹 발주서 처리' ↔ 확장 연결.
(() => {
  "use strict";
  const post = message => window.postMessage(message, window.location.origin);
  window.addEventListener("message", async event => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const m = event.data;
    if (m?.type === "NOIDB_DOME_PING") {
      try { post({ type: "NOIDB_DOME_PONG", ...(await chrome.runtime.sendMessage({ type: "NOIDB_DOME_PING" })) }); }
      catch { post({ type: "NOIDB_DOME_PONG", ok: false }); }
      return;
    }
    if (m?.type !== "NOIDB_DOME_RUN") return;
    try {
      const res = await chrome.runtime.sendMessage({ type: "NOIDB_DOME_RUN", requestId: m.requestId, step: m.step, options: m.options });
      post({ type: "NOIDB_DOME_ACK", requestId: m.requestId, accepted: res?.accepted === true, error: res?.error || "" });
    } catch {
      post({ type: "NOIDB_DOME_ACK", requestId: m.requestId, accepted: false, error: "확장 연결이 없습니다. 이 페이지를 F5로 새로고침해 주세요." });
    }
  });
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === "NOIDB_DOME_STATUS") post(message);
  });
})();
