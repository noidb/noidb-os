"use strict";
// 1.6.1(2026-12-18) 쿠폰 자동 분류용 '상품 기회 탐색' 읽기. NOID-B '쿠폰 자동 분류' 화면이 NOIDB_OPPORTUNITY_RUN을 보내면
// 광고센터 탭을 열어(로그인 안 돼 있으면 최대 15분 기다림) opportunity-collect.js로 전부 읽고 결과를 그 화면에 돌려준다.
// 매일 자동 업데이트(daily-auto-background.js)와 따로 둔다(그 파일을 고치는 작업과 겹치지 않게).
const OPP_ALLOWED_ORIGINS = ["https://noidb-os.vercel.app", "http://localhost:3000"];
const OPP_URL = "https://advertising.coupang.com/marketing/product-dashboard";
let oppRunning = null;
const oppSleep = ms => new Promise(r => setTimeout(r, ms));
const oppTell = (run, status, text, result) => chrome.tabs.sendMessage(run.requesterTabId, { type: "NOIDB_OPPORTUNITY_STATUS_PUSH", requestId: run.requestId, status, text, result }).catch(() => undefined);

async function oppRun(run) {
  let tabId = null;
  let result = null;
  try {
    tabId = (await chrome.tabs.create({ url: OPP_URL, active: false })).id;
    await regWaitTab(tabId);
    let started = null, asked = false;
    for (const t0 = Date.now(); Date.now() - t0 < 15 * 60 * 1000 && !started?.started;) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) throw new Error("쿠팡 광고센터 탭이 닫혀 멈췄습니다.");
      const onAds = /^https:\/\/advertising\.coupang\.com\/marketing\//.test(tab.url || "");
      if (onAds) started = await chrome.tabs.sendMessage(tabId, { type: "NOIDB_OPPORTUNITY_START" }).catch(() => null);
      if (started?.started) break;
      if (!onAds && !asked && tab.url) {
        asked = true;
        await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
        await oppTell(run, "login", "쿠팡 광고센터 로그인이 필요합니다. 열린 탭에서 로그인하면 이어서 진행합니다(15분 기다림).");
      }
      if (asked && !onAds && /coupang\.com/.test(tab.url || "") && !/login|auth/i.test(tab.url || "")) { await chrome.tabs.update(tabId, { url: OPP_URL }); await regWaitTab(tabId); }
      await oppSleep(2000);
    }
    if (!started?.started) throw new Error("쿠팡 광고센터 화면이 응답하지 않습니다(로그인 15분 기다림 초과).");
    for (const t0 = Date.now(); Date.now() - t0 < 10 * 60 * 1000;) {
      await oppSleep(1500);
      const st = await chrome.tabs.sendMessage(tabId, { type: "NOIDB_OPPORTUNITY_STATUS" }).catch(() => null);
      if (!st) continue;
      if (st.done) { result = st.result; break; }
      if (st.text) await oppTell(run, "working", st.text);
    }
    if (!result) result = { ok: false, error: "10분 안에 상품 기회 탐색을 다 읽지 못했습니다." };
  } catch (error) {
    result = { ok: false, error: String(error?.message || error) };
  } finally {
    oppRunning = null;
    if (result?.ok && tabId != null) await chrome.tabs.remove(tabId).catch(() => undefined);
    await oppTell(run, result?.ok ? "done" : "error", result?.ok ? result.text : (result?.error || "실패했습니다."), result);
    await chrome.tabs.update(run.requesterTabId, { active: true }).catch(() => undefined);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "NOIDB_OPPORTUNITY_RUN") return false;
  let origin = "";
  try { origin = new URL(sender.url).origin; } catch { /* 무시 */ }
  if (!OPP_ALLOWED_ORIGINS.includes(origin) || !Number.isInteger(sender.tab?.id) || sender.frameId !== 0) { sendResponse({ accepted: false, error: "허용되지 않은 화면입니다." }); return false; }
  if (typeof message.requestId !== "string") { sendResponse({ accepted: false, error: "요청 번호가 없습니다." }); return false; }
  if (oppRunning) { sendResponse({ accepted: false, error: "이미 읽는 중입니다." }); return false; }
  oppRunning = { requestId: message.requestId, requesterTabId: sender.tab.id };
  sendResponse({ accepted: true });
  void oppRun(oppRunning);
  return false;
});
