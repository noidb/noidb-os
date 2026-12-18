"use strict";
// 1.7.0(2026-12-18) 제품DB 제품링크·ID 자동 채우기. NOID-B 화면이 NOIDB_LINKFILL_RUN(SKU 목록)을 보내면
// 광고센터 탭을 열어(로그인 안 돼 있으면 최대 15분 기다림) linkfill-collect.js로 SKU마다 읽고 결과를 화면에 돌려준다.
const LF_ALLOWED_ORIGINS = ["https://noidb-os.vercel.app", "http://localhost:3000"];
const LF_URL = "https://advertising.coupang.com/marketing/product-dashboard";
let lfRunning = null;
const lfSleep = ms => new Promise(r => setTimeout(r, ms));
const lfTell = (run, status, text, result) => chrome.tabs.sendMessage(run.requesterTabId, { type: "NOIDB_LINKFILL_STATUS_PUSH", requestId: run.requestId, status, text, result }).catch(() => undefined);

async function lfRun(run) {
  let tabId = null, result = null;
  try {
    tabId = (await chrome.tabs.create({ url: LF_URL, active: false })).id;
    await regWaitTab(tabId);
    let started = null, asked = false;
    for (const t0 = Date.now(); Date.now() - t0 < 15 * 60 * 1000 && !started?.started;) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab) throw new Error("쿠팡 광고센터 탭이 닫혀 멈췄습니다.");
      const onAds = /^https:\/\/advertising\.coupang\.com\/marketing\//.test(tab.url || "");
      if (onAds) started = await chrome.tabs.sendMessage(tabId, { type: "NOIDB_LINKFILL_START", skus: run.skus }).catch(() => null);
      if (started?.started) break;
      if (!onAds && !asked && tab.url) {
        asked = true;
        await chrome.tabs.update(tabId, { active: true }).catch(() => undefined);
        await lfTell(run, "login", "쿠팡 광고센터 로그인이 필요합니다. 열린 탭에서 로그인하면 이어서 진행합니다(15분 기다림).");
      }
      if (asked && !onAds && /coupang\.com/.test(tab.url || "") && !/login|auth/i.test(tab.url || "")) { await chrome.tabs.update(tabId, { url: LF_URL }); await regWaitTab(tabId); }
      await lfSleep(2000);
    }
    if (!started?.started) throw new Error("쿠팡 광고센터 화면이 응답하지 않습니다(로그인 15분 기다림 초과).");
    for (const t0 = Date.now(); Date.now() - t0 < 30 * 60 * 1000;) {
      await lfSleep(1500);
      const st = await chrome.tabs.sendMessage(tabId, { type: "NOIDB_LINKFILL_STATUS" }).catch(() => null);
      if (!st) continue;
      if (st.done) { result = st.result; break; }
      if (st.text) await lfTell(run, "working", st.text);
    }
    if (!result) result = { ok: false, error: "30분 안에 다 읽지 못했습니다." };
  } catch (error) {
    result = { ok: false, error: String(error?.message || error) };
  } finally {
    lfRunning = null;
    if (result?.ok && tabId != null) await chrome.tabs.remove(tabId).catch(() => undefined);
    await lfTell(run, result?.ok ? "done" : "error", result?.ok ? result.text : (result?.error || "실패했습니다."), result);
    await chrome.tabs.update(run.requesterTabId, { active: true }).catch(() => undefined);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "NOIDB_LINKFILL_RUN") return false;
  let origin = "";
  try { origin = new URL(sender.url).origin; } catch { /* 무시 */ }
  if (!LF_ALLOWED_ORIGINS.includes(origin) || !Number.isInteger(sender.tab?.id) || sender.frameId !== 0) { sendResponse({ accepted: false, error: "허용되지 않은 화면입니다." }); return false; }
  if (typeof message.requestId !== "string" || !Array.isArray(message.skus) || !message.skus.length) { sendResponse({ accepted: false, error: "SKU 목록이 없습니다." }); return false; }
  if (lfRunning) { sendResponse({ accepted: false, error: "이미 읽는 중입니다." }); return false; }
  lfRunning = { requestId: message.requestId, requesterTabId: sender.tab.id, skus: message.skus.slice(0, 20000).map(String) };
  sendResponse({ accepted: true });
  void lfRun(lfRunning);
  return false;
});
