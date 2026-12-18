// 1.5.3(2026-12-18) 매일 자동 업데이트 3번 '입고결과 가져오기'.
// 쿠팡 쉽먼트 화면(/ibs/asn/active)에 다른 확장(NOID-B Supplier Hub)이 붙이는 칸의 '입고결과 일괄 가져오기' 버튼을 대신 누르고,
// 그 칸의 상태 문구로 끝났는지·성공했는지를 백그라운드(daily-auto-background.js)에 알려 준다. 쿠팡 자료는 바꾸지 않는다.
(() => {
  "use strict";
  if (window.top !== window) return;
  let run = null; // { startedAt }
  const panel = () => document.getElementById("noidb-shipment-reader");
  const collectButton = () => panel()?.querySelector('[data-action="collect"]');
  const cancelButton = () => panel()?.querySelector('[data-action="cancel"]');
  const statusText = () => String(panel()?.querySelector('[role="status"]')?.textContent || "").trim();
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "NOIDB_AUTO_SHIPMENT_START") {
      if (location.pathname !== "/ibs/asn/active") { sendResponse({ started: false }); return false; }
      const button = collectButton();
      if (!button) { sendResponse({ started: false }); return false; }
      if (!run) {
        run = { startedAt: Date.now() };
        if (!button.disabled) button.click(); // 이미 누가 눌러 진행 중이면 그대로 지켜본다
      }
      sendResponse({ started: true });
      return false;
    }
    if (message?.type === "NOIDB_AUTO_SHIPMENT_STATUS") {
      const text = statusText();
      const button = collectButton();
      const busy = !button || button.disabled || cancelButton()?.hidden === false;
      const done = Boolean(run) && Date.now() - run.startedAt > 3000 && !busy && Boolean(text);
      let result = null;
      if (done) {
        const ok = /저장 완료|새로 마감된 쉽먼트가 없습니다/.test(text);
        result = ok ? { ok: true, text } : { ok: false, error: text };
        run = null;
      }
      sendResponse({ done, text, result });
      return false;
    }
    return false;
  });
})();
