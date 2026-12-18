// 1.7.0(2026-12-18) NOID-B '제품링크 자동 채우기' 화면 ↔ 확장 연결.
(() => {
  "use strict";
  const post = message => window.postMessage(message, window.location.origin);
  window.addEventListener("message", async event => {
    if (event.source !== window || event.origin !== window.location.origin || event.data?.type !== "NOIDB_LINKFILL_RUN") return;
    try {
      const res = await chrome.runtime.sendMessage({ type: "NOIDB_LINKFILL_RUN", requestId: event.data.requestId, skus: event.data.skus });
      post({ type: "NOIDB_LINKFILL_ACK", requestId: event.data.requestId, accepted: res?.accepted === true, error: res?.error || "" });
    } catch {
      post({ type: "NOIDB_LINKFILL_ACK", requestId: event.data.requestId, accepted: false, error: "확장 연결이 없습니다. 이 페이지를 F5로 새로고침해 주세요." });
    }
  });
  chrome.runtime.onMessage.addListener(message => { if (message?.type === "NOIDB_LINKFILL_STATUS_PUSH") post(message); });
})();
