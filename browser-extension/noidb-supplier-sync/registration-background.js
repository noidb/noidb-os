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
// 항상 '새 창'으로 연다(사용자 확인: 기존 창에 탭으로 열면 견적서를 올려도 공문 항목이 안 생기고, 새 창일 때는 생겼음).
// 남아 있는 대량등록 탭은 닫고 시작한다.
async function regOpenTab() {
  const found = await chrome.tabs.query({ url: `${REG_URL}*` }).catch(() => []);
  for (const t of found) if (t.id != null) await chrome.tabs.remove(t.id).catch(() => undefined);
  const win = await chrome.windows.create({ url: REG_URL, focused: true, type: "normal", state: "maximized" });
  return win.tabs?.[0]?.id ?? (await chrome.tabs.query({ windowId: win.id }))[0].id;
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
// 쿠팡 탭을 앞으로 가져오고 그 창에 초점을 준다(뒤에 있는 탭·창이면 쿠팡이 끌어놓기·분석을 제대로 처리하지 않았음).
async function regFocus(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (tab?.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined); // 창 크기(state)는 건드리지 않는다(1.4.8에서 최대화 창이 작아지던 원인)
}
// 파일 탐색기에서 끌어다 놓는 것과 같은 끌어놓기 동작(파일 경로 포함)
async function regDrop(tabId, point, paths) {
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    await chrome.debugger.sendCommand({ tabId }, "Input.dispatchDragEvent", { type, x: point.x, y: point.y, data });
    await regSleep(150);
  }
}
// 오래 기다리는 확인은 25초씩 나눠 묻는다(확장 백그라운드가 한 번에 오래 묶이면 크롬이 멈출 수 있어서). 사이 사이 진행 상황도 알린다.
async function regWaitChunks(tabId, message, totalMs, tick) {
  const started = Date.now(); let r = null;
  while (true) {
    const remain = totalMs - (Date.now() - started);
    r = await regAsk(tabId, { ...message, limitMs: Math.max(1000, Math.min(25000, remain)) }, 3);
    if (r?.ok || r?.shown || remain <= 25000) return r;
    if (tick) await tick(Math.round((Date.now() - started) / 1000));
  }
}
// 화면 좌표를 '진짜 마우스 클릭'으로 누른다(쿠팡이 스크립트 클릭을 무시하는 경우 대비).
async function regClick(tabId, point) {
  const base = { x: point.x, y: point.y, button: "left", clickCount: 1 };
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", { ...base, type: "mouseMoved", button: "none" });
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", { ...base, type: "mousePressed" });
  await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", { ...base, type: "mouseReleased" });
}
// 쿠팡이 브라우저 기본 알림창(alert/confirm)을 띄우면 내용을 기록하고 닫는다. '검증' 확인 질문만 '확인', 나머지 질문은 '취소'.
function regDialogWatcher(tabId, log) {
  const on = (source, method, params) => {
    if (source.tabId !== tabId || method !== "Page.javascriptDialogOpening") return;
    const accept = params.type === "alert" || (/검증/.test(params.message || "") && !/삭제|취소/.test(params.message || ""));
    log.push(`쿠팡 알림창(${params.type}): ${String(params.message || "").slice(0, 200)} → ${accept ? "확인" : "취소"}`);
    chrome.debugger.sendCommand({ tabId }, "Page.handleJavaScriptDialog", { accept }).catch(() => undefined);
  };
  chrome.debugger.onEvent.addListener(on);
  return () => chrome.debugger.onEvent.removeListener(on);
}
// 진단: 쿠팡 견적서 관련 서버 응답(pre-parse, category-specific-guides 등)의 상태·크기·앞부분을 기록한다.
function regNetWatcher(tabId, log, started) {
  const pending = new Map(); const seen = []; const posts = new Map();
  const on = (source, method, params) => {
    if (source.tabId !== tabId) return;
    // 쿠팡 대량등록 화면이 서버로 보내는 POST/PUT(파일 올리기·검증 제출 등)은 따로 기억해 둔다.
    if (method === "Network.requestWillBeSent" && /^(POST|PUT)$/.test(params.request?.method || "") && /supplier\.coupang\.com\/qvt\//.test(params.request?.url || "")) {
      posts.set(params.requestId, params.request.method);
    }
    if (method === "Network.responseReceived" && (/\/qvt\/api\/v1\/quotation\//.test(params.response?.url || "") || posts.has(params.requestId))) {
      let path = ""; try { path = new URL(params.response.url).pathname.replace("/qvt/api/v1/quotation/", "").replace("/qvt/api/", ""); } catch { /* 무시 */ }
      pending.set(params.requestId, { path, status: params.response.status, method: posts.get(params.requestId) || "GET" });
    }
    if (method === "Network.loadingFinished" && pending.has(params.requestId)) {
      const info = pending.get(params.requestId); pending.delete(params.requestId);
      chrome.debugger.sendCommand({ tabId }, "Network.getResponseBody", { requestId: params.requestId }).then(r => {
        const body = String(r?.body || "");
        info.size = body.length; info.at = Math.round((Date.now() - started) / 1000);
        seen.push(info);
        log.push(`쿠팡 응답 ${info.method === "GET" ? "" : `${info.method} `}${info.path} ${info.status} ${body.length}자 (${info.at}초): ${body.replace(/\s+/g, " ").slice(0, 120)}`);
      }).catch(() => { info.at = Math.round((Date.now() - started) / 1000); seen.push(info); log.push(`쿠팡 응답 ${info.path} ${info.status} (본문 못 읽음)`); });
    }
  };
  chrome.debugger.onEvent.addListener(on);
  return { seen, stop: () => chrome.debugger.onEvent.removeListener(on) };
}
// 견적서를 놓은 뒤 쿠팡의 견적서 분석(pre-parse) 응답과 그 뒤 공문 자료(category-specific-guides) 응답을 기다린다.
// 1.4.9 기록: 분석 응답이 놓은 뒤 20초 넘게 걸리기도 해서, 짧게 보고 다시 놓으면 오히려 꼬였음 → 최대 60초, 오면 즉시 진행.
async function regWaitGuides(net, fromCount, ms) {
  const started = Date.now();
  while (Date.now() - started < ms) {
    const fresh = net.seen.slice(fromCount);
    const p = fresh.findIndex(x => /pre-parse/.test(x.path));
    if (p >= 0 && fresh.slice(p + 1).some(x => /category-specific-guides/.test(x.path))) return { ok: true, sec: Math.round((Date.now() - started) / 1000) };
    await regSleep(300);
  }
  return { ok: false, sec: Math.round(ms / 1000) };
}
async function regRun(request, requesterTabId) {
  const { requestId } = request;
  const say = (status, message, lines) => regStatus(requesterTabId, requestId, status, message, lines);
  const c = regClassify(request.files);
  const join = name => `${request.folder.replace(/[\\/]+$/, "")}\\${name}`;
  let tabId = null, attached = false, stopWatch = () => undefined, net = { seen: [], stop: () => undefined };
  try {
    await say("working", "쿠팡 대량등록 화면을 여는 중...");
    tabId = await regOpenTab();
    await regWaitTab(tabId);
    const map = await regWaitReady(tabId, say);
    if (!map.ok) { await say("error", map.lines ? `업로드 칸을 찾지 못해 멈췄습니다: ${map.error}` : map.error, map.lines); return; }
    await chrome.debugger.attach({ tabId }, "1.3");
    attached = true;
    await chrome.debugger.sendCommand({ tabId }, "DOM.enable");
    await chrome.debugger.sendCommand({ tabId }, "Page.enable").catch(() => undefined);
    const steps = [["quote", "견적서", [c.quote[0]]], ["image", "상품 이미지", c.images], ["label", "라벨", [c.label[0]]]];
    const log = [];
    stopWatch = regDialogWatcher(tabId, log);
    await chrome.debugger.sendCommand({ tabId }, "Network.enable").catch(() => undefined);
    net = regNetWatcher(tabId, log, Date.now());
    // 사용자가 견적서를 먼저 직접 올려 둔 경우(공문 항목이 이미 있음)는 견적서 칸을 건드리지 않는다.
    const already = (await regAsk(tabId, { type: "NOIDB_REG_QUOTE_ITEMS", limitMs: 1 }, 3))?.shown;
    if (already) log.push("견적서가 이미 올라가 공문 항목이 있어 견적서는 건너뜀");
    let quoteMark = 0, quoteNetMark = 0;
    for (const [key, name, list] of steps) {
      if (key === "quote" && already) continue;
      if (key === "quote") { quoteMark = (await regAsk(tabId, { type: "NOIDB_REG_MARK" }, 3))?.now || 0; quoteNetMark = net.seen.length; }
      await say("working", `${name} ${list.length}개 올리는 중...`, log);
      // 견적서를 올리면 쿠팡이 04 칸 아래에 업로드 칸을 새로 만들기 때문에, 올릴 때마다 칸 위치를 다시 찾는다.
      const fresh = await regAsk(tabId, { type: "NOIDB_REG_MAP" }, 3);
      const index = fresh?.ok ? fresh.indexes[key] : map.indexes[key];
      log.push(`${name} 칸: ${index}번째 업로드 칸${fresh?.ok ? "" : "(다시 찾기 실패, 처음 위치 사용)"}`);
      if (key === "quote") {
        // 견적서는 사람이 끌어다 놓는 것과 같은 '진짜 파일 끌어놓기'로 올린다(파일 칸에 바로 넣으면 쿠팡이 공문 항목을 안 만들었음).
        // 쿠팡 탭이 앞에 보이고 창에 초점이 있어야 끌어놓기가 먹힌다. 디버깅 안내줄이 생기며 화면이 밀리는 것도 기다린 뒤 위치를 잰다.
        await regFocus(tabId);
        // 새 창이 막 열린 직후엔 쿠팡이 처음 화면 자료(공문 안내)를 아직 받는 중이다. 그 전에 놓으면 첫 업로드가 무시됐음 → 그 응답을 최대 20초 기다린다.
        const initT = Date.now();
        while (Date.now() - initT < 20000 && !net.seen.some(x => /category-specific-guides/.test(x.path))) await regSleep(300);
        log.push(`쿠팡 첫 화면 준비 ${net.seen.some(x => /category-specific-guides/.test(x.path)) ? "확인" : "응답 못 봄"}(${Math.round((Date.now() - initT) / 1000)}초)`);
        await regSleep(1000);
        quoteNetMark = net.seen.length;
        let dropped = false;
        for (let attempt = 1; attempt <= 3 && !dropped; attempt++) {
          await regSleep(attempt === 1 ? 1500 : 2000);
          const dz = await regAsk(tabId, { type: "NOIDB_REG_DROPZONE", index }, 3);
          if (!dz?.point) { log.push(`견적서 ${attempt}차: 끌어놓기 영역을 못 찾음`); continue; }
          if (!dz.hit) log.push(`견적서 ${attempt}차: 끌어놓기 위치가 영역과 어긋나 보임`);
          try { await regDrop(tabId, dz.point, list.map(join)); } catch (e) { log.push(`견적서 ${attempt}차 끌어놓기 오류: ${e?.message || e}`); continue; }
          dropped = (await regAsk(tabId, { type: "NOIDB_REG_WAIT_IDLE", names: list, limitMs: 15000, strict: true }, 3))?.ok === true;
          log.push(dropped ? `견적서: 끌어놓기로 올림(${attempt}차)` : `견적서 ${attempt}차: 끌어놓기 후 파일 이름이 안 보임`);
        }
        if (!dropped) log.push("견적서: 끌어놓기가 안 먹혀 파일 칸에 직접 넣음");
        if (!dropped) await regSetFiles(tabId, index, list.map(join));
      } else await regSetFiles(tabId, index, list.map(join));
      await regSleep(1500);
      // 쿠팡이 이 파일을 다 받아 처리할 때까지(로딩 사라짐 + 파일 이름 표시) 기다린 뒤 다음 칸으로 간다. 겹쳐 올리면 쿠팡 로딩이 멈춘 채 안 풀릴 수 있다.
      await say("working", `${name} 쿠팡 처리 기다리는 중(최대 2분)...`, log);
      const idle = await regWaitChunks(tabId, { type: "NOIDB_REG_WAIT_IDLE", names: list, strict: key !== "quote" }, 120000, sec => say("working", `${name} 쿠팡 처리 기다리는 중... ${sec}초`, log));
      if (!idle?.ok) {
        log.push(`${name}: 2분 기다려도 처리 안 끝남${idle?.busy ? "(쿠팡 '잠시만 기다려주세요' 로딩 계속)" : ""}${idle?.missing?.length ? ` / 화면에 안 보이는 파일: ${idle.missing.slice(0, 5).join(", ")}` : ""}`);
        await say("error", `${name}가 쿠팡 화면에 올라가지 않았거나 처리가 끝나지 않아 멈췄습니다. 쿠팡 탭을 F5로 새로고침하고 다시 눌러 주세요. 계속 같으면 이 문구를 알려 주세요.`, log);
        return;
      }
      log.push(`${name} ${list.length}개 완료(${idle.waitedSec}초${idle.sawBusy ? ", 쿠팡 로딩 있었음" : ""})`);
      if (key === "quote") {
        // 직접 올릴 때처럼 카테고리별 공문·서류 항목이 생겨야 다음으로 간다. 쿠팡은 보통 바로 만들므로 짧게 본다:
        // 공문 자료 응답(category-specific-guides)을 최대 10초 기다리고, 응답 뒤 5초 안에 화면에 안 생길 때만 한 번 다시 놓는다.
        await say("working", "견적서 분석(카테고리별 공문 항목 생성) 확인 중...", log);
        const t0 = Date.now();
        const g1 = await regWaitGuides(net, quoteNetMark, 60000);
        let shown = (await regAsk(tabId, { type: "NOIDB_REG_QUOTE_ITEMS", limitMs: 8000 }, 3))?.shown;
        log.push(`1차: 견적서 분석·공문 자료 응답 ${g1.ok ? `옴(${g1.sec}초)` : "60초 안에 안 옴"} / 화면 공문 항목 ${shown ? "생김" : "없음"} (${Math.round((Date.now() - t0) / 1000)}초)`);
        if (!shown) {
          const before = net.seen.length;
          const cleared = (await regAsk(tabId, { type: "NOIDB_REG_CLEAR_QUOTE", name: list[0] }, 3))?.ok;
          await regSleep(1000);
          await regFocus(tabId);
          const re = await regAsk(tabId, { type: "NOIDB_REG_DROPZONE", index: (await regAsk(tabId, { type: "NOIDB_REG_MAP" }, 3))?.indexes?.quote ?? index }, 3);
          if (re?.point) await regDrop(tabId, re.point, list.map(join)).catch(e => log.push(`다시 놓기 오류: ${e?.message || e}`));
          const t1 = Date.now();
          const fileShown = (await regAsk(tabId, { type: "NOIDB_REG_WAIT_IDLE", names: list, limitMs: 5000, strict: true }, 3))?.ok === true;
          const got2 = (await regWaitGuides(net, before, 60000)).ok;
          shown = (await regAsk(tabId, { type: "NOIDB_REG_QUOTE_ITEMS", limitMs: 5000 }, 3))?.shown;
          log.push(`2차(지우기 ${cleared ? "됨" : "버튼 못 찾음"}): 파일 표시 ${fileShown ? "됨" : "안 됨"} / 공문 자료 응답 ${got2 ? "옴" : "안 옴"} / 화면 공문 항목 ${shown ? "생김" : "없음"} (${Math.round((Date.now() - t1) / 1000)}초)`);
        }
        if (!shown) {
          const calls = await regAsk(tabId, { type: "NOIDB_REG_NET", since: quoteMark }, 3);
          log.push(`진단: 견적서 올린 뒤 쿠팡 서버 호출 ${calls?.paths?.length || 0}건${calls?.paths?.length ? ` (${calls.paths.join(", ")})` : ""}`);
          // 대안: 견적서만 사람이 직접 올리면, 확장이 알아채고 나머지를 이어서 한다.
          await say("working", "자동으로 다시 놓아도 쿠팡이 공문 항목을 만들지 않았습니다. 쿠팡 화면 01 견적서 칸의 파일을 X로 지우고, 같은 견적서를 직접 끌어다 올려 주세요. 올리면 확장이 알아채고 나머지를 이어서 합니다(최대 5분 기다림).", log);
          shown = (await regWaitChunks(tabId, { type: "NOIDB_REG_QUOTE_ITEMS" }, 300000, sec => say("working", `견적서만 직접 올려 주세요(01 칸에 끌어다 놓기). 올리면 이어서 진행합니다. 기다린 시간 ${sec}초 / 최대 5분`, log)))?.shown;
          if (shown) log.push("견적서 직접 올림 확인 → 이어서 진행");
        }
        if (!shown) {
          await say("error", "실패: 5분 안에 카테고리별 공문·서류 항목이 생기지 않았습니다. 쿠팡 탭을 F5로 새로고침한 뒤 견적서를 직접 먼저 올리고 '쿠팡에 자동 입력'을 다시 눌러 주세요.", log);
          return;
        }
        log.push("견적서 분석 완료: 카테고리별 공문·서류 항목 생김");
      }
    }
    // 체크·선택 → 버튼이 진짜 켜졌는지 확인 → 진짜 마우스 클릭 → 안내창 처리 → '검증 진행상태' 목록에서 새 건 확인
    await say("working", "체크·선택 중...", log);
    const beat = setInterval(() => { void chrome.runtime.getPlatformInfo(); }, 20000); // 체크 단계가 길어도 확장 백그라운드가 잠들지 않게
    const prep = await regAsk(tabId, { type: "NOIDB_REG_PREPARE" }, 3).finally(() => clearInterval(beat));
    log.push(...(prep?.lines || []));
    if (prep?.needsUser) { await say("done", `거의 끝났습니다. ${prep.error}(확장은 이 항목을 임의로 고르지 않습니다).`, log); return; }
    if (!prep?.ok) { await say("error", `검증 전에 멈췄습니다: ${prep?.error || "응답 없음"}`, log); return; }
    await chrome.debugger.sendCommand({ tabId }, "Page.enable").catch(() => undefined);
    await say("working", "'파일 검증하기'를 누르는 중...", log);
    const since = Date.now();
    const clickMark = net.seen.length;
    await regClick(tabId, prep.point);
    log.push("'파일 검증하기' 클릭함");
    for (let i = 0; i < 4; i++) {
      await regSleep(2500);
      const after = await regAsk(tabId, { type: "NOIDB_REG_AFTER_CLICK" }, 3);
      if (after?.fallback) log.push("마우스 클릭이 버튼에 안 닿아 스크립트로 다시 누름");
      (after?.texts || []).forEach(t => { if (!log.includes(`쿠팡 안내창: ${t}`)) log.push(`쿠팡 안내창: ${t}`); });
      if (after?.confirm) { await regClick(tabId, after.confirm.point); log.push(`안내창 '${after.confirm.label}' 누름`); continue; }
      if (!after?.busy && i >= 1) break;
    }
    await regWaitChunks(tabId, { type: "NOIDB_REG_WAIT_IDLE", names: [] }, 60000);
    // 클릭 뒤 쿠팡이 서버로 제출(POST)했는지 본다. 하나도 없으면 클릭이 무시된 것이므로 한 번 더 누른다.
    let sent = net.seen.slice(clickMark).filter(x => x.method !== "GET");
    log.push(`클릭 뒤 쿠팡 제출 요청: ${sent.length ? sent.map(x => `${x.method} ${x.path} ${x.status}`).join(", ") : "없음"}`);
    const errs = (await regAsk(tabId, { type: "NOIDB_REG_ERRORS" }, 3))?.texts || [];
    if (errs.length) log.push(`쿠팡 빨간 안내: ${errs.join(" / ")}`);
    if (!sent.length) {
      const again = await regAsk(tabId, { type: "NOIDB_REG_BUTTON_POINT" }, 3);
      if (again?.ready && again.point) {
        const m2 = net.seen.length;
        await regClick(tabId, again.point);
        log.push("제출 요청이 없어 '파일 검증하기'를 한 번 더 누름");
        await regSleep(6000);
        sent = net.seen.slice(m2).filter(x => x.method !== "GET");
        log.push(`다시 누른 뒤 제출 요청: ${sent.length ? sent.map(x => `${x.method} ${x.path} ${x.status}`).join(", ") : "없음"}`);
      } else log.push(`다시 누를 수 없음: 버튼 ${again?.ready ? "켜짐" : "꺼짐"}`);
    }
    await say("working", "쿠팡 '검증 진행상태' 목록에서 접수됐는지 확인하는 중(최대 40초)...", log);
    const check = await regAsk(tabId, { type: "NOIDB_REG_VERIFY", quoteName: c.quote[0], since }, 3);
    log.push(...(check?.lines || []));
    if (check?.found) await say("done", `검증 접수 확인됨: ${check.row}. 결과는 '검증 진행상태'에서 확인하세요(최종 제출은 직접).`, log);
    else await say("error", "실패: '파일 검증하기'를 눌렀지만 쿠팡 '검증 진행상태' 목록에 이번 견적서가 없습니다. 쿠팡 화면의 빨간 안내 문구를 확인하고 이 상태 문구를 캡처해 보내 주세요.", log);
  } catch (error) {
    await say("error", `자동 등록 중 오류: ${error?.message || error}`);
  } finally {
    stopWatch(); net.stop();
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
