// NOID-B 사이트가 만든 단종신청 엑셀·공문 PDF를 확장에 잠시 보관하고, 쿠팡 접수 결과를 사이트로 돌려준다(2026-12-30).
(() => {
  "use strict";
  const KEY = "noidbDiscontinue";
  const RESULT_KEY = "noidbDiscontinueResult";
  window.addEventListener("message", async event => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const m = event.data;
    if (m?.type === "NOIDB_DISCONTINUE_PING") { window.postMessage({ type: "NOIDB_DISCONTINUE_ACK", requestId: m.requestId, ok: true, ping: true }, window.location.origin); return; }
    if (m?.type !== "NOIDB_DISCONTINUE_PUT" || !m.xlsxBase64 || !m.pdfBase64) return;
    let ok = false;
    try {
      const skuIds = (Array.isArray(m.skuIds) ? m.skuIds : []).map(String);
      await chrome.storage.local.set({
        [KEY]: {
          jobId: String(m.requestId || Date.now()), createdAt: Date.now(), status: "ready", skuIds, count: skuIds.length,
          xlsxFileName: String(m.xlsxFileName || "단종_SKU.xlsx"), xlsxBase64: String(m.xlsxBase64),
          pdfFileName: String(m.pdfFileName || "단종요청_공문.pdf"), pdfBase64: String(m.pdfBase64),
        },
      });
      ok = true;
    } catch { /* 확장이 방금 다시 시작됨 — 사이트가 안내한다 */ }
    window.postMessage({ type: "NOIDB_DISCONTINUE_ACK", requestId: m.requestId, ok }, window.location.origin);
  });
  // 쿠팡 탭이 접수 결과를 저장하면 사이트에 알린다.
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      const change = area === "local" ? changes[RESULT_KEY] : null;
      if (!change?.newValue) return;
      window.postMessage({ type: "NOIDB_DISCONTINUE_RESULT", status: change.newValue.status, message: change.newValue.message || "" }, window.location.origin);
    });
  } catch { /* 무시 */ }
})();
