// 1.6.1(2026-12-18) NOID-B '쿠폰 자동 분류' 화면 ↔ 확장 연결(상품 기회 탐색 읽기).
(() => {
  "use strict";
  const post = message => window.postMessage(message, window.location.origin);
  window.addEventListener("message", async event => {
    if (event.source !== window || event.origin !== window.location.origin || event.data?.type !== "NOIDB_OPPORTUNITY_RUN") return;
    try {
      const res = await chrome.runtime.sendMessage({ type: "NOIDB_OPPORTUNITY_RUN", requestId: event.data.requestId });
      post({ type: "NOIDB_OPPORTUNITY_ACK", requestId: event.data.requestId, accepted: res?.accepted === true, error: res?.error || "" });
    } catch {
      post({ type: "NOIDB_OPPORTUNITY_ACK", requestId: event.data.requestId, accepted: false, error: "확장 연결이 없습니다. 이 페이지를 F5로 새로고침해 주세요." });
    }
  });
  chrome.runtime.onMessage.addListener(message => { if (message?.type === "NOIDB_OPPORTUNITY_STATUS_PUSH") post(message); });
})();
