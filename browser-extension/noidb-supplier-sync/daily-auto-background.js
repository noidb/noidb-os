"use strict";
// 1.5.3(2026-12-18) 매일 '최신정보 업데이트' 자동 실행. NOID-B 작업센터 화면이 단계를 요청하면 쿠팡 탭 하나로 차례대로 실행하고
// 단계마다 진행·결과를 그 화면으로 돌려준다. 결과 기록(마지막 처리 시각)은 사이트 화면이 자기 서버에 남긴다.
// 지금 단계: receipts(쉽먼트 '입고결과 일괄 가져오기' — 다른 확장 NOID-B Supplier Hub 칸의 버튼을 대신 누름), wims(공용 wimsSendAll),
// supply(1번 상품공급상태: daily-supply-status.js가 쿠팡 목록 조회로 전부 읽음 → 사이트가 드라이브에 파일로 저장·반영),
// settlement(6번 입고상세내역: 엑셀 대신 /scm/receive/detail 표를 주간업무와 같은 검증 수집기로 최근 31일 전부 읽어 사이트로 넘김).
// 쿠팡 로그인이 풀려 있으면 로그인 화면에서 최대 15분 기다렸다가 이어서 한다.
const DAILY_ALLOWED_ORIGINS = ["https://noidb-os.vercel.app", "http://localhost:3000"];
const DAILY_SHIPMENT_URL = "https://supplier.coupang.com/ibs/asn/active";
const DAILY_STEPS = ["supply", "orders", "receipts", "wims", "settlement"];
let dailyRunning = null; // { requestId, requesterTabId, step }

const dailySleep = ms => new Promise(r => setTimeout(r, ms));
async function dailyTell(run, step, status, text, result) {
  run.lastActivity = Date.now();
  await chrome.tabs.sendMessage(run.requesterTabId, { type: "NOIDB_DAILY_STATUS", requestId: run.requestId, step, status, text, result }).catch(() => undefined);
}

/** 쿠팡 탭을 target 주소로 보내고, 로그인 화면이면 사용자가 로그인할 때까지(최대 15분) 기다린다. */
async function dailyOpenSupplier(run, step, tabId, target) {
  if (run.cancelled) throw new Error("중단했습니다.");
  if (tabId == null || !(await chrome.tabs.get(tabId).catch(() => null))) tabId = (await chrome.tabs.create({ url: target, active: true })).id;
  else await chrome.tabs.update(tabId, { url: target, active: true });
  run.tabId = tabId; // 중단 때 닫을 탭
  await regWaitTab(tabId);
  const t0 = Date.now();
  let asked = false;
  while (Date.now() - t0 < 15 * 60 * 1000) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error("쿠팡 탭이 닫혀 멈췄습니다.");
    let url = null;
    try { url = new URL(tab.url || tab.pendingUrl || ""); } catch { /* 아직 주소 없음 */ }
    if (url?.origin === "https://supplier.coupang.com" && !/login/i.test(url.pathname)) {
      if (asked) { // 로그인 뒤 다른 화면(대시보드)으로 갔으면 다시 목표 화면으로
        await chrome.tabs.update(tabId, { url: target, active: true });
        await regWaitTab(tabId);
      }
      return tabId;
    }
    if (url && !asked) {
      asked = true;
      await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
      await dailyTell(run, step, "login", "쿠팡 로그인이 필요합니다. 열린 쿠팡 탭에서 로그인하면 이어서 진행합니다(15분 기다림).");
    }
    await dailySleep(2000);
  }
  throw new Error("쿠팡 로그인을 15분 동안 기다렸지만 로그인되지 않았습니다.");
}

