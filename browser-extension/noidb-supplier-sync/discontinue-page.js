// 쿠팡 화면(MAIN world)에서 파일 칸에 파일을 넣어 주는 도우미(2026-12-30).
// 확장 전용 공간에서 만든 File은 쿠팡 화면의 업로드 부품이 인식하지 못하므로, 화면 쪽에서 File을 만들어 넣는다.
(() => {
  "use strict";
  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const m = event.data;
    if (m?.type !== "NOIDB_DISC_PUTFILE") return;
    let ok = false, count = 0, error = "";
    try {
      const input = document.querySelector(String(m.selector));
      if (!input) throw new Error("파일 칸 없음");
      const bytes = Uint8Array.from(atob(String(m.base64)), c => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], String(m.fileName), { type: String(m.mime) }));
      input.files = transfer.files;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      count = input.files.length; // 업로드 부품이 처리 직후 칸을 비우는 경우가 있어 0이어도 정상이다(실화면 확인)
      ok = true;
    } catch (cause) { error = String(cause?.message || cause); }
    window.postMessage({ type: "NOIDB_DISC_PUTFILE_ACK", id: m.id, ok, count, error }, window.location.origin);
  });
})();
