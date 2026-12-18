// 1.6.1(2026-12-18) 쿠팡 광고센터 '상품 기회 탐색' 전체 읽기(읽기만, 쿠팡 설정은 아무것도 바꾸지 않음).
// 화면과 같은 주소(/marketing/product-api/vendor-items)를 50개씩 넘겨 가며 전부 받아 필요한 칸만 돌려준다.
(() => {
  "use strict";
  if (window.__noidbOpportunity) return;
  window.__noidbOpportunity = true;
  let state = { running: false, done: false, text: "", result: null };
  const num = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
  const pick = item => ({
    vendorItemId: String(item.vendorItemId ?? ""), productId: String(item.productId ?? ""), itemId: String(item.itemId ?? ""),
    name: String(item.itemName ?? "").slice(0, 200), price: num(item.salesPrices), stock: num(item.stockQuantity), soldOut: item.isSoldOut === true,
    search7: num(item.searchVolume7Days), clicks7: num(item.clicks7Days), cart7: num(item.cartCount),
    sales7: Math.round(num(item.completeGmv7Days)), sales14: Math.round(num(item.completeGmv14DaysAvg) * 14),
    reviews: num(item.ratingInfo?.ratingCount), rating: num(item.ratingInfo?.ratingAvg), isAd: item.isAd === true,
    image: String(item.mainImagePath ?? "").slice(0, 300),
  });
  async function page(no) {
    const response = await fetch("/marketing/product-api/vendor-items", {
      method: "POST", credentials: "include", headers: { "content-type": "application/json" },
      body: JSON.stringify({ filters: [], sorters: [{ sorter: "SRP_SEARCH_COUNT_7DAYS", orderBy: "DESC" }], vendorChannel: "SUPPLIER_HUB", page: no, pageSize: 50 }),
    });
    if (!response.ok) throw new Error(`쿠팡 광고센터가 ${response.status} 오류를 돌려줬습니다(로그인이 풀렸을 수 있습니다).`);
    const json = await response.json();
    if (!Array.isArray(json?.vendorItems)) throw new Error("쿠팡 광고센터 응답 모양이 바뀌었습니다.");
    return json;
  }
  async function collect() {
    state = { running: true, done: false, text: "상품 기회 탐색 1쪽 읽는 중", result: null };
    try {
      const first = await page(1);
      const pages = Math.max(1, Number(first.paging?.totalPages) || 1);
      const items = first.vendorItems.map(pick);
      for (let no = 2; no <= pages; no++) {
        state.text = `상품 기회 탐색 ${no}/${pages}쪽 읽는 중`;
        let json = null;
        for (let tryNo = 0; tryNo < 3 && !json; tryNo++) json = await page(no).catch(error => { if (tryNo === 2) throw error; return null; });
        items.push(...json.vendorItems.map(pick));
        await new Promise(r => setTimeout(r, 250));
      }
      const unique = new Map(items.filter(item => /^\d+$/.test(item.vendorItemId)).map(item => [item.vendorItemId, item]));
      const total = Number(first.totalCount) || unique.size;
      if (unique.size < total * 0.98) throw new Error(`전체 ${total}개 중 ${unique.size}개만 읽었습니다. 다시 시도해 주세요.`);
      state = { running: false, done: true, text: "", result: { ok: true, text: `상품 ${unique.size}개 읽음`, payload: { dataBasis: first.dataBasis || null, totalCount: total, items: [...unique.values()] } } };
    } catch (error) {
      state = { running: false, done: true, text: "", result: { ok: false, error: String(error?.message || error) } };
    }
  }
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "NOIDB_OPPORTUNITY_START") {
      if (!state.running) void collect();
      sendResponse({ started: true });
    } else if (message?.type === "NOIDB_OPPORTUNITY_STATUS") sendResponse({ ...state });
    return false;
  });
})();