/** 3번 입고결과: 쉽먼트 화면의 '입고결과 일괄 가져오기'를 눌러 끝날 때까지 지켜본다. */
async function dailyReceipts(run, tabId) {
  tabId = await dailyOpenSupplier(run, "receipts", tabId, DAILY_SHIPMENT_URL);
  let started = null;
  for (let i = 0; i < 30 && !started?.started; i++) {
    started = await chrome.tabs.sendMessage(tabId, { type: "NOIDB_AUTO_SHIPMENT_START" }).catch(() => null);
    if (!started?.started) await dailySleep(2000);
  }
  if (!started?.started) return { tabId, result: { ok: false, error: started?.error || "쿠팡 쉽먼트 화면에 '입고결과 일괄 가져오기' 칸이 보이지 않습니다. 크롬 확장 'NOID-B Supplier Hub'가 켜져 있는지 확인해 주세요." } };
  for (const t0 = Date.now(); Date.now() - t0 < 30 * 60 * 1000;) {
    await dailySleep(2500);
    const st = await chrome.tabs.sendMessage(tabId, { type: "NOIDB_AUTO_SHIPMENT_STATUS" }).catch(() => null);
    if (!st) continue;
    if (st.done) return { tabId, result: st.result };
    if (st.text) await dailyTell(run, "receipts", "working", st.text);
  }
  return { tabId, result: { ok: false, error: "30분 안에 입고결과 가져오기가 끝나지 않았습니다." } };
}

/** 1번 상품공급상태: /plan/ticket 화면의 조회 기능으로 전체 SKU 상태를 읽는다. */
async function dailySupply(run, tabId) {
  tabId = await dailyOpenSupplier(run, "supply", tabId, "https://supplier.coupang.com/plan/ticket");
  let started = null;
  for (let i = 0; i < 20 && !started?.started; i++) {
    started = await chrome.tabs.sendMessage(tabId, { type: "NOIDB_AUTO_SUPPLY_START" }).catch(() => null);
    if (!started?.started) await dailySleep(1500);
  }
  if (!started?.started) return { tabId, result: { ok: false, error: "쿠팡 상품공급상태 화면이 응답하지 않습니다(로그인이 풀렸거나 화면이 아직 안 열림)." } };
  for (const t0 = Date.now(); Date.now() - t0 < 20 * 60 * 1000;) {
    await dailySleep(2000);
    const st = await chrome.tabs.sendMessage(tabId, { type: "NOIDB_AUTO_SUPPLY_STATUS" }).catch(() => null);
    if (!st) continue;
    if (st.done) return { tabId, result: st.result || { ok: false, error: "결과를 읽지 못했습니다." } };
    if (st.text) await dailyTell(run, "supply", "working", st.text);
  }
  return { tabId, result: { ok: false, error: "20분 안에 상품공급상태를 다 읽지 못했습니다." } };
}

/** 6번 입고상세내역: weekly-background.js의 검증 수집기(세션)를 그대로 써서 최근 31일 표 전체를 받는다. */
function dailyKstDate(offsetDays = 0) {
  return new Date(Date.now() + 9 * 3600000 + offsetDays * 86400000).toISOString().slice(0, 10);
}
/* 1.9.2: 읽는 동안 쿠팡에 입고가 새로 잡히면 건수·행 수가 어긋난다("56페이지가 예상 4행과 다릅니다").
 * 그럴 때는 처음부터 다시 읽되, 아직 늘고 있는 오늘 자료는 빼고 어제까지만 읽는다(오늘 것은 다음 업데이트 때 31일 범위로 들어옴). */
