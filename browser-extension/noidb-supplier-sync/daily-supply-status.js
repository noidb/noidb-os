// 1.5.5(2026-12-18) 매일 자동 업데이트 1번 '상품공급상태'.
// 엑셀 다운로드 대신, 쿠팡 상품공급상태 화면(/plan/ticket)이 쓰는 목록 조회(/plan/v1/ticket/sku/listTicketSku)를 페이지마다 불러
// SKU ID·상품명·바코드·발주가능상태를 모은다(화면 표를 넘기며 읽던 옛 방식은 수십 쪽에서 표가 비어 실패했음). 쿠팡 자료는 바꾸지 않는다.
(() => {
  "use strict";
  if (window.top !== window || location.origin !== "https://supplier.coupang.com") return;
  const PAGE_SIZE = 500; // 1.8.2: 500개씩(한 번에 약 8초) — 더 자주 진행이 보이고 한 번 실패해도 덜 기다린다(전체 약 6,600개)
  let job = null; // { done, text, result }
  const clean = value => String(value ?? "").replace(/\s+/g, " ").trim();
  const pick = (item, keys) => { for (const key of keys) if (item && item[key] != null && clean(item[key])) return clean(item[key]); return ""; };
  async function page(pageNumber, label) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      const startedAt = Date.now();
      const ticker = setInterval(() => { if (job) job.text = `[1단계 쿠팡에서 읽는 중] ${label} · 쿠팡 응답 기다리는 중 ${Math.round((Date.now() - startedAt) / 1000)}초${attempt > 1 ? ` (${attempt}번째 시도)` : ""}`; }, 1000);
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 45000);
        const response = await fetch("/plan/v1/ticket/sku/listTicketSku?locale=ko", {
          method: "POST", credentials: "same-origin", cache: "no-store", signal: controller.signal,
          headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
          body: JSON.stringify({ skuId: "", skuName: "", barcode: "", orderingStatus: "", unit1: "", unit2: "", issueStatus: "", issueType: "", size: PAGE_SIZE, page: pageNumber }),
        });
        if (!response.ok || response.redirected || new URL(response.url).origin !== location.origin) throw new Error("쿠팡 상품공급상태 조회가 실패했습니다(로그인이 풀렸을 수 있음).");
        const json = await response.json();
        clearTimeout(timer);
        // 실제 응답(2026-12-18): { successful, code, body: { content: [...], total } }
        const body = Array.isArray(json?.body?.content) ? json.body : json;
        if (!Array.isArray(body?.content)) throw new Error("쿠팡 상품공급상태 응답 형식이 바뀌었습니다.");
        return body;
      } catch (error) {
        if (attempt === 3) throw new Error(`${label} 읽기 실패: ${error?.name === "AbortError" ? "쿠팡이 45초 안에 답하지 않았습니다" : String(error?.message || error)}`);
        await new Promise(r => setTimeout(r, 2000 * attempt));
      } finally { clearInterval(ticker); }
    }
    return null;
  }
  async function collect() {
    const rows = new Map();
    let sampleKeys = [];
    let total = null;
    for (let pageNumber = 1; pageNumber <= 500; pageNumber++) {
      const body = await page(pageNumber, `${rows.size.toLocaleString()}${total ? `/${total.toLocaleString()}` : ""}개 읽음`);
      const content = body.content;
      if (pageNumber === 1) {
        sampleKeys = Object.keys(content[0] || {});
        const t = Number(body.total ?? body.totalElements ?? body.totalCount);
        total = Number.isFinite(t) && t > 0 ? t : null;
      }
      for (const item of content) {
        const skuId = pick(item, ["skuId", "vendorItemId", "skuID"]).replace(/\D/g, "");
        if (!skuId) continue;
        rows.set(skuId, {
          skuId,
          name: pick(item, ["skuName", "productName", "vendorItemName", "itemName"]),
          barcode: pick(item, ["barCode", "barcode", "skuBarcode", "coupangBarcode"]),
          orderStatus: pick(item, ["orderStatus", "orderingStatus", "orderStatusName", "orderingStatusName"]),
        });
      }
      job.text = `[1단계 쿠팡에서 읽는 중] 상품공급상태 ${rows.size.toLocaleString()}${total ? `/${total.toLocaleString()}` : ""}개 읽는 중`;
      if (content.length < PAGE_SIZE || (total && rows.size >= total)) break;
    }
    const list = [...rows.values()];
    if (!list.length) throw new Error("쿠팡 상품공급상태에서 SKU를 하나도 읽지 못했습니다.");
    if (total && list.length < total * 0.98) throw new Error(`쿠팡 상품공급상태를 끝까지 읽지 못했습니다(${list.length}/${total}). 반영하지 않았습니다.`);
    if (!list.some(row => row.orderStatus === "정상")) throw new Error(`발주가능상태 값을 알아보지 못해 반영하지 않았습니다(예: ${list.slice(0, 3).map(r => r.orderStatus || "빈칸").join(", ")} / 항목: ${sampleKeys.join(",")}).`);
    return { ok: true, text: `상품공급상태 ${list.length.toLocaleString()}개 읽음`, payload: { rows: list, total, collectedAt: new Date().toISOString(), sampleKeys } };
  }
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "NOIDB_AUTO_SUPPLY_START") {
      if (!location.pathname.startsWith("/plan/")) { sendResponse({ started: false }); return false; }
      if (!job || job.done) {
        job = { done: false, text: "상품공급상태 읽기 시작", result: null };
        const current = job;
        collect().then(result => { current.result = result; }, error => { current.result = { ok: false, error: String(error?.message || error) }; }).finally(() => { current.done = true; });
      }
      sendResponse({ started: true });
      return false;
    }
    if (message?.type === "NOIDB_AUTO_SUPPLY_STATUS") {
      const current = job;
      if (current?.done) job = null;
      sendResponse({ done: Boolean(current?.done), text: current?.text || "", result: current?.done ? current.result : null });
      return false;
    }
    return false;
  });
})();
