"use strict";
// 대량상품등록 자동 등록(1단계): 파일 올리기 → 체크 → '파일 검증하기'까지. 최종 등록 제출은 하지 않는다.
const REG_URL = "https://supplier.coupang.com/qvt/registration";
const REG_ALLOWED_ORIGINS = ["https://noidb-os.vercel.app", "http://localhost:3000"];
const regSleep = ms => new Promise(r => setTimeout(r, ms));

function regClassify(files) {
  const quote = files.filter(f => /^견적서_.+\.xlsx$/i.test(f));
  const label = files.filter(f => /^라벨_.+\.(jpe?g|png)$/i.test(f));
  const images = files.filter(f => /\.(jpe?g|png)$/i.test(f) && !/^라벨_/.test(f));
  return { quote, label, images };
}
function regValidate(m) {
  if (!m || typeof m.requestId !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(m.requestId)) return "요청 번호가 올바르지 않습니다.";
  if (typeof m.folder !== "string" || !/^[A-Za-z]:\\/.test(m.folder) || m.folder.includes("..")) return "상품 폴더 경로가 올바르지 않습니다.";
  if (!Array.isArray(m.files) || m.files.length < 3 || m.files.length > 300) return "파일 목록이 올바르지 않습니다.";
  if (m.files.some(f => typeof f !== "string" || /[\\/]|\.\./.test(f))) return "파일 이름이 올바르지 않습니다.";
  const c = regClassify(m.files);
  if (c.quote.length !== 1) return `견적서 엑셀이 정확히 1개여야 합니다(현재 ${c.quote.length}개).`;
  if (c.label.length !== 1) return `라벨 파일이 정확히 1개여야 합니다(현재 ${c.label.length}개).`;
  if (c.images.length < 1) return "올릴 이미지가 없습니다.";
  return "";
}
async function regStatus(tabId, requestId, status, message, lines) {
  await chrome.tabs.sendMessage(tabId, { type: "NOIDB_REGISTER_STATUS", requestId, status, message, lines }).catch(() => undefined);
}
function regWaitTab(tabId, timeout = 60000) {
  return new Promise(resolve => {
    const done = ok => { chrome.tabs.onUpdated.removeListener(on); clearTimeout(t); resolve(ok); };
    const on = (id, info) => { if (id === tabId && info.status === "complete") done(true); };
    const t = setTimeout(() => done(false), timeout);
    chrome.tabs.onUpdated.addListener(on);
    chrome.tabs.get(tabId).then(tab => { if (tab.status === "complete") done(true); }).catch(() => done(false));
  });
}
async function regAsk(tabId, message, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await chrome.tabs.sendMessage(tabId, message); if (r) return r; } catch { /* 아직 준비 안 됨 */ }
    await regSleep(500);
  }
  return null;
}
// 이미 열린 대량등록 탭이 있으면 다시 쓰고(새로고침해 깨끗한 상태로), 없을 때만 새 탭을 연다.
async function regOpenTab() {
  const found = await chrome.tabs.query({ url: `${REG_URL}*` }).catch(() => []);
  const tab = found[0];
  if (tab?.id != null) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
    await chrome.tabs.reload(tab.id);
    return tab.id;
  }
  const created = await chrome.tabs.create({ url: REG_URL, active: true });
  return created.id;
}
// 주소 대신 '대량등록 화면이 실제로 응답하는지'로 판단한다. 로그인 화면이면 로그인을 기다렸다가 자동으로 이어 간다(최대 3분).
async function regWaitReady(tabId, say) {
  const started = Date.now();
  let askedLogin = false, firstAnswer = 0, moved = 0, last = null;
  while (Date.now() - started < 180000) {
    let tab;
    try { tab = await chrome.tabs.get(tabId); } catch { return { ok: false, error: "쿠팡 탭이 닫혀서 멈췄습니다." }; }
    let res = null;
    try { res = await chrome.tabs.sendMessage(tabId, { type: "NOIDB_REG_MAP" }); } catch { /* 대량등록 화면이 아니거나 아직 로딩 중 */ }
    if (res?.ok) return res;
    if (res) { last = res; firstAnswer ||= Date.now(); if (Date.now() - firstAnswer > 30000) return res; }
    const url = tab.url || tab.pendingUrl || "";
    // 로그인 후 쿠팡이 다른 화면(메인 등)으로 보냈으면 대량등록 화면으로 다시 보낸다.
    if (tab.status === "complete" && url.startsWith("https://supplier.coupang.com/") && !url.startsWith(REG_URL) && moved < 3) {
      moved += 1;
      await chrome.tabs.update(tabId, { url: REG_URL }).catch(() => undefined);
    } else if (!res && !askedLogin && Date.now() - started > 8000) {
      askedLogin = true;
      await say("working", "쿠팡 로그인 화면이면 열린 탭에서 로그인해 주세요. 로그인이 끝나면 다시 누르지 않아도 자동으로 이어서 입력합니다(최대 3분 대기).");
    }
    await regSleep(1000);
  }
  return last || { ok: false, error: "3분 안에 쿠팡 대량등록 화면이 열리지 않았습니다. 쿠팡 로그인 상태를 확인한 뒤 다시 눌러 주세요." };
}
async function regSetFiles(tabId, inputIndex, paths) {
  const target = { tabId };
  const doc = await chrome.debugger.sendCommand(target, "DOM.getDocument", { depth: 0 });
  const found = await chrome.debugger.sendCommand(target, "DOM.querySelectorAll", { nodeId: doc.root.nodeId, selector: 'input[type="file"]' });
  const nodeId = found.nodeIds[inputIndex];
  if (!nodeId) throw new Error("업로드 칸을 찾지 못했습니다.");
  await chrome.debugger.sendCommand(target, "DOM.setFileInputFiles", { nodeId, files: paths });
}
async function regRun(request, requesterTabId) {
  const { requestId } = request;
  const say = (status, message, lines) => regStatus(requesterTabId, requestId, status, message, lines);
  const c = regClassify(request.files);
  const join = name => `${request.folder.replace(/[\\/]+$/, "")}\\${name}`;
  let tabId = null, attached = false;
  try {
    await say("working", "쿠팡 대량등록 화면을 여는 중...");
    tabId = await regOpenTab();
    await regWaitTab(tabId);
    const map = await regWaitReady(tabId, say);
    if (!map.ok) { await say("error", map.lines ? `업로드 칸을 찾지 못해 멈췄습니다: ${map.error}` : map.error, map.lines); return; }
    await chrome.debugger.attach({ tabId }, "1.3");
    attached = true;
    await chrome.debugger.sendCommand({ tabId }, "DOM.enable");
    const steps = [["quote", "견적서", [c.quote[0]]], ["image", "상품 이미지", c.images], ["label", "라벨", [c.label[0]]]];
    const log = [];
    for (const [key, name, list] of steps) {
      await say("working", `${name} ${list.length}개 올리는 중...`, log);
      await regSetFiles(tabId, map.indexes[key], list.map(join));
      await regSleep(1500);
      // 쿠팡이 이 파일을 다 받아 처리할 때까지(로딩 사라짐 + 파일 이름 표시) 기다린 뒤 다음 칸으로 간다. 겹쳐 올리면 쿠팡 로딩이 멈춘 채 안 풀릴 수 있다.
      await say("working", `${name} 쿠팡 처리 기다리는 중(최대 2분)...`, log);
      const idle = await regAsk(tabId, { type: "NOIDB_REG_WAIT_IDLE", names: list, limitMs: 120000 }, 3);
      if (!idle?.ok) {
        log.push(`${name}: 2분 기다려도 처리 안 끝남${idle?.busy ? "(쿠팡 '잠시만 기다려주세요' 로딩 계속)" : ""}${idle?.missing?.length ? ` / 화면에 안 보이는 파일: ${idle.missing.slice(0, 5).join(", ")}` : ""}`);
        await say("error", `${name} 올린 뒤 쿠팡 처리가 끝나지 않아 멈췄습니다. 쿠팡 탭을 F5로 새로고침하고 다시 눌러 주세요. 계속 같으면 이 문구를 알려 주세요.`, log);
        return;
      }
      log.push(`${name} ${list.length}개 완료(${idle.waitedSec}초${idle.sawBusy ? ", 쿠팡 로딩 있었음" : ""})`);
    }
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
    attached = false;
    await say("working", "체크·선택 후 '파일 검증하기'를 누르는 중...");
    const fin = await regAsk(tabId, { type: "NOIDB_REG_FINISH" }, 3);
    await say(fin?.ok ? "done" : "error", fin?.ok ? "검증을 눌렀습니다. 쿠팡 화면에서 결과를 확인해 주세요(최종 제출은 직접)." : `멈췄습니다: ${fin?.error || "응답 없음"}`, [...log, ...(fin?.lines || [])]);
  } catch (error) {
    await say("error", `자동 등록 중 오류: ${error?.message || error}`);
  } finally {
    if (attached) await chrome.debugger.detach({ tabId }).catch(() => undefined);
  }
}
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "NOIDB_REGISTER_REQUEST") return false;
  let origin = "";
  try { origin = new URL(sender.url).origin; } catch { /* 무시 */ }
  if (!REG_ALLOWED_ORIGINS.includes(origin) || !Number.isInteger(sender.tab?.id) || sender.frameId !== 0) { sendResponse({ accepted: false, error: "허용되지 않은 화면입니다." }); return false; }
  const error = regValidate(message);
  if (error) { sendResponse({ accepted: false, error }); return false; }
  sendResponse({ accepted: true });
  void regRun(message, sender.tab.id);
  return false;
});