const DAILY_SETTLEMENT_CHANGED = /예상 \d+행과 다릅니다|건수가 변경|마지막 페이지 번호|더 많은 페이지|첫 페이지가 변경|행이 반복|일치하지 않습니다/;
async function dailySettlement(run, tabId) {
  let out;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    out = await dailySettlementOnce(run, tabId, attempt === 0 ? 0 : -1);
    tabId = out.tabId;
    if (out.result.ok || !DAILY_SETTLEMENT_CHANGED.test(out.result.error || "")) break;
    if (attempt < 2) await dailyTell(run, "settlement", "working", "읽는 중에 쿠팡 입고 내역이 바뀌어 처음부터 다시 읽는 중(어제까지)");
  }
  return out;
}
async function dailySettlementOnce(run, tabId, endOffset) {
  const requestId = `daily_settle_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  // 1.5.8: 사이트가 이미 반영된 마지막 입고일 3일 전을 넘겨 주면 거기부터만 읽는다(매번 한 달 전부 읽지 않음).
  const wanted = String(run.options?.settlementStartDate || "");
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(wanted) && wanted >= dailyKstDate(-30) && wanted <= dailyKstDate(0) ? wanted : dailyKstDate(-30);
  const session = { requestId, startDate, endDate: dailyKstDate(endOffset) < startDate ? startDate : dailyKstDate(endOffset), requesterTabId: run.requesterTabId, requesterUrl: "", supplierTabId: null, createdAt: Date.now(), state: "collecting", pages: [] };
  // 로그인 확인 겸 먼저 쿠팡 화면을 열고, 그 탭을 수집 탭으로 등록한 뒤 조회 주소로 보낸다(화면 스크립트가 세션을 보고 읽기 시작).
  tabId = await dailyOpenSupplier(run, "settlement", tabId, "https://supplier.coupang.com/scm/receive/detail");
  session.supplierTabId = tabId;
  await chrome.storage.local.set({ [sessionKey(requestId)]: session });
  try {
    await chrome.tabs.update(tabId, { url: weeklyCore.receiptUrl(session), active: true });
    for (const t0 = Date.now(); Date.now() - t0 < 25 * 60 * 1000;) {
      await dailySleep(2000);
      const current = await storedSession(requestId);
      if (!current) return { tabId, result: { ok: false, error: "입고상세내역 수집이 중단됐습니다(쿠팡 탭이 닫힘)." } };
      if (current.state === "error") return { tabId, result: { ok: false, error: current.errorMessage || "입고상세내역을 읽지 못했습니다." } };
      if (current.state === "complete") {
        const payload = (await chrome.storage.local.get(transferKey(requestId)))[transferKey(requestId)];
        if (!payload) return { tabId, result: { ok: false, error: "입고상세내역 결과를 찾지 못했습니다." } };
        return { tabId, result: { ok: true, text: `${payload.startDate}~${payload.endDate} 입고 ${payload.totalCount}건 읽음`, payload } };
      }
      const read = (current.pages || []).length;
      if (current.pageCount) await dailyTell(run, "settlement", "working", `입고상세내역 ${read}/${current.pageCount}페이지 읽는 중`);
    }
    return { tabId, result: { ok: false, error: "25분 안에 입고상세내역을 다 읽지 못했습니다." } };
  } finally {
    await chrome.storage.local.remove([sessionKey(requestId), transferKey(requestId)]);
  }
}


/* ---------- 2번 신규발주서(1.6.0, 2026-12-18) ----------
 * 사용자 결정: 상태 '거래처확인요청'(RP)인 새 발주서만, 발주유형 '매입용'(FOR_RECEIVING) 제외, 발주수량 그대로 전부 확정.
 * 확정은 쿠팡 발주 수정 화면(/scm/purchase/order/modify/{발주번호})의 '저장'과 같다(업체납품가능수량=발주수량으로 채워져 있음).
 * 1.9.0: 확정은 '발주서 업로드 양식'을 '발주확정 파일 업로드'로 올리는 방식(수정 '저장'은 거래처수정 단계라 확정이 아님). 대상=거래처확인요청·거래처수정 상태.
 * 1.8.7(2026-12-22 사용자 결정): 확인 단계 없이 '업데이트'만 누르면 바로 자동 확정한다(매입용 제외).
 * 이상(발주수량 0·비정상적으로 큰 수량·수량 불일치·읽기 실패)인 발주서만 건너뛰고 이유를 보여 준다. 확정 목록은 결과로 남긴다.
 * 확정이 끝나면 '발주확정' 상태(매입용 제외)·입고예정일 오늘 이후 발주서를 화면의 '발주서' 버튼과 같은 zip으로 받아 사이트에 넘긴다.
 */
const DAILY_ORDERS_URL = "https://supplier.coupang.com/po-web/purchase/order/list";
async function dailyAskTab(tabId, message, tries = 20) {
  let last = null;
  for (let i = 0; i < tries; i++) {
    last = await chrome.tabs.sendMessage(tabId, message).catch(error => ({ ok: false, error: String(error?.message || error), noAnswer: true }));
    if (last && !last.noAnswer) return last;
    await dailySleep(1500);
  }
  return last || { ok: false, error: "쿠팡 화면이 응답하지 않습니다." };
}
const dailyOrderLine = o => `${o.seq} · ${o.center} · 입고 ${o.expectedDate} · ${o.orderQty}개${o.skuName ? ` · ${o.skuName.slice(0, 30)}` : ""}`;

/** 쿠팡 발주 수정 화면에서 수량이 발주수량 그대로인지 확인하고 '저장'을 누른다. 알림창은 기록하고 닫는다. */
async function dailyConfirmOne(tabId, order, log) {
  await chrome.tabs.update(tabId, { url: `https://supplier.coupang.com/scm/purchase/order/modify/${order.seq}` });
  await regWaitTab(tabId);
  await dailySleep(1500);
  const target = { tabId };
  const dialogs = [];
  const onEvent = (source, method, params) => {
    if (source.tabId !== tabId || method !== "Page.javascriptDialogOpening") return;
    const message = String(params.message || "");
    // 알림(alert)은 닫고, 질문(confirm)은 확정·저장 질문만 '확인'. 삭제·취소 질문은 '취소'.
    const accept = params.type === "alert" || (/확정|저장|수정|진행/.test(message) && !/삭제|취소|반려/.test(message));
    dialogs.push(`${params.type}: ${message.slice(0, 150)} → ${accept ? "확인" : "취소"}`);
    chrome.debugger.sendCommand(target, "Page.handleJavaScriptDialog", { accept }).catch(() => undefined);
  };
  await chrome.debugger.attach(target, "1.3");
  chrome.debugger.onEvent.addListener(onEvent);
  try {
    await chrome.debugger.sendCommand(target, "Page.enable").catch(() => undefined);
    const check = await chrome.debugger.sendCommand(target, "Runtime.evaluate", { returnByValue: true, expression: `(() => {
      const status = document.querySelector('input[name="purchaseOrderStatus"]')?.value || "";
      const seq = document.querySelector('input[name="purchaseOrderSeq"]')?.value || "";
      const counts = [...document.querySelectorAll('input[name="partnerConfirmedCount"]')];
      const ordered = [...document.querySelectorAll('input[name="purchaseOrderCnt"]')];
      const rows = counts.map((input, i) => ({ confirmed: Number(input.value), ordered: Number(ordered[i]?.value) }));
      const save = document.querySelector("button.btn-save");
      return { status, seq, rows, hasSave: Boolean(save && save.offsetParent !== null && !save.disabled) };
    })()` });
    const info = check?.result?.value || {};
    if (info.seq !== order.seq) return { ok: false, error: `${order.seq}: 발주 수정 화면을 열지 못했습니다.` };
    if (info.status !== "REQUEST_CONFIRM_PARTNER") return { ok: false, skipped: true, error: `${order.seq}: 이미 '거래처확인요청' 상태가 아닙니다(${info.status || "알 수 없음"}).` };
    if (!info.rows?.length) return { ok: false, error: `${order.seq}: 상품 수량 칸을 찾지 못했습니다.` };
    const bad = info.rows.filter(r => !(r.ordered > 0) || r.confirmed !== r.ordered);
    // 사용자 결정: 발주수량 그대로 확정. 쿠팡이 미리 채운 값이 발주수량과 다르면(이상 신호) 누르지 않고 멈춘다.
    if (bad.length) return { ok: false, error: `${order.seq}: 업체납품가능수량이 발주수량과 달라 확정하지 않았습니다. 쿠팡에서 직접 확인해 주세요.` };
    if (!info.hasSave) return { ok: false, error: `${order.seq}: '저장' 버튼이 보이지 않습니다.` };
    await chrome.debugger.sendCommand(target, "Runtime.evaluate", { expression: `document.querySelector("button.btn-save").click()` });
    // 저장되면 쿠팡이 알림을 띄운 뒤 발주 상세(/get/)로 옮겨 간다.
    for (let i = 0; i < 40; i++) {
      await dailySleep(500);
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab && /\/scm\/purchase\/order\/get\//.test(tab.url || "")) break;
    }
    log.push(...dialogs.map(d => `${order.seq} ${d}`));
    return { ok: true };
  } finally {
    chrome.debugger.onEvent.removeListener(onEvent);
    await chrome.debugger.detach(target).catch(() => undefined);
  }
}

