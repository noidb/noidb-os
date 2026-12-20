"use strict";
// 1.8.0(2026-12-19) 7번 '도매꾹 발주서 처리' 확장 쪽 단계.
// step "download": 도매꾹 발주·발송 화면에서 주문 엑셀(csv)을 요청 → 엑셀다운로드 관리에서 새 파일이 생기면 받아 사이트로 넘김(base64).
// 나머지 단계(한진 업로드·송장 입력·발송처리)는 이어서 이 파일에 추가한다.
const DOME_ALLOWED_ORIGINS = ["https://noidb-os.vercel.app", "http://localhost:3000"];
const DOME_LIST_URL = "https://www.domeggook.com/sc/order/lstInprocess";
const DOME_FILES_URL = "https://www.domeggook.com/sc/excel/getOrderList";
let domeRunning = null; // { requestId, requesterTabId, step }

const domeSleep = ms => new Promise(r => setTimeout(r, ms));
async function domeTell(run, step, status, text, result) {
  await chrome.tabs.sendMessage(run.requesterTabId, { type: "NOIDB_DOME_STATUS", requestId: run.requestId, step, status, text, result }).catch(() => undefined);
}
async function domeAsk(tabId, message, tries = 30) {
  for (let i = 0; i < tries; i++) {
    const res = await chrome.tabs.sendMessage(tabId, message).catch(() => null);
    if (res) return res;
    await domeSleep(1500);
  }
  return null;
}
async function domeGoto(tabId, url) {
  await chrome.tabs.update(tabId, { url, active: true });
  await domeSleep(500);
  await regWaitTab(tabId);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (/login|member/i.test(tab?.url || "") && !/\/sc\//.test(tab?.url || "")) throw new Error("도매꾹 로그인이 풀려 있습니다. 열린 도매꾹 탭에서 로그인한 뒤 다시 눌러 주세요.");
}
const domeToBase64 = buffer => {
  const bytes = new Uint8Array(buffer);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

async function domeDownload(run) {
  const tab = await chrome.tabs.create({ url: DOME_FILES_URL, active: true });
  const tabId = tab.id;
  try {
    await regWaitTab(tabId);
    await domeTell(run, "download", "working", "도매꾹 엑셀다운로드 관리를 확인하는 중…");
    const before = await domeAsk(tabId, { type: "NOIDB_DOME_READ_LIST" });
    if (!before?.ok) throw new Error("도매꾹 엑셀다운로드 관리 화면을 읽지 못했습니다(로그인이 풀렸는지 확인해 주세요).");
    const known = new Set(before.rows.map(r => r.href).filter(Boolean));
    const pendingBefore = before.rows.filter(r => !r.done).length;
    await domeGoto(tabId, DOME_LIST_URL);
    await domeTell(run, "download", "working", "도매꾹에 주문 엑셀 파일을 요청하는 중…");
    const req = await domeAsk(tabId, { type: "NOIDB_DOME_REQUEST_XLS" });
    if (!req?.ok) throw new Error(req?.error || "도매꾹 화면이 응답하지 않습니다.");
    // 새 파일이 생길 때까지(보통 1분 안, 최대 10분) 엑셀다운로드 관리를 다시 열어 확인
    const t0 = Date.now();
    let found = null;
    while (Date.now() - t0 < 10 * 60 * 1000 && !found) {
      await domeSleep(8000);
      await domeGoto(tabId, DOME_FILES_URL);
      const list = await domeAsk(tabId, { type: "NOIDB_DOME_READ_LIST" });
      if (!list?.ok) continue;
      found = list.rows.find(r => r.href && !known.has(r.href)) || null;
      await domeTell(run, "download", "working", `파일 생성을 기다리는 중… (${Math.round((Date.now() - t0) / 1000)}초${pendingBefore ? ", 이전 요청 대기 " + pendingBefore + "건 있음" : ""})`);
    }
    if (!found) throw new Error("10분 안에 도매꾹 주문 파일이 만들어지지 않았습니다. 잠시 뒤 다시 눌러 주세요.");
    const res = await fetch(found.href, { credentials: "include" });
    if (!res.ok) throw new Error(`도매꾹 주문 파일을 받지 못했습니다(${res.status}).`);
    const buffer = await res.arrayBuffer();
    const fileName = decodeURIComponent(found.href.split("/").pop() || "도매꾹주문.csv");
    return { ok: true, text: `주문 파일 ${fileName} 받음`, fileName, csvBase64: domeToBase64(buffer), size: buffer.byteLength };
  } finally {
    await chrome.tabs.remove(tabId).catch(() => undefined);
  }
}

/** 3단계: 도매꾹 발송·발주 화면에서 송장 엑셀일괄입력으로 송장번호를 넣고 발송처리까지 한다. */
async function domePeek(run) {
  const tab = await chrome.tabs.create({ url: DOME_LIST_URL, active: false });
  try {
    await regWaitTab(tab.id);
    const info = await chrome.tabs.get(tab.id).catch(() => null);
    if (/login|member/i.test(info?.url || "") && !/\/sc\//.test(info?.url || "")) throw new Error("도매꾹 로그인이 풀려 있습니다. 도매꾹에 로그인한 뒤 다시 눌러 주세요.");
    await domeTell(run, "peek", "working", "도매꾹에 새 주문이 있는지 보는 중…");
    const res = await domeAsk(tab.id, { type: "NOIDB_DOME_PEEK" });
    if (!res?.ok) throw new Error(res?.error || "도매꾹 화면을 읽지 못했습니다.");
    return { ok: true, text: "확인 완료", orderNos: res.orderNos || [] };
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => undefined);
  }
}

async function domeShip(run) {
  const { sellDeliveryBase64, fileName, orderNos } = run.options || {};
  if (!sellDeliveryBase64 || !Array.isArray(orderNos) || !orderNos.length) throw new Error("송장 파일 정보가 없습니다.");
  const tab = await chrome.tabs.create({ url: DOME_LIST_URL, active: true });
  const tabId = tab.id;
  try {
    await regWaitTab(tabId);
    const tabInfo = await chrome.tabs.get(tabId).catch(() => null);
    if (/login|member/i.test(tabInfo?.url || "") && !/\/sc\//.test(tabInfo?.url || "")) throw new Error("도매꾹 로그인이 풀려 있습니다. 도매꾹에 로그인한 뒤 다시 눌러 주세요.");
    await domeTell(run, "ship", "working", "도매꾹에 송장번호 파일을 올리는 중…");
    const up = await domeAsk(tabId, { type: "NOIDB_DOME_UPLOAD_INVOICE", base64: sellDeliveryBase64, fileName });
    if (!up?.ok) throw new Error((up?.error || "송장 파일 올리기에 실패했습니다.") + (up?.buttons ? ` (보이는 버튼: ${up.buttons.join(", ")})` : "") + (up?.pageText ? ` [${up.pageText}]` : ""));
    await domeTell(run, "ship", "working", "송장번호가 들어갔습니다. 발송처리하는 중…");
    await domeSleep(2000);
    await domeGoto(tabId, DOME_LIST_URL);
    const ship = await domeAsk(tabId, { type: "NOIDB_DOME_SHIP", orderNos });
    if (!ship?.ok) throw new Error((ship?.error || "발송처리에 실패했습니다.") + (ship?.buttons ? ` (보이는 버튼: ${ship.buttons.join(", ")})` : ""));
    return { ok: true, text: `발송처리 요청 완료(${ship.picked.length}건)`, upload: up.resultText, ship: ship.resultText };
  } finally {
    await chrome.tabs.remove(tabId).catch(() => undefined);
  }
}

async function domeRun(run) {
  let result;
  try {
    if (run.step === "download") result = await domeDownload(run);
    else if (run.step === "peek") result = await domePeek(run);
    else if (run.step === "ship") result = await domeShip(run);
    else result = { ok: false, error: "모르는 단계입니다." };
  } catch (error) {
    result = { ok: false, error: String(error?.message || error) };
  }
  domeRunning = null;
  await domeTell(run, run.step, result.ok ? "done" : "error", result.ok ? (result.text || "완료") : (result.error || "실패했습니다."), result);
  await chrome.tabs.update(run.requesterTabId, { active: true }).catch(() => undefined);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "NOIDB_DOME_RUN" && message?.type !== "NOIDB_DOME_PING") return false;
  let origin = "";
  try { origin = new URL(sender.url).origin; } catch { /* 무시 */ }
  if (!DOME_ALLOWED_ORIGINS.includes(origin) || !Number.isInteger(sender.tab?.id) || sender.frameId !== 0) { sendResponse({ accepted: false, error: "허용되지 않은 화면입니다." }); return false; }
  if (message.type === "NOIDB_DOME_PING") { void globalThis.noidbSelfReloadCheck?.("ping"); sendResponse({ ok: true, version: chrome.runtime.getManifest().version, steps: ["download", "ship", "peek"], running: !!domeRunning }); return false; }
  if (typeof message.requestId !== "string" || !["download", "ship", "peek"].includes(message.step)) { sendResponse({ accepted: false, error: "실행할 단계가 없습니다." }); return false; }
  if (domeRunning) { sendResponse({ accepted: false, error: "이미 도매꾹 처리가 진행 중입니다." }); return false; }
  domeRunning = { requestId: message.requestId, requesterTabId: sender.tab.id, step: message.step, options: message.options && typeof message.options === "object" ? message.options : {} };
  sendResponse({ accepted: true });
  void domeRun(domeRunning);
  return false;
});
