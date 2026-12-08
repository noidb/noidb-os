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
    const tab = await chrome.tabs.create({ url: REG_URL, active: true });
    tabId = tab.id;
    await regWaitTab(tabId);
    const info = await chrome.tabs.get(tabId);
    if (!info.url || !info.url.startsWith(REG_URL)) { await say("error", "쿠팡 로그인이 필요합니다. 열린 탭에서 로그인한 뒤 다시 눌러 주세요."); return; }
    const map = await regAsk(tabId, { type: "NOIDB_REG_MAP" });
    if (!map || !map.ok) { await say("error", `업로드 칸을 찾지 못해 멈췄습니다: ${map?.error || "화면이 준비되지 않음"}`, map?.lines); return; }
    await chrome.debugger.attach({ tabId }, "1.3");
    attached = true;
    await chrome.debugger.sendCommand({ tabId }, "DOM.enable");
    const steps = [["quote", "견적서", [c.quote[0]]], ["image", "상품 이미지", c.images], ["label", "라벨", [c.label[0]]]];
    for (const [key, name, list] of steps) {
      await say("working", `${name} ${list.length}개 올리는 중...`);
      await regSetFiles(tabId, map.indexes[key], list.map(join));
      await regSleep(key === "image" ? 4000 : 2000);
    }
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
    attached = false;
    await say("working", "체크·선택 후 '파일 검증하기'를 누르는 중...");
    const fin = await regAsk(tabId, { type: "NOIDB_REG_FINISH" }, 3);
    await say(fin?.ok ? "done" : "error", fin?.ok ? "검증을 눌렀습니다. 쿠팡 화면에서 결과를 확인해 주세요(최종 제출은 직접)." : `멈췄습니다: ${fin?.error || "응답 없음"}`, fin?.lines);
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