async function dailyOrders(run, tabId) {
  tabId = await dailyOpenSupplier(run, "orders", tabId, DAILY_ORDERS_URL);
  await dailySleep(1500);
  const say = text => dailyTell(run, "orders", "working", text);
  const first = await dailyAskTab(tabId, { type: "NOIDB_AUTO_ORDERS_LIST", days: 30 });
  if (!first?.ok) return { tabId, result: { ok: false, error: first?.error || "쿠팡 발주리스트를 읽지 못했습니다." } };
  const todayKst = dailyKstDate(0);
  const pendingOrder = o => (o.status === "RP" || o.statusName === "거래처수정") && o.expectedDate >= todayKst;
  const candidates = first.orders.filter(o => pendingOrder(o) && o.type !== "FOR_RECEIVING");
  const skippedBuying = first.orders.filter(o => pendingOrder(o) && o.type === "FOR_RECEIVING");
  const MAX_ORDER_QTY = 3000; // 이보다 큰 발주수량은 이상 신호로 보고 자동 확정하지 않는다
  const held = candidates.filter(o => !(Number(o.orderQty) > 0) || Number(o.orderQty) > MAX_ORDER_QTY);
  const toConfirm = candidates.filter(o => !held.includes(o));
  const waiting = held;
  const confirmed = [];
  const failed = [];
  const log = [];
  if (toConfirm.length) {
    // 사용자가 하는 순서 그대로: 발주서 업로드 양식 받기 → 발주확정 파일 업로드(전체 동의→파일→업로드하기). 한 번에 올린다.
    await say(`발주확정 파일 업로드 중(${toConfirm.length}건)`);
    await chrome.tabs.update(tabId, { url: "https://supplier.coupang.com/scm/purchase/upload/form" });
    await regWaitTab(tabId);
    await dailySleep(1500);
    const up = await dailyAskTab(tabId, { type: "NOIDB_AUTO_ORDERS_UPLOAD", seqs: toConfirm.map(o => o.seq) }, 3);
    if (up?.ok) { confirmed.push(...toConfirm); log.push(`업로드 안내: ${up.notice || ""}`); }
    else failed.push(up?.error || "발주확정 파일을 올리지 못했습니다.");
    await dailySleep(5000);
  }
  // 확정 결과를 쿠팡에서 다시 읽어 확인하고, 발주서 파일을 받는다.
  let after = null;
  for (let attempt = 0; attempt < (confirmed.length ? 6 : 1); attempt++) {
    await chrome.tabs.update(tabId, { url: DAILY_ORDERS_URL });
    await regWaitTab(tabId);
    await dailySleep(1500);
    after = await dailyAskTab(tabId, { type: "NOIDB_AUTO_ORDERS_LIST", days: 30 });
    if (!after?.ok) break;
    const stillWaiting = new Map(after.orders.map(o => [o.seq, o]));
    if (confirmed.every(o => stillWaiting.get(o.seq)?.status === "PA")) break;
    await dailySleep(10000);
  }
  if (!after?.ok) return { tabId, result: { ok: false, error: after?.error || "확정 뒤 발주리스트를 다시 읽지 못했습니다." } };
  const bySeq = new Map(after.orders.map(o => [o.seq, o]));
  for (const order of confirmed) if (bySeq.get(order.seq)?.status !== "PA") failed.push(`${order.seq}: 저장했지만 쿠팡 상태가 '발주확정'으로 바뀌지 않았습니다(${bySeq.get(order.seq)?.statusName || "알 수 없음"}).`);
  const today = dailyKstDate(0);
  const fileOrders = after.orders.filter(o => o.status === "PA" && o.type !== "FOR_RECEIVING" && o.expectedDate >= today);
  let file = null;
  if (fileOrders.length) {
    await say(`발주서 파일 받는 중(${fileOrders.length}건)`);
    const got = await dailyAskTab(tabId, { type: "NOIDB_AUTO_ORDERS_FILE", seqs: fileOrders.map(o => o.seq) });
    if (!got?.ok) return { tabId, result: { ok: false, error: got?.error || "발주서 파일을 받지 못했습니다." } };
    file = { base64: got.base64, size: got.size };
    // 쉽먼트 파일에 필요한 '발주서 업로드 양식'(확정수량)도 받는다. 실패해도 발주서 반영은 계속(쉽먼트 단계에서 다시 안내).
    const templates = await dailyAskTab(tabId, { type: "NOIDB_AUTO_ORDERS_TEMPLATES", seqs: fileOrders.map(o => o.seq) });
    if (templates?.ok) file.templates = templates.files; else log.push(`발주서 업로드 양식 받기 실패: ${templates?.error || "응답 없음"}`);
  }
  const confirmedQty = confirmed.reduce((sum, o) => sum + (Number(o.orderQty) || 0), 0);
  const parts = [];
  if (confirmed.length) parts.push(`발주확정 ${confirmed.length}건(수량 합계 ${confirmedQty}개)`);
  if (waiting.length) parts.push(`수량 이상으로 확정 안 함 ${waiting.length}건(발주수량 0 또는 ${MAX_ORDER_QTY}개 초과, 쿠팡에서 직접 확인)`);
  if (skippedBuying.length) parts.push(`매입용 ${skippedBuying.length}건 제외`);
  if (!candidates.length) parts.push("새로 확정할 발주서 없음");
  parts.push(`발주서 파일 ${fileOrders.length}건`);
  parts.push(`확장 ${chrome.runtime.getManifest().version}`);
  const ok = failed.length === 0;
  return {
    tabId,
    result: {
      ok,
      error: ok ? "" : failed.join(" / "),
      text: parts.join(" · "),
      payload: {
        file,
        fileOrders: fileOrders.map(o => o.seq),
        confirmed: confirmed.map(dailyOrderLine),
        waiting: waiting.map(o => ({ seq: o.seq, line: dailyOrderLine(o) })),
        confirmedItems: confirmed.map(o => ({ seq: o.seq, line: dailyOrderLine(o) })),
        skippedBuying: skippedBuying.map(dailyOrderLine),
        confirmedQty,
        log,
      },
    },
  };
}

