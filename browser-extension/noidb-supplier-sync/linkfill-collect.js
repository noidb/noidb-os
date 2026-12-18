// 1.7.0(2026-12-18) 제품DB 빈칸·틀린 제품링크 자동 채우기용 읽기(읽기만, 쿠팡 설정은 바꾸지 않음).
// 광고 만들기 화면의 'SKU ID 검색'과 같은 주소(/marketing/cmg-api/vendoritems?searchBy=sku)로 SKU ID마다 한 번씩 물어
// 노출상품ID·itemId·옵션ID·노출가·재고를 받아 돌려준다.
(() => {
  "use strict";
  if (window.__noidbLinkfill) return;
  window.__noidbLinkfill = true;
  let state = { running: false, done: false, text: "", result: null };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function lookup(sku) {
    const url = `/marketing/cmg-api/vendoritems?page=1&size=5&keyword=${encodeURIComponent(sku)}&searchBy=sku&isColdStartItem=true`;
    for (let tryNo = 0; tryNo < 3; tryNo++) {
      const response = await fetch(url, { credentials: "include" }).catch(() => null);
      if (response?.status === 401 || response?.status === 403) throw new Error("쿠팡 광고센터 로그인이 풀렸습니다. 로그인 후 다시 눌러 주세요.");
      if (response?.ok) {
        const json = await response.json().catch(() => null);
        if (Array.isArray(json?.products)) return json.products;
      }
      await sleep(800 * (tryNo + 1));
    }
    return null;
  }
  async function run(skus) {
    state = { running: true, done: false, text: `0/${skus.length} 읽는 중`, result: null };
    const items = [], notFound = [], ambiguous = [], failed = [];
    let next = 0, finished = 0;
    try {
      const worker = async () => {
        while (next < skus.length) {
          const sku = skus[next++];
          const products = await lookup(sku);
          if (products === null) failed.push(sku);
          else if (products.length === 0) notFound.push(sku);
          else if (products.length > 1) ambiguous.push(sku);
          else {
            const p = products[0];
            items.push({ sku, productId: String(p.productid ?? ""), itemId: String(p.itemid ?? ""), vendorItemId: String(p.vendoritemid ?? ""), price: Number(p.sales_price) || 0, stock: Number.isFinite(Number(p.stockQuantity)) ? Number(p.stockQuantity) : null });
          }
          finished++;
          if (finished % 25 === 0) state.text = `${finished}/${skus.length} 읽는 중`;
          await sleep(120);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      state = { running: false, done: true, text: "", result: { ok: true, text: `${items.length}개 읽음(없음 ${notFound.length}·여러 개 ${ambiguous.length}·실패 ${failed.length})`, payload: { items, notFound, ambiguous, failed } } };
    } catch (error) {
      state = { running: false, done: true, text: "", result: { ok: false, error: String(error?.message || error) } };
    }
  }
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "NOIDB_LINKFILL_START") {
      const skus = Array.isArray(message.skus) ? message.skus.map(String).filter(s => /^\d+$/.test(s)) : [];
      if (!state.running) void run([...new Set(skus)]);
      sendResponse({ started: true });
    } else if (message?.type === "NOIDB_LINKFILL_STATUS") sendResponse({ ...state });
    return false;
  });
})();
