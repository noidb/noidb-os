// NOID-B 사이트가 만든 쉽먼트 업로드파일을 확장에 잠시 보관한다(쿠팡 일괄등록 화면에서 꺼내 씀).
(() => {
  "use strict";
  window.addEventListener("message", async event => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const m = event.data;
    if (m?.type !== "NOIDB_SHIPMENT_UPLOAD_PUT" || !m.fileName || !m.base64) return;
    let ok = false;
    try {
      await chrome.storage.local.set({ noidbShipmentUpload: { fileName: String(m.fileName), base64: String(m.base64), expectedDate: String(m.expectedDate || ""), orderKey: String(m.orderKey || m.fileName), createdAt: Date.now(), status: "ready" } });
      ok = true;
    } catch { /* 확장이 방금 다시 시작됨 — 사이트가 기존 방식으로 연다 */ }
    window.postMessage({ type: "NOIDB_SHIPMENT_UPLOAD_ACK", requestId: m.requestId, ok }, window.location.origin);
  });
})();
