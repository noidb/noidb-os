// 1.6.0(2026-12-18) 매일 자동 업데이트 2번 '신규발주서'.
// 쿠팡 발주리스트 화면이 쓰는 조회(/po-web/app/purchase-order/list)로 최근 발주서를 읽고,
// 발주서 파일(/scm/purchase/order/excelList, 화면의 '발주서' 버튼과 같은 zip)을 받아 백그라운드로 넘긴다.
// 이 스크립트는 읽기만 한다. 발주 확정(발주확정 파일 업로드)은 uploadConfirm이 한다.
(() => {
  "use strict";
  if (window.top !== window || location.origin !== "https://supplier.coupang.com") return;
  const kstDate = (offsetDays = 0) => new Date(Date.now() + 9 * 3600000 + offsetDays * 86400000).toISOString().slice(0, 10);
  // 쿠팡 응답의 날짜(예: 2026-12-20T15:00:00.000+00:00)는 한국 시각 다음날 0시 → 화면 입고예정일 2026-12-21
  const toKstDay = value => { const t = Date.parse(String(value || "")); return Number.isFinite(t) ? new Date(t + 9 * 3600000).toISOString().slice(0, 10) : ""; };

  async function listPage(page, startDate, endDate) {
    const q = new URLSearchParams({ page: String(page), searchDateType: "PURCHASE_ORDER_DATE", searchStartDate: startDate, searchEndDate: endDate, centerCode: "", purchaseOrderIdArray: "", vendorPaymentInfoSeq: "", purchaseOrderStatus: "", purchaseOrderType: "", skuIdArray: "", crossdock: "", transportType: "" });
    const response = await fetch(`/po-web/app/purchase-order/list?${q}`, { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" } });
    if (!response.ok || response.redirected || new URL(response.url).origin !== location.origin) throw new Error("쿠팡 발주리스트 조회가 실패했습니다(로그인이 풀렸을 수 있음).");
    const json = await response.json();
    const body = json?.body;
    if (!body || !Array.isArray(body.body)) throw new Error(json?.message || "쿠팡 발주리스트 응답 형식이 바뀌었습니다.");
    return body;
  }

  async function listOrders(days) {
    const startDate = kstDate(-Math.max(1, Math.min(60, days || 30)));
    const endDate = kstDate(0);
    const orders = [];
    for (let page = 1; page <= 40; page++) {
      const body = await listPage(page, startDate, endDate);
      for (const p of body.body) {
        orders.push({
          seq: String(p.purchaseOrderSeq || ""),
          status: String(p.purchaseOrderStatus || ""),
          statusName: String(p.purchaseOrderStatusDescription || ""),
          // 발주유형: NORMAL 일반 / FOR_RECEIVING 매입용(자동 처리에서 제외)
          type: String(p.purchaseOrderType || ""),
          typeName: String(p.purchaseOrderTypeDescription || ""),
          center: String(p.centerName || ""),
          expectedDate: toKstDay(p.expectedDeliveryDate),
          orderedAt: String(p.createdAt || ""),
          skuName: String(p.firstSkuName || ""),
          skuCount: Number(p.skuCount) || 0,
          orderQty: Number(p.sumOfOrderQty) || 0,
          confirmedQty: Number(p.sumOfVendorConfirmedQty) || 0,
          transportType: String(p.transportType || ""),
        });
      }
      if (!body.lastPageNumber || page >= Number(body.lastPageNumber)) break;
    }
    return orders.filter(order => /^\d+$/.test(order.seq));
  }

  async function fetchPk(url, label) {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    if (!response.ok || response.redirected) throw new Error(`쿠팡 ${label}을 받지 못했습니다(HTTP ${response.status}).`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    // zip·xlsx는 모두 'PK'로 시작한다. 아니면 로그인 화면 등 엉뚱한 응답.
    if (bytes.length < 100 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error(`쿠팡 ${label} 형식이 다릅니다(로그인이 풀렸을 수 있음).`);
    return bytes;
  }
  function toBase64(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(binary);
  }
  const onlySeqs = seqs => (seqs || []).map(String).filter(seq => /^\d+$/.test(seq));
  // 화면의 '발주서' 버튼과 같은 zip(발주서별 xlsx)
  async function downloadZip(seqs) {
    const list = onlySeqs(seqs);
    if (!list.length) throw new Error("받을 발주서가 없습니다.");
    const bytes = await fetchPk(`/scm/purchase/order/excelList?${new URLSearchParams({ purchaseOrderSeqList: list.join(",") })}`, "발주서 파일");
    return { base64: toBase64(bytes), size: bytes.length };
  }
  // 화면의 '발주서 업로드 양식'(PO_FOR_CONFIRM, 확정수량) — 쉽먼트 파일 만들 때 SKU 행의 출처. 발주서마다 따로 받는다.
  async function downloadTemplates(seqs) {
    const out = [];
    for (const seq of onlySeqs(seqs).slice(0, 80)) {
      const bytes = await fetchPk(`/scm/purchase/order/download/for/confirm?${new URLSearchParams({ purchaseOrderSeqList: seq })}`, `발주서 업로드 양식(${seq})`);
      out.push({ seq, base64: toBase64(bytes) });
    }
    return out;
  }

  // 발주확정 = 화면의 '발주서 업로드 양식' 파일을 그대로 '발주확정 파일 업로드'(/scm/purchase/upload/form)로 올리는 것(사용자 확인 2026-12-22).
  // 이 함수는 업로드 화면에서 돈다: 양식 받기 → 팝업 열기 → 7번 전체 동의 → 파일 추가 → 업로드하기.
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function uploadConfirm(seqs) {
    if (!location.pathname.startsWith("/scm/purchase/upload/form")) throw new Error("발주확정 파일 업로드 화면이 아닙니다.");
    const list = onlySeqs(seqs);
    if (!list.length) throw new Error("확정할 발주서가 없습니다.");
    const bytes = await fetchPk(`/scm/purchase/order/download/for/confirm?${new URLSearchParams({ purchaseOrderSeqList: list.join(",") })}`, "발주서 업로드 양식");
    const openButton = [...document.querySelectorAll("button")].find(b => b.innerText.trim() === "발주확정 파일 업로드");
    if (!openButton) throw new Error("'발주확정 파일 업로드' 버튼을 찾지 못했습니다.");
    openButton.click();
    await wait(1000);
    const modal = document.querySelector("#fileUploadModal");
    const all = modal?.querySelector('input[name="checkAgreeAll"]');
    if (!modal || !all) throw new Error("업로드 팝업의 전체 동의 칸을 찾지 못했습니다.");
    if (!all.checked) (all.closest("label") || all).click();
    await wait(300);
    const boxes = [...modal.querySelectorAll('input[name="checkAgree"]')];
    if (!boxes.length || boxes.some(box => !box.checked)) throw new Error("전체 동의 뒤에도 켜지지 않은 체크 칸이 있습니다.");
    const input = modal.querySelector('input[type="file"][name="uploadFile"]');
    if (!input) throw new Error("파일 추가 칸을 찾지 못했습니다.");
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], `PO_FOR_CONFIRM_${list.length}.xlsx`, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    const button = modal.querySelector("#btn-upload-execute");
    for (let i = 0; i < 20 && button?.classList.contains("disabled"); i++) await wait(300);
    if (!button || button.classList.contains("disabled")) throw new Error("파일을 넣었지만 '업로드하기' 버튼이 켜지지 않았습니다.");
    button.click();
    await wait(4000);
    return { notice: String(document.body.innerText || "").replace(/\s+/g, " ").slice(0, 300) };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "NOIDB_AUTO_ORDERS_LIST") {
      listOrders(message.days).then(orders => sendResponse({ ok: true, orders }), error => sendResponse({ ok: false, error: String(error?.message || error) }));
      return true;
    }
    if (message?.type === "NOIDB_AUTO_ORDERS_FILE") {
      downloadZip(message.seqs).then(file => sendResponse({ ok: true, ...file }), error => sendResponse({ ok: false, error: String(error?.message || error) }));
      return true;
    }
    if (message?.type === "NOIDB_AUTO_ORDERS_UPLOAD") {
      uploadConfirm(message.seqs).then(result => sendResponse({ ok: true, ...result }), error => sendResponse({ ok: false, error: String(error?.message || error) }));
      return true;
    }
    if (message?.type === "NOIDB_AUTO_ORDERS_TEMPLATES") {
      downloadTemplates(message.seqs).then(files => sendResponse({ ok: true, files }), error => sendResponse({ ok: false, error: String(error?.message || error) }));
      return true;
    }
    return false;
  });
})();