async function dailyRun(run, steps) {
  regActive += 1; // 진행 중에는 확장 자동 새로고침을 미룬다
  let tabId = null;
  let allOk = true;
  try {
    for (const step of steps) {
      run.step = step;
      run.lastActivity = Date.now();
      await dailyTell(run, step, "working", "시작합니다…");
      let result;
      if (run.cancelled) break;
      try {
        const stopped = new Promise((_, reject) => { run.stop = () => reject(new Error("중단했습니다.")); });
        result = await Promise.race([dailyStep(run, step, tabId), dailyStepTimeout(step), stopped]);
        if (result?.tabId !== undefined) tabId = result.tabId;
        result = result?.result;
      } catch (error) {
        result = { ok: false, error: String(error?.message || error) };
      }
      if (run.cancelled) break;
      if (!result?.ok) allOk = false;
      await dailyTell(run, step, result?.ok ? "done" : "error", result?.ok ? (result.text || "완료") : (result?.error || "실패했습니다."), result);
      // 1.8.2: 한 단계가 실패하면 뒤 단계를 이어 하지 않고 멈춘다(실패를 무시하고 계속 기다리게 하지 않음).
      if (!result?.ok) {
        const rest = steps.slice(steps.indexOf(step) + 1);
        for (const skipped of rest) await dailyTell(run, skipped, "error", `앞 단계(${step}) 실패로 건너뜀 · 실패 이유는 해당 칸 확인`, { ok: false });
        break;
      }
    }
  } finally {
    regActive = Math.max(0, regActive - 1);
    if (dailyRunning === run) dailyRunning = null;
    if (!run.cancelled) await dailyTell(run, "all", allOk ? "finished" : "finished-with-error", allOk ? "모두 끝났습니다." : "실패한 단계가 있어 멈췄습니다.");
    if (allOk && tabId != null && !run.cancelled) await chrome.tabs.remove(tabId).catch(() => undefined);
    await chrome.tabs.update(run.requesterTabId, { active: true }).catch(() => undefined);
  }
}

