/* Manual, read-only Supplier Hub shipment collector. No background polling. */
(function (root) {
  "use strict";
  const clean = value => String(value || "").replace(/\s+/g, " ").trim();
  const number = value => {
    const raw = clean(value).replace(/,/g, "");
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error("수량을 정확히 읽지 못했습니다.");
    return Number(raw);
  };

  // Expand rowspan/colspan before assigning columns (one box spans multiple SKU rows).
  function expandRows(rows) {
    const grid = [];
    rows.forEach((cells, r) => {
      grid[r] ||= [];
      let column = 0;
      for (const cell of cells) {
        while (grid[r][column] !== undefined) column++;
        const height = cell.rowSpan || 1, width = cell.colSpan || 1;
        if (height < 1 || height > 10000 || width < 1 || width > 20) throw new Error("표의 병합 형식을 확인해 주세요.");
        for (let y = r; y < r + height; y++) {
          grid[y] ||= [];
          for (let x = column; x < column + width; x++) {
            if (grid[y][x] !== undefined) throw new Error("표의 셀이 겹칩니다.");
            grid[y][x] = clean(cell.text);
          }
        }
        column += width;
      }
    });
    if (grid.length !== rows.length) throw new Error("쉽먼트 표의 일부 행이 없습니다.");
    return grid;
  }
  const tableRows = table => expandRows([...table.rows].map(row => [...row.cells].map(cell => ({
    text: cell.textContent, rowSpan: cell.rowSpan, colSpan: cell.colSpan,
  }))));

  function parseDetail(doc, shipmentNumber) {
    const exactShipment = new RegExp(`(?:^|\\s)#\\s*${shipmentNumber}(?=\\s|$)`);
    const heading = [...doc.querySelectorAll("h4")].map(node => clean(node.textContent)).find(value => value.includes("쉽먼트 상태") && exactShipment.test(value));
    if (!heading) throw new Error(`쉽먼트 ${shipmentNumber} 상세를 확인하지 못했습니다. 로그인을 확인해 주세요.`);
    const status = heading.match(/쉽먼트\s*상태\s*:\s*(.+)$/)?.[1]?.trim();
    if (status !== "마감") return { shipmentNumber, status: status || "확인 필요", totalDelivered: null, totalReceived: null, lines: [] };
    const table = doc.querySelector("#shipmentDetailTable");
    if (!table) throw new Error(`쉽먼트 ${shipmentNumber}의 SKU 표가 없습니다.`);
    const rows = tableRows(table), expected = ["박스", "발주번호", "SKU", "SKU 이름", "SKU 바코드", "납품수량", "입고수량"];
    if (JSON.stringify(rows[0]) !== JSON.stringify(expected)) throw new Error("쿠팡 쉽먼트 표의 열이 변경되었습니다. 수집을 중단했습니다.");
    const lines = rows.slice(1).map(row => {
      if (row.length !== 7 || !/^\d+$/.test(row[1]) || !/^\d+$/.test(row[2])) throw new Error("발주번호 또는 SKU를 정확히 읽지 못했습니다.");
      return { boxId: row[0], purchaseOrderNumber: row[1], skuId: row[2], productName: row[3], barcode: row[4],
        deliveredQuantity: number(row[5]), receivedQuantity: number(row[6]) };
    });
    const total = [...doc.querySelectorAll("table")].map(tableRows).find(rows => rows[0]?.includes("총 입고 수량"));
    if (!total || total.length !== 2 || !lines.length) throw new Error("쉽먼트 총수량을 확인하지 못했습니다.");
    const totalDelivered = number(total[1][total[0].indexOf("총 납품 수량")]);
    const totalReceived = number(total[1][total[0].indexOf("총 입고 수량")]);
    if (lines.reduce((n, line) => n + line.deliveredQuantity, 0) !== totalDelivered
      || lines.reduce((n, line) => n + line.receivedQuantity, 0) !== totalReceived) throw new Error("SKU 수량과 쉽먼트 총수량이 다릅니다. 수집을 중단했습니다.");
    const keys = lines.map(line => JSON.stringify([line.boxId, line.purchaseOrderNumber, line.skuId]));
    if (new Set(keys).size !== keys.length) throw new Error("동일 박스의 SKU가 중복되었습니다.");
    return { shipmentNumber, status, totalDelivered, totalReceived, lines };
  }

  function parseList(doc, page) {
    const table = doc.querySelector("#parcel-tab");
    const script = [...doc.querySelectorAll("script")].map(node => node.textContent).find(value => value.includes("bootpag(") && value.includes("parcel-pagination"));
    const total = script?.match(/\btotal\s*:\s*(\d+)/)?.[1];
    const current = script?.match(/\bpage\s*:\s*(\d+)/)?.[1];
    if (!table || total === undefined || Number(current) !== page || Number(total) > 1000) throw new Error("쉽먼트 목록 전체 범위를 확인하지 못했습니다. 로그인을 확인해 주세요.");
    const rows = [...table.querySelectorAll("tr[data-id]")].map(row => {
      const shipmentNumber = row.getAttribute("data-id"), status = clean(row.cells[1]?.textContent);
      if (!/^\d+$/.test(shipmentNumber || "") || !status || row.getAttribute("data-type") !== "PARCEL") throw new Error("쉽먼트 목록 형식이 변경되었습니다.");
      return { shipmentNumber, status };
    });
    if (Number(total) > 1 && !rows.length) throw new Error("쉽먼트 목록의 일부 페이지가 비어 있습니다.");
    return { totalPages: Number(total), rows };
  }

// 응답에 목록이 없으면 한 번 더 묻고, 그래도 없으면 "조회안됨"으로 기록한다(로그인 문제는 응답 오류·이동으로 따로 걸러진다).
async function getSkuStatusFor(skuId, signal) {
  const first = await getSkuStatusOnce(skuId, signal);
  if (first) return first;
  await new Promise(resolve => setTimeout(resolve, 1000));
  return (await getSkuStatusOnce(skuId, signal)) || { skuId, orderStatus: "조회안됨" };
}
async function getSkuStatusOnce(skuId, signal) {
    const request = new AbortController(), abort = () => request.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, 30000);
    try {
      const response = await fetch("/plan/v1/ticket/sku/listTicketSku?locale=ko", {
        method: "POST", credentials: "same-origin", cache: "no-store", signal: request.signal,
        headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
        body: JSON.stringify({ skuId, skuName: "", barcode: "", orderingStatus: "", unit1: "", unit2: "", issueStatus: "", issueType: "", size: 10, page: 1 }),
      });
      if (!response.ok || response.redirected || new URL(response.url).origin !== location.origin) throw new Error(`SKU ${skuId} 공급상태 조회에 실패했습니다.`);
      const body = await response.json().catch(() => null); const content = body?.content;
      if (!Array.isArray(content)) return null;
      // 비슷한 번호가 함께 검색될 수 있어 정확히 같은 SKU만 쓴다. 없거나 처음 보는 상태는 멈추지 않고 그대로 기록한다(사이트에서 검토로 분류).
      const exact = content.find(item => String(item?.skuId) === skuId);
      const orderStatus = exact ? clean(exact.orderStatus).slice(0, 20) || "미확인" : "조회안됨";
      return { skuId, orderStatus };
    } catch (error) {
      if (request.signal.aborted && !signal?.aborted) throw new Error("SKU 공급상태 조회 응답이 30초 이상 지연됐습니다. 잠시 후 다시 가져와 주세요.");
      throw error;
    } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
  }

  async function collect(purchaseOrderNumbers, progress = () => {}, signal) {
    if (location.origin !== "https://supplier.coupang.com") throw new Error("Supplier Hub에서 실행해 주세요.");
    const pos = [...new Set(purchaseOrderNumbers)];
    if (!pos.length || pos.length > 200 || !pos.every(po => /^\d{1,20}$/.test(po))) throw new Error("발주번호를 1~200개 입력해 주세요.");
    async function getDocument(url) {
      const request = new AbortController(), abort = () => request.abort();
      if (signal?.aborted) abort();
      signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, 30000);
      try {
        const response = await fetch(url, { credentials: "same-origin", cache: "no-store", signal: request.signal,
          ...(url.includes("/list?") ? { headers: { "X-Requested-With": "XMLHttpRequest" } } : {}) });
        if (!response.ok || response.redirected || new URL(response.url).origin !== location.origin) throw new Error("쿠팡 조회가 실패했습니다. 다시 로그인한 뒤 가져와 주세요.");
        return new DOMParser().parseFromString(await response.text(), "text/html");
      } catch (error) {
        if (request.signal.aborted && !signal?.aborted) throw new Error("쿠팡 조회 응답이 30초 이상 지연됐습니다. 잠시 후 다시 가져와 주세요.");
        throw error;
      } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
    }
    async function list(po) {
      const found = [], seen = new Set();
      let pages = 1;
      for (let page = 1; page <= pages; page++) {
        const query = new URLSearchParams({ pageNumber: String(page), centerCode: "", carrierCode: "", estimatedDeliveryDate: "", shipmentSeq: "", purchaseOrderSeq: po });
        const result = parseList(await getDocument(`/ibs/shipment/parcel/list?${query}`), page);
        if (page > 1 && result.totalPages !== pages) throw new Error("조회 중 쉽먼트 목록이 바뀌었습니다. 다시 가져와 주세요.");
        pages = result.totalPages;
        for (const row of result.rows) {
          if (seen.has(row.shipmentNumber)) throw new Error("페이지 간 쉽먼트가 중복되었습니다. 다시 가져와 주세요.");
          seen.add(row.shipmentNumber); found.push(row);
        }
      }
      return found.sort((a, b) => a.shipmentNumber.localeCompare(b.shipmentNumber));
    }
    const orders = [], shipments = new Map();
    for (const [index, po] of pos.entries()) {
      progress(`발주 ${index + 1}/${pos.length} · ${po} 조회 중`);
      const found = await list(po);
      for (const row of found) {
        const previous = shipments.get(row.shipmentNumber);
        if (previous && previous.status !== row.status) throw new Error("조회 중 쉽먼트 상태가 바뀌었습니다. 다시 가져와 주세요.");
        if (!previous) {
          const receipt = row.status === "마감" ? parseDetail(await getDocument(`/ibs/shipment/parcel/${row.shipmentNumber}`), row.shipmentNumber)
            : { ...row, totalDelivered: null, totalReceived: null, lines: [] };
          if (receipt.status !== row.status) throw new Error("목록과 상세의 쉽먼트 상태가 다릅니다. 다시 가져와 주세요.");
          shipments.set(row.shipmentNumber, receipt);
        }
        const receipt = shipments.get(row.shipmentNumber);
        if (receipt.status === "마감" && !receipt.lines.some(line => line.purchaseOrderNumber === po)) throw new Error("쉽먼트 상세에 검색한 발주번호가 없습니다.");
      }
      // Detect page shifts and status changes rather than declaring partial collection complete.
      if (JSON.stringify(await list(po)) !== JSON.stringify(found)) throw new Error("조회 중 쉽먼트 목록이 바뀌었습니다. 다시 가져와 주세요.");
      orders.push({ purchaseOrderNumber: po, shipmentNumbers: found.map(row => row.shipmentNumber) });
    }
    return { schemaVersion: 1, source: "supplier-hub-shipments", collectedAt: new Date().toISOString(), orders, shipments: [...shipments.values()] };
  }

  // The logistics-receipt flow receives an explicit, server-selected shipment list.
  // It deliberately does not enumerate Supplier Hub lists or infer additional shipments.
  async function collectShipments(targets, progress = () => {}, signal) {
    if (location.origin !== "https://supplier.coupang.com") throw new Error("Supplier Hub에서 실행해 주세요.");
    const values = Array.isArray(targets) ? targets : [];
    const normalizedTargets = values.map(target => ({
      shipmentNumber: clean(typeof target === "string" ? target : target?.shipmentNumber),
      expectedDate: clean(target?.expectedDate), centerName: clean(target?.centerName), source: clean(target?.source),
      purchaseOrderNumbers: Array.isArray(target?.purchaseOrderNumbers) ? target.purchaseOrderNumbers.map(value => clean(value)) : [],
    }));
    const shipmentNumbers = normalizedTargets.map(target => target.shipmentNumber);
    if (!shipmentNumbers.length || shipmentNumbers.length > 200 || !normalizedTargets.every(target => /^\d{1,20}$/.test(target.shipmentNumber)
      && /^\d{4}-\d{2}-\d{2}/.test(target.expectedDate) && target.centerName && ["dispatch", "aside"].includes(target.source)
      && target.purchaseOrderNumbers.every(value => /^\d{1,20}$/.test(value))
      && (target.source === "aside" || target.purchaseOrderNumbers.length > 0))) {
      throw new Error("NOID-B의 쉽먼트 대상 목록을 정확히 확인하지 못했습니다.");
    }
    if (new Set(shipmentNumbers).size !== shipmentNumbers.length) throw new Error("NOID-B의 쉽먼트 대상 목록에 중복이 있습니다. 수집을 중단했습니다.");
    async function getDocument(shipmentNumber) {
      const request = new AbortController(), abort = () => request.abort();
      if (signal?.aborted) abort();
      signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, 30000);
      try {
        const response = await fetch(`/ibs/shipment/parcel/${shipmentNumber}`, { credentials: "same-origin", cache: "no-store", signal: request.signal });
        if (!response.ok || response.redirected || new URL(response.url).origin !== location.origin || !new URL(response.url).pathname.startsWith("/ibs/shipment/parcel/")) {
          throw new Error("쿠팡 조회가 실패했습니다. 다시 로그인한 뒤 가져와 주세요.");
        }
        return new DOMParser().parseFromString(await response.text(), "text/html");
      } catch (error) {
        if (request.signal.aborted && !signal?.aborted) throw new Error("쿠팡 조회 응답이 30초 이상 지연됐습니다. 잠시 후 다시 가져와 주세요.");
        throw error;
      } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
    }
    const getSkuStatus = skuId => getSkuStatusFor(skuId, signal);
    const shipments = [];
    for (const [index, shipmentNumber] of shipmentNumbers.entries()) {
      progress(`쉽먼트 ${index + 1}/${shipmentNumbers.length} · ${shipmentNumber} 조회 중`);
      const receipt = parseDetail(await getDocument(shipmentNumber), shipmentNumber);
      if (!["마감", "발송 완료", "발송 가능"].includes(receipt.status)) {
        throw new Error(`쉽먼트 ${shipmentNumber}의 상태를 처리할 수 없습니다. 수집을 중단했습니다.`);
      }
      const target = normalizedTargets[index];
      if (receipt.status === "마감" && target.source === "dispatch") {
        const detailPos = [...new Set(receipt.lines.map(line => line.purchaseOrderNumber))].sort();
        const expectedPos = [...new Set(target.purchaseOrderNumbers)].sort();
        if (JSON.stringify(detailPos) !== JSON.stringify(expectedPos)) throw new Error(`쉽먼트 ${shipmentNumber} 상세의 발주번호가 NOID-B 출고 대상과 다릅니다. 수집을 중단했습니다.`);
      }
      shipments.push(receipt);
    }
    const skuIds = [...new Set(shipments.filter(receipt => receipt.status === "마감").flatMap(receipt => receipt.lines.map(line => line.skuId)))].sort();
    const skuStatuses = [];
    for (const [index, skuId] of skuIds.entries()) {
      progress(`공급상태 ${index + 1}/${skuIds.length} · SKU ${skuId} 조회 중`);
      skuStatuses.push(await getSkuStatus(skuId));
    }
    return { source: "supplier-hub-shipments", schemaVersion: 3, collectedAt: new Date().toISOString(), requestedShipmentNumbers: shipmentNumbers, shipments, skuStatuses };
  }
  // 목록 표의 머리글로 열 위치를 찾는다. 상태 열은 기존 확인대로 두 번째 칸이다.
  function listColumns(table) {
    const headRows = [...table.querySelectorAll("tr")].filter(row => !row.hasAttribute("data-id") && row.querySelector("th"));
    if (!headRows.length) throw new Error("쉽먼트 목록의 머리글을 찾지 못했습니다.");
    const grid = tableRows({ rows: headRows });
    const header = grid[grid.length - 1];
    const find = test => header.findIndex(value => test(value.replace(/\s+/g, "")));
    const date = find(value => /입고예정|도착예정|납품예정/.test(value));
    const center = find(value => /센터/.test(value));
    if (date < 0 || center < 0) throw new Error(`쉽먼트 목록에서 입고예정일·센터 열을 찾지 못했습니다. (머리글: ${header.join(" | ")}) 이 문구를 Claude에게 알려 주세요.`);
    return { date, center };
  }
  const isoDate = value => {
    const match = clean(value).match(/(\d{4})[-./년]\s*(\d{1,2})[-./월]\s*(\d{1,2})/);
    return match ? `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}` : "";
  };
  function parseListWithDates(doc, page) {
    const base = parseList(doc, page), table = doc.querySelector("#parcel-tab"), columns = listColumns(table);
    const rows = [...table.querySelectorAll("tr[data-id]")].map(row => {
      const expectedDate = isoDate(row.cells[columns.date]?.textContent), centerName = clean(row.cells[columns.center]?.textContent);
      if (!expectedDate || !centerName) throw new Error(`쉽먼트 ${row.getAttribute("data-id")}의 입고예정일·센터를 읽지 못했습니다.`);
      return { expectedDate, centerName };
    });
    return { totalPages: base.totalPages, rows: base.rows.map((row, index) => ({ ...row, ...rows[index] })) };
  }

  // 0.9.18: 동시에 몇 건씩 조회할지. 쿠팡에 부담이 가지 않게 4건으로 둔다.
  const LIST_BATCH = 4, DETAIL_BATCH = 4;
  /** items를 limit개씩 동시에 처리하고, 결과는 items 순서대로 돌려준다. 하나라도 실패하면 나머지를 멈춘다. */
  async function runPool(items, limit, worker, onDone = () => {}, signal) {
    const results = new Array(items.length);
    let next = 0, done = 0, failed = null;
    async function lane() {
      while (!failed && next < items.length) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const index = next++;
        try { results[index] = await worker(items[index], index); }
        catch (error) { failed ||= error; throw error; }
        done += 1; onDone(done);
      }
    }
    const lanes = Array.from({ length: Math.min(limit, items.length) }, lane);
    const settled = await Promise.allSettled(lanes);
    if (failed) throw failed;
    const rejected = settled.find(item => item.status === "rejected");
    if (rejected) throw rejected.reason;
    return results;
  }

  // 사용자 확정(2026-10-08): 쿠팡 쉽먼트 목록 전체를 훑어 기준일 이후 입고예정인 '마감' 쉽먼트를 모두 가져온다.
  // 0.9.9(2026-10-11): 사이트가 이미 받은 마감 쉽먼트(knownShipmentNumbers)는 상세를 다시 열지 않는다.
  // 마감은 다시 바뀌지 않고 사이트가 그대로 보관한다. 공급상태도 새 쉽먼트의 SKU만 조회한다(이미 받은 건 사이트가 예전 값 유지).
  async function collectClosedSince(since, progress = () => {}, signal, knownShipmentNumbers = []) {
    if (location.origin !== "https://supplier.coupang.com") throw new Error("Supplier Hub에서 실행해 주세요.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(since || "")) throw new Error("NOID-B의 시작 기준일을 확인하지 못했습니다.");
    async function getDocument(url) {
      const request = new AbortController(), abort = () => request.abort();
      if (signal?.aborted) abort();
      signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, 30000);
      try {
        const response = await fetch(url, { credentials: "same-origin", cache: "no-store", signal: request.signal,
          ...(url.includes("/list?") ? { headers: { "X-Requested-With": "XMLHttpRequest" } } : {}) });
        if (!response.ok || response.redirected || new URL(response.url).origin !== location.origin) throw new Error("쿠팡 조회가 실패했습니다. 다시 로그인한 뒤 가져와 주세요.");
        return new DOMParser().parseFromString(await response.text(), "text/html");
      } catch (error) {
        if (request.signal.aborted && !signal?.aborted) throw new Error("쿠팡 조회 응답이 30초 이상 지연됐습니다. 잠시 후 다시 가져와 주세요.");
        throw error;
      } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
    }
    // 0.9.18(2026-12-03): 예전에는 목록을 1쪽~끝쪽까지 한 쪽씩 전부 읽어 쉽먼트가 쌓일수록 느려졌다.
    // 이제 4쪽씩 동시에 읽고, 목록이 입고예정일 최신순으로 이어지는 것이 확인되면 기준일보다 오래된 쪽에서 멈춘다.
    // 순서가 섞여 있으면(최신순이 아니면) 멈추지 않고 예전처럼 끝까지 읽는다.
    const found = new Map();
    const readPage = async page => {
      const query = new URLSearchParams({ pageNumber: String(page), centerCode: "", carrierCode: "", estimatedDeliveryDate: "", shipmentSeq: "", purchaseOrderSeq: "" });
      return parseListWithDates(await getDocument(`/ibs/shipment/parcel/list?${query}`), page);
    };
    progress("쿠팡 쉽먼트 목록 1쪽 확인 중");
    const first = await readPage(1);
    const pages = first.totalPages;
    let newestFirst = true, previousDate = "", reachedOld = false, readCount = 1;
    const take = result => {
      for (const row of result.rows) {
        if (previousDate && row.expectedDate > previousDate) newestFirst = false;
        previousDate = row.expectedDate;
        if (row.status === "마감" && row.expectedDate >= since && !found.has(row.shipmentNumber)) found.set(row.shipmentNumber, row);
      }
      const last = result.rows[result.rows.length - 1];
      if (newestFirst && last && last.expectedDate < since) reachedOld = true;
    };
    take(first);
    for (let start = 2; start <= pages && !reachedOld; start += LIST_BATCH) {
      const batch = [];
      for (let page = start; page < start + LIST_BATCH && page <= pages; page++) batch.push(page);
      progress(`쿠팡 쉽먼트 목록 ${batch[0]}~${batch[batch.length - 1]}/${pages}쪽 확인 중`);
      const results = await Promise.all(batch.map(readPage));
      for (const result of results) {
        if (result.totalPages !== pages) throw new Error("조회 중 쉽먼트 목록이 바뀌었습니다. 다시 가져와 주세요.");
        take(result); readCount += 1;
        if (reachedOld) break;
      }
    }
    const allClosed = [...found.values()].sort((a, b) => a.shipmentNumber.localeCompare(b.shipmentNumber));
    if (!allClosed.length) throw new Error(`${since} 이후 입고예정인 마감 쉽먼트가 쿠팡 목록에 없습니다.`);
    const known = new Set((Array.isArray(knownShipmentNumbers) ? knownShipmentNumbers : []).map(value => String(value)));
    const targets = allClosed.filter(target => !known.has(target.shipmentNumber));
    if (!targets.length) return { nothingNew: true, closedCount: allClosed.length };
    const shipmentMetadata = {};
    // 0.9.18: 상세·공급상태를 한 건씩 기다리지 않고 4건씩 동시에 조회한다(결과 순서는 그대로).
    const shipments = await runPool(targets, DETAIL_BATCH, async target => {
      const receipt = parseDetail(await getDocument(`/ibs/shipment/parcel/${target.shipmentNumber}`), target.shipmentNumber);
      if (receipt.status !== "마감") throw new Error(`쉽먼트 ${target.shipmentNumber}의 상태가 목록과 다릅니다. 다시 가져와 주세요.`);
      shipmentMetadata[target.shipmentNumber] = { expectedDate: target.expectedDate, centerName: target.centerName };
      return receipt;
    }, done => progress(`마감 쉽먼트 상세 ${done}/${targets.length} 조회 중 (목록 ${readCount}/${pages}쪽 확인)`), signal);
    const skuIds = [...new Set(shipments.flatMap(receipt => receipt.lines.map(line => line.skuId)))].sort();
    const skuStatuses = await runPool(skuIds, DETAIL_BATCH, skuId => getSkuStatusFor(skuId, signal),
      done => progress(`공급상태 ${done}/${skuIds.length} 조회 중`), signal);
    return { source: "supplier-hub-shipments", schemaVersion: 3, mode: "hub-closed", since, collectedAt: new Date().toISOString(),
      requestedShipmentNumbers: targets.map(target => target.shipmentNumber), shipments, skuStatuses, shipmentMetadata };
  }
  const api = { runPool, expandRows, parseDetail, parseList, collect, collectShipments, collectClosedSince, listColumns, parseListWithDates };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.NoidbShipmentReceipts = api;
})(globalThis);
