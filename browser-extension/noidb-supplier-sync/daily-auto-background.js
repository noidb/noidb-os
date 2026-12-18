"use strict";
// 1.5.3(2026-12-18) 매일 '최신정보 업데이트' 자동 실행. NOID-B 작업센터 화면이 단계를 요청하면 쿠팡 탭 하나로 차례대로 실행하고
// 단계마다 진행·결과를 그 화면으로 돌려준다. 결과 기록(마지막 처리 시각)은 사이트 화면이 자기 서버에 남긴다.
// 지금 단계: receipts(쉽먼트 '입고결과 일괄 가져오기' — 다른 확장 NOID-B Supplier Hub 칸의 버튼을 대신 누름), wims(공용 wimsSendAll),
// supply(1번 상품공급상태: daily-supply-status.js가 쿠팡 목록 조회로 전부 읽음 → 사이트가 드라이브에 파일로 저장·반영),
// settlement(6번 입고상세내역: 엑셀 대신 /scm/receive/detail 표를 주간업무와 같은 검증 수집기로 최근 31일 전부 읽어 사이트로 넘김).
// 쿠팡 로그인이 풀려 있으면 로그인 화면에서 최대 15분 기다렸다가 이어서 한다.
const DAILY_ALLOWED_ORIGINS = ["https://noidb-os.vercel.app", "http://localhost:3000"];
const DAILY_SHIPMENT_URL = "https://supplier.coupang.com/ibs/asn/active";
const DAILY_STEPS = ["supply", "receipts", "wims", "settlement"];
let dailyRunning = null; // { requestId, requesterTabId, step }

const dailySleep = ms => new Promise(r => setTimeout(r, ms));
async function dailyTell(run, step, status, text, result) {
  await chrome.tabs.sendMessage(run.requesterTabId, { type: "NOIDB_DAILY_STATUS", requestId: run.requestId, step, status, text, result }).catch(() => undefined);
}

/** 쿠팡 탭을 target 주소로 보내고, 로그인 화면이면 사용자가 로그인할 때까지(최대 15분) 기다린다. */
async function dailyOpenSupplier(run, step, tabId, target) {
  if (tabId == null || !(await chrome.tabs.get(tabId).catch(() => null))) tabId = (await chrome.tabs.create({ url: target, active: true })).id;
  else await chrome.tabs.update(tabId, { url: target, active: true });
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
async function dailySettlement(run, tabId) {
  const requestId = `daily_settle_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  // 1.5.8: 사이트가 이미 반영된 마지막 입고일 3일 전을 넘겨 주면 거기부터만 읽는다(매번 한 달 전부 읽지 않음).
  const wanted = String(run.options?.settlementStartDate || "");
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(wanted) && wanted >= dailyKstDate(-30) && wanted <= dailyKstDate(0) ? wanted : dailyKstDate(-30);
  const session = { requestId, startDate, endDate: dailyKstDate(0), requesterTabId: run.requesterTabId, requesterUrl: "", supplierTabId: null, createdAt: Date.now(), state: "collecting", pages: [] };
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

async function dailyRun(run, steps) {
  regActive += 1; // 진행 중에는 확장 자동 새로고침을 미룬다
  let tabId = null;
  let allOk = true;
  try {
    for (const step of steps) {
      run.step = step;
      await dailyTell(run, step, "working", "시작합니다…");
      let result;
      try {
        if (step === "receipts") ({ tabId, result } = await dailyReceipts(run, tabId));
        else if (step === "supply") ({ tabId, result } = await dailySupply(run, tabId));
        else if (step === "settlement") ({ tabId, result } = await dailySettlement(run, tabId));
        else if (step === "wims") {
          tabId = await dailyOpenSupplier(run, "wims", tabId, WIMS_URL);
          result = await wimsSendAll({ tabId, settleMs: 20000, say: text => dailyTell(run, "wims", "working", text) });
          // 1.5.7: 쿠팡 WIMS 표가 늦게 그려져 한 쪽을 못 읽으면 한 번 더 시도한다(2026-12-18 '2페이지가 42행으로…' 실패).
          if (!result?.ok) {
            await dailyTell(run, "wims", "working", `한 번 더 시도합니다(${result?.error || "실패"})`);
            result = await wimsSendAll({ tabId, settleMs: 25000, say: text => dailyTell(run, "wims", "working", `다시 시도 · ${text}`) });
          }
        } else result = { ok: false, error: "모르는 단계입니다." };
      } catch (error) {
        result = { ok: false, error: String(error?.message || error) };
      }
      if (!result?.ok) allOk = false;
      await dailyTell(run, step, result?.ok ? "done" : "error", result?.ok ? (result.text || "완료") : (result?.error || "실패했습니다."), result);
    }
  } finally {
    regActive = Math.max(0, regActive - 1);
    dailyRunning = null;
    await dailyTell(run, "all", allOk ? "finished" : "finished-with-error", allOk ? "모두 끝났습니다." : "일부 단계가 실패했습니다.");
    // 모두 성공하면 쿠팡 탭을 닫고 NOID-B 화면으로 돌아간다. 실패하면 확인할 수 있게 남긴다.
    if (allOk && tabId != null) await chrome.tabs.remove(tabId).catch(() => undefined);
    await chrome.tabs.update(run.requesterTabId, { active: true }).catch(() => undefined);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "NOIDB_DAILY_RUN" && message?.type !== "NOIDB_DAILY_PING") return false;
  let origin = "";
  try { origin = new URL(sender.url).origin; } catch { /* 무시 */ }
  if (!DAILY_ALLOWED_ORIGINS.includes(origin) || !Number.isInteger(sender.tab?.id) || sender.frameId !== 0) { sendResponse({ accepted: false, error: "허용되지 않은 화면입니다." }); return false; }
  if (message.type === "NOIDB_DAILY_PING") { sendResponse({ ok: true, version: chrome.runtime.getManifest().version, steps: DAILY_STEPS, running: dailyRunning ? { requestId: dailyRunning.requestId, step: dailyRunning.step } : null }); return false; }
  const steps = Array.isArray(message.steps) ? message.steps.filter(s => DAILY_STEPS.includes(s)) : [];
  if (typeof message.requestId !== "string" || !steps.length) { sendResponse({ accepted: false, error: "실행할 단계가 없습니다." }); return false; }
  if (dailyRunning) { sendResponse({ accepted: false, error: "이미 자동 업데이트가 진행 중입니다." }); return false; }
  if (typeof regActive === "number" && regActive > 0) { sendResponse({ accepted: false, error: "쿠팡 자동 입력이 진행 중입니다. 끝난 뒤 다시 눌러 주세요." }); return false; }
  dailyRunning = { requestId: message.requestId, requesterTabId: sender.tab.id, step: steps[0], options: message.options && typeof message.options === "object" ? message.options : {} };
  sendResponse({ accepted: true, steps });
  void dailyRun(dailyRunning, steps);
  return false;
});