const DAILY_STEP_LIMIT_MS = { supply: 25, orders: 30, receipts: 35, wims: 30, settlement: 30 };
function dailyStepTimeout(step) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error(`${DAILY_STEP_LIMIT_MS[step] || 30}분 안에 끝나지 않아 멈췄습니다.`)), (DAILY_STEP_LIMIT_MS[step] || 30) * 60000));
}
async function dailyStep(run, step, tabId) {
  let result;
  {
    {
      {
        if (step === "receipts") ({ tabId, result } = await dailyReceipts(run, tabId));
        else if (step === "supply") ({ tabId, result } = await dailySupply(run, tabId));
        else if (step === "settlement") ({ tabId, result } = await dailySettlement(run, tabId));
        else if (step === "orders") ({ tabId, result } = await dailyOrders(run, tabId));
        else if (step === "wims") {
          tabId = await dailyOpenSupplier(run, "wims", tabId, WIMS_URL);
          result = await wimsSendAll({ tabId, settleMs: 20000, say: text => dailyTell(run, "wims", "working", text) });
          // 1.5.7: 쿠팡 WIMS 표가 늦게 그려져 한 쪽을 못 읽으면 한 번 더 시도한다(2026-12-18 '2페이지가 42행으로…' 실패).
          if (!result?.ok) {
            await dailyTell(run, "wims", "working", `한 번 더 시도합니다(${result?.error || "실패"})`);
            result = await wimsSendAll({ tabId, settleMs: 25000, say: text => dailyTell(run, "wims", "working", `다시 시도 · ${text}`) });
          }
        } else result = { ok: false, error: "모르는 단계입니다." };
      }
    }
  }
  return { tabId, result };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!["NOIDB_DAILY_RUN", "NOIDB_DAILY_PING", "NOIDB_DAILY_STOP"].includes(message?.type)) return false;
  let origin = "";
  try { origin = new URL(sender.url).origin; } catch { /* 무시 */ }
  if (!DAILY_ALLOWED_ORIGINS.includes(origin) || !Number.isInteger(sender.tab?.id) || sender.frameId !== 0) { sendResponse({ accepted: false, error: "허용되지 않은 화면입니다." }); return false; }
  if (message.type === "NOIDB_DAILY_PING") { void globalThis.noidbSelfReloadCheck?.("ping"); sendResponse({ ok: true, version: chrome.runtime.getManifest().version, steps: DAILY_STEPS, running: dailyRunning ? { requestId: dailyRunning.requestId, step: dailyRunning.step } : null }); return false; }
  // 1.10.8: 사이트의 '업데이트 중단'. 뒤 단계를 하지 않고 업데이트가 쓰던 쿠팡 탭을 닫는다.
  if (message.type === "NOIDB_DAILY_STOP") {
    const run = dailyRunning;
    if (run && run.requestId === message.requestId) {
      run.cancelled = true;
      dailyRunning = null;
      run.stop?.();
      if (run.tabId != null) void chrome.tabs.remove(run.tabId).catch(() => undefined);
    }
    sendResponse({ ok: true });
    return false;
  }
  const steps = Array.isArray(message.steps) ? message.steps.filter(s => DAILY_STEPS.includes(s)) : [];
  if (typeof message.requestId !== "string" || !steps.length) { sendResponse({ accepted: false, error: "실행할 단계가 없습니다." }); return false; }
  void (async () => {
    if (dailyRunning) {
      // 1.8.2: 멈춘 잠금은 풀고 새로 시작한다(요청 화면 탭이 사라짐 / 같은 탭이 새로고침돼 새로 요청 / 4분째 아무 변화 없음).
      const old = dailyRunning;
      const tabGone = await chrome.tabs.get(old.requesterTabId).then(() => false, () => true);
      const reloaded = old.requesterTabId === sender.tab.id && old.requestId !== message.requestId;
      const quiet = Date.now() - (old.lastActivity || 0) > 4 * 60000;
      if (tabGone || reloaded || quiet || message.force === true) { old.cancelled = true; dailyRunning = null; }
      else { sendResponse({ accepted: false, error: `다른 업데이트(${old.step} 단계)가 진행 중입니다. 쿠팡 탭을 확인하세요. 멈췄다면 4분 뒤 자동으로 풀립니다.` }); return; }
    }
  if (typeof regActive === "number" && regActive > 0) { sendResponse({ accepted: false, error: "쿠팡 자동 입력이 진행 중입니다. 끝난 뒤 다시 눌러 주세요." }); return; }
  dailyRunning = { requestId: message.requestId, requesterTabId: sender.tab.id, step: steps[0], lastActivity: Date.now(), options: message.options && typeof message.options === "object" ? message.options : {} };
  sendResponse({ accepted: true, steps });
  void dailyRun(dailyRunning, steps);
  })();
  return true;
});
