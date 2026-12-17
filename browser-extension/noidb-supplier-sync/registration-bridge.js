// NOID-B 사이트 ↔ 확장 연결(대량상품등록 자동 등록). 사이트가 보낸 요청을 확장에 넘기고 진행 상황을 사이트로 돌려준다.
(() => {
  "use strict";
  const post = message => window.postMessage(message, window.location.origin);
  window.addEventListener("message", async event => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const m = event.data;
    if (m?.type !== "NOIDB_REGISTER_REQUEST") return;
    try {
      const res = await chrome.runtime.sendMessage({ type: "NOIDB_REGISTER_REQUEST", requestId: m.requestId, folder: m.folder, model: m.model, files: m.files, bundle: m.bundle === true });
      if (res?.accepted !== true) post({ type: "NOIDB_REGISTER_STATUS", requestId: m.requestId, status: "error", message: res?.error || "확장이 요청을 받지 않았습니다." });
    } catch {
      post({ type: "NOIDB_REGISTER_STATUS", requestId: m.requestId, status: "error", message: "확장 연결이 없습니다. 확장을 새로고침한 뒤 이 페이지를 F5로 새로고침해 주세요." });
    }
  });
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === "NOIDB_REGISTER_STATUS") post(message);
  });
})();
