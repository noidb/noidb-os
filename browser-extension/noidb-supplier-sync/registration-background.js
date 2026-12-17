"use strict";
// 대량상품등록 자동 등록(1단계): 파일 올리기 → 체크 → '파일 검증하기'까지. 최종 등록 제출은 하지 않는다.
const REG_URL = "https://supplier.coupang.com/qvt/registration";
const REG_ALLOWED_ORIGINS = ["https://noidb-os.vercel.app", "http://localhost:3000"];
const regSleep = ms => new Promise(r => setTimeout(r, ms));

// 1.5.0: 묶음(bundle) 요청은 files가 folder 기준 상대 경로(예: 귀걸이\\견적서_….xlsx, 귀걸이\\wg00123\\x.jpg)다. 분류는 파일 이름(마지막 부분)으로 한다.
const regBase = f => String(f).split("\\").pop();
function regClassify(files) {
  const quote = files.filter(f => /^견적서_.+\.xlsx$/i.test(regBase(f)));
  const label = files.filter(f => /^라벨_.+\.(jpe?g|png)$/i.test(regBase(f)));
  const images = files.filter(f => /\.(jpe?g|png)$/i.test(regBase(f)) && !/^라벨_/.test(regBase(f)));
  return { quote, label, images };
}
// 이름이 수백 개일 때는 처음·가운데·끝 몇 개만 화면에 보이는지 확인한다.
function regSampleNames(list) {
  const names = list.map(regBase);
  if (names.length <= 12) return names;
  const pick = [0, 1, 2, Math.floor(names.length / 2), names.length - 3, names.length - 2, names.length - 1];
  return [...new Set(pick.map(i => names[i]))];
}
function regValidate(m) {
  if (!m || typeof m.requestId !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(m.requestId)) return "요청 번호가 올바르지 않습니다.";
  if (typeof m.folder !== "string" || !/^[A-Za-z]:\\/.test(m.folder) || m.folder.includes("..")) return "상품 폴더 경로가 올바르지 않습니다.";
  const bundle = m.bundle === true;
  if (!Array.isArray(m.files) || m.files.length < 3 || m.files.length > (bundle ? 5000 : 300)) return "파일 목록이 올바르지 않습니다.";
  if (m.files.some(f => typeof f !== "string" || f.length > 300 || /[\/:]|\.\./.test(f) || (!bundle && f.includes("\\")) || f.split("\\").length > 3)) return "파일 이름이 올바르지 않습니다.";
  const c = regClassify(m.files);
  if (c.quote.length !== 1) return `견적서 엑셀이 정확히 1개여야 합니다(현재 ${c.quote.length}개).`;
  if (bundle ? c.label.length < 1 : c.label.length !== 1) return `라벨 파일이 ${bundle ? "1개 이상" : "정확히 1개"}여야 합니다(현재 ${c.label.length}개).`;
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
// 1.4.18: 화면이 답하지 않은 이유(창이 닫힘·새로고침됨·화면 스크립트 오류)를 기록에 남긴다.
let regLastAskError = "";
async function regAsk(tabId, message, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await chrome.tabs.sendMessage(tabId, message); if (r) return r; regLastAskError = "빈 답"; } catch (e) { regLastAskError = String(e?.message || e).slice(0, 80); }
    await regSleep(500);
  }
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  regLastAskError = `${regLastAskError}${tab ? `, 창 주소 ${String(tab.url || "").replace("https://supplier.coupang.com", "").slice(0, 40)}${tab.status === "loading" ? " 새로고침 중" : ""}` : ", 쿠팡 창 닫힘"}`;
  return null;
}
const regNoAnswer = () => `응답 없음: ${regLastAskError}`;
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
  // inputIndex -1 = 확장 전용 임시 칸(#noidb-scratch-file)
  const nodeId = inputIndex === -1 ? (await chrome.debugger.sendCommand(target, "DOM.querySelector", { nodeId: doc.root.nodeId, selector: "#noidb-scratch-file" })).nodeId : found.nodeIds[inputIndex];
  if (!nodeId) throw new Error("업로드 칸을 찾지 못했습니다.");
  await chrome.debugger.sendCommand(target, "DOM.setFileInputFiles", { nodeId, files: paths });
}
// 쿠팡 탭을 앞으로 가져오고 그 창에 초점을 준다(뒤에 있는 탭·창이면 쿠팡이 끌어놓기·분석을 제대로 처리하지 않았음).
async function regFocus(tabId) {
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  if (tab?.windowId != null) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined); // 창 크기(state)는 건드리지 않는다(1.4.8에서 최대화 창이 작아지던 원인)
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
// 1.4.12 (2026-12-09 사용자 결정): 쿠팡은 확장이 놓은 첫 견적서와 확장이 누른 '파일 검증하기'를 받아들이지 않았다.
// 그래서 견적서 끌어놓기와 '파일 검증하기'(검증이 끝나면 실제 등록까지 진행됨)는 사용자가 직접 하고,
// 확장은 그 사이의 이미지·라벨 업로드와 해당없음·예·동의 체크를 모두 채운다.
let regActive = 0; // 진행 중인 자동 입력 수(자동 새로고침이 작업 중에 끼어들지 않게)
async function regRun(request, requesterTabId) {
  regActive += 1;
  try { await regRunInner(request, requesterTabId); } finally { regActive -= 1; }
}
async function regRunInner(request, requesterTabId) {
  const { requestId } = request;
  const log = [];
  const say = (status, message, lines = log) => regStatus(requesterTabId, requestId, status, message, lines);
  const c = regClassify(request.files);
  const folder = request.folder.replace(/[\\/]+$/, "");
  const join = name => `${folder}\\${name}`;
  const bundle = request.bundle === true;
  let tabId = null, attached = false;
  const guide = text => regAsk(tabId, { type: "NOIDB_REG_GUIDE", text }, 3);
  try {
    await say("working", "쿠팡 대량등록 화면을 새 창으로 여는 중...");
    tabId = await regOpenTab();
    await regWaitTab(tabId);
    const map = await regWaitReady(tabId, say);
    if (!map.ok) { await say("error", map.lines ? `업로드 칸을 찾지 못해 멈췄습니다: ${map.error}` : map.error, map.lines); return; }
    // 1) 견적서: 먼저 자동으로 넣어 보고, 안 되면 사용자가 직접 01 칸에 끌어다 놓는다. 공문 항목이 생기면 자동으로 이어 간다(최대 10분).
    let already = (await regAsk(tabId, { type: "NOIDB_REG_QUOTE_ITEMS", limitMs: 1 }, 3))?.shown;
    await chrome.debugger.attach({ tabId }, "1.3");
    attached = true;
    await chrome.debugger.sendCommand({ tabId }, "DOM.enable");
    if (already) log.push("견적서가 이미 올라가 있어 바로 이어서 진행");
    else {
      // 1.4.14: 견적서도 메모리 복사본으로 먼저 자동으로 넣어 본다. 10초 안에 공문 항목이 안 생기면 끌어놓기로 한 번 더,
      // 그래도 안 되면 칸을 비우고 사용자에게 직접 놓아 달라고 한다.
      await say("working", "견적서 자동으로 넣는 중...");
      await guide("자동 입력 중입니다. 끝날 때까지 화면을 건드리지 말아 주세요.");
      const qIndex = map.indexes.quote;
      if ((await regAsk(tabId, { type: "NOIDB_REG_SCRATCH" }, 3))?.ok) {
        await regSetFiles(tabId, -1, [join(c.quote[0])]);
        const qc = await regAsk(tabId, { type: "NOIDB_REG_COPY_FILES", index: qIndex }, 3);
        log.push(`견적서 자동: ${qc?.ok ? `메모리 복사본으로 넣음(${qc.kb}KB)` : `복사 실패(${qc?.error || "응답 없음"})`}`);
        // 파일을 PC에서 못 찾음 = 사이트에 저장된 상품DB 폴더 경로가 실제와 다름. 이 경로로는 이미지·라벨도 실패하므로 여기서 멈춘다.
        if (/could not be found|NotFound/i.test(qc?.error || "")) {
          await guide("");
          await say("error", `PC에서 '${folder}' 폴더의 파일을 찾지 못했습니다. 사이트의 상품DB 폴더 경로가 실제와 다릅니다. 쿠팡 창을 닫고, 사이트에서 '폴더 경로 복사'를 눌러 G:\내 드라이브\전체제품사진\상품등록자동저장 를 입력한 뒤 다시 눌러 주세요.`);
          return;
        }
        if (qc?.ok) {
          already = (await regAsk(tabId, { type: "NOIDB_REG_QUOTE_ITEMS", limitMs: 10000 }, 3))?.shown;
          if (!already) {
            const dq = await regAsk(tabId, { type: "NOIDB_REG_DROP_COPY", index: qIndex }, 3);
            log.push(`견적서 자동: 공문 항목 없음 → 끌어놓기로 다시 넣음(${dq?.ok ? "됨" : dq?.error || regNoAnswer()})`);
            already = (await regAsk(tabId, { type: "NOIDB_REG_QUOTE_ITEMS", limitMs: 10000 }, 3))?.shown;
          }
          // 1.4.17: 그래도 안 되면 칸을 비우고(⊗) 2초 쉰 뒤 같은 복사본을 다시 넣는다. 최대 2번, 매번 20초 기다림.
          for (let round = 1; !already && round <= 2; round++) {
            const cl = await regAsk(tabId, { type: "NOIDB_REG_CLEAR_QUOTE_SLOT", index: qIndex, name: regBase(c.quote[0]) }, 3);
            await regSleep(2000);
            await regFocus(tabId);
            const fresh = await regAsk(tabId, { type: "NOIDB_REG_MAP" }, 3);
            const idx = fresh?.ok ? fresh.indexes.quote : qIndex;
            const pc = await regAsk(tabId, { type: "NOIDB_REG_PUT_COPY", index: idx }, 3);
            log.push(`견적서 자동 ${round + 1}차: 칸 비움(${cl?.how || regNoAnswer()}) → 다시 넣음(${pc?.ok ? "됨" : pc?.error || regNoAnswer()})`);
            already = (await regAsk(tabId, { type: "NOIDB_REG_QUOTE_ITEMS", limitMs: 20000 }, 3))?.shown;
          }
          if (already) log.push("견적서 자동 성공(카테고리별 공문·서류 항목 생김)");
          else {
            const cl = await regAsk(tabId, { type: "NOIDB_REG_CLEAR_QUOTE_SLOT", index: qIndex, name: regBase(c.quote[0]) }, 3);
            log.push(`견적서 자동 실패 → 칸 비우기: ${cl?.how || regNoAnswer()}`);
            await regSleep(1000);
          }
        }
      }
    }
    if (!already) {
      const ask = `쿠팡 새 창의 01 견적서 칸에 '${regBase(c.quote[0])}' 파일을 직접 끌어다 놓아 주세요. 파일 위치: ${folder}${bundle ? "\\" + c.quote[0].split("\\").slice(0, -1).join("\\") : ""}`;
      await regFocus(tabId);
      await guide(`① ${ask}\n올리면 나머지(이미지·라벨·체크)는 자동으로 채웁니다.`);
      const shown = (await regWaitChunks(tabId, { type: "NOIDB_REG_QUOTE_ITEMS" }, 600000, sec => say("working", `${ask} (기다린 시간 ${sec}초 / 최대 10분)`)))?.shown;
      if (!shown) { await guide(""); await say("error", "10분 안에 견적서가 올라오지 않아 멈췄습니다. 견적서를 올린 뒤 '쿠팡에 자동 입력'을 다시 눌러 주세요(올린 견적서는 그대로 두고 이어서 합니다)."); return; }
      log.push("견적서 올림 확인(카테고리별 공문·서류 항목 생김)");
    }
    await guide("자동 입력 중입니다. 끝날 때까지 화면을 건드리지 말아 주세요.");
    // 2) 이미지·라벨
    for (const [key, name, list] of [["image", "상품 이미지", c.images], ["label", "라벨", bundle ? c.label : [c.label[0]]]]) {
      await say("working", `${name} ${list.length}개 올리는 중...`);
      const fresh = await regAsk(tabId, { type: "NOIDB_REG_MAP" }, 3);
      const index = fresh?.ok ? fresh.indexes[key] : map.indexes[key];
      // 1.4.13: 파일 경로를 쿠팡 칸에 바로 넣으면, 나중에 '파일 검증하기' 제출 때 크롬이 그 파일을 못 읽어(ERR_FILE_NOT_FOUND) 쿠팡 화면이 잠겼다.
      // 그래서 확장 전용 임시 칸에 넣고 → 화면에서 파일 내용을 메모리로 복사해 → 그 복사본을 쿠팡 칸에 넣는다(사용자가 직접 고른 것과 같은 상태).
      const scratch = await regAsk(tabId, { type: "NOIDB_REG_SCRATCH" }, 3);
      if (!scratch?.ok) throw new Error("임시 업로드 칸을 만들지 못했습니다.");
      await regSetFiles(tabId, -1, list.map(join));
      const copied = await regAsk(tabId, { type: "NOIDB_REG_COPY_FILES", index }, 3);
      if (copied?.ok && list.length > 1 && copied.multiple === false) { await guide(""); await say("error", `쿠팡 '${name}' 칸은 한 번에 1개만 받는 칸으로 보입니다(${list.length}개를 넣었더니 ${copied.accepted}개만 들어감). 이 상태 문구를 알려 주세요.`, [...log, `${name}: 칸 multiple=false`]); return; }
      log.push(`${name}: ${copied?.ok ? `메모리 복사본 ${copied.count}개(${copied.kb}KB)로 넣음${copied.how ? `, ${copied.how}` : ""}` : `복사 실패(${copied?.error || "응답 없음"})`}`);
      if (!copied?.ok) { await guide(""); await say("error", `${name}를 자동으로 넣지 못했습니다. 쿠팡 창에서 ${name}를 직접 올린 뒤 '쿠팡에 자동 입력'을 다시 눌러 주세요.`); return; }
      await regSleep(1500);
      let idle = await regWaitChunks(tabId, { type: "NOIDB_REG_WAIT_IDLE", names: regSampleNames(list), strict: !bundle }, bundle ? 60000 : 15000);
      if (!idle?.ok) {
        // 칸에 넣는 방식이 안 먹으면 같은 복사본을 끌어놓기로 한 번 더 넣는다.
        const dropped = await regAsk(tabId, { type: "NOIDB_REG_DROP_COPY", index }, 3);
        log.push(`${name}: 화면에 안 보여 끌어놓기로 다시 넣음(${dropped?.ok ? "됨" : dropped?.error || "응답 없음"})`);
        idle = await regWaitChunks(tabId, { type: "NOIDB_REG_WAIT_IDLE", names: regSampleNames(list), strict: !bundle }, bundle ? 240000 : 105000, sec => say("working", `${name} 쿠팡 처리 기다리는 중... ${sec}초`));
      }
      if (!idle?.ok) {
        log.push(`${name}: 2분 기다려도 처리 안 끝남${idle?.missing?.length ? ` / 화면에 안 보이는 파일: ${idle.missing.slice(0, 5).join(", ")}` : ""}`);
        await guide("");
        await say("error", `${name}가 쿠팡 화면에 올라가지 않아 멈췄습니다. 쿠팡 창에서 ${name}를 직접 올린 뒤 '쿠팡에 자동 입력'을 다시 눌러 주세요.`);
        return;
      }
      log.push(`${name} ${list.length}개 완료(${idle.waitedSec}초)`);
    }
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
    attached = false;
    // 3) 체크·선택: 쿠팡 화면이 혼자 진행하고, 확장은 2초마다 진행 상황만 묻는다(한 번에 오래 기다리면 크롬이 연결을 끊어 '응답 없음'이 났음).
    await say("working", "해당없음·예·동의 체크 중...");
    const started = await regAsk(tabId, { type: "NOIDB_REG_PREPARE_START" }, 3);
    if (!started?.started) { await say("error", "쿠팡 화면이 체크 시작에 응답하지 않았습니다. 쿠팡 창이 열려 있는지 확인하고 다시 눌러 주세요."); return; }
    let prep = null, misses = 0;
    for (const t0 = Date.now(); Date.now() - t0 < 360000;) {
      await regSleep(2000);
      const st = await regAsk(tabId, { type: "NOIDB_REG_PREPARE_STATUS" }, 1);
      if (!st) { if (++misses >= 10) break; continue; }
      misses = 0;
      if (st.done) { prep = st.result; break; }
      await say("working", `체크 중... ${st.lines?.length ? st.lines[st.lines.length - 1] : ""}`);
    }
    log.push(...(prep?.lines || []));
    if (!prep?.ok) await guide(prep?.needsUser ? prep.error : "").catch(() => undefined);
    if (!prep) { await say("error", "체크 단계에서 쿠팡 화면의 답이 끊겼습니다(쿠팡 창이 새로고침됐거나 닫혔을 수 있음). 쿠팡 창 상태를 확인하고 다시 눌러 주세요."); return; }
    if (prep.needsUser) { await say("done", `거의 끝났습니다. ${prep.error}(확장은 이 항목을 임의로 고르지 않습니다).`); return; }
    if (!prep.ok) { await say("error", `검증 전에 멈췄습니다: ${prep.error}`); return; }
    // 4) '파일 검증하기'를 확장이 진짜 마우스 클릭으로 누른다(사용자 결정 2026-12-09: 검증이 끝나면 실제 등록까지 진행됨). 안내창은 '검증' 확인만 승인한다.
    await regFocus(tabId);
    await chrome.debugger.attach({ tabId }, "1.3");
    attached = true;
    await chrome.debugger.sendCommand({ tabId }, "Page.enable").catch(() => undefined);
    const stopWatch = regDialogWatcher(tabId, log);
    const since = Date.now();
    await say("working", "'파일 검증하기'를 누르는 중...");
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
    stopWatch();
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
    attached = false;
    await guide("");
    await say("working", "쿠팡 '검증 진행상태' 목록에서 접수됐는지 확인하는 중(최대 40초)...");
    const check = await regAsk(tabId, { type: "NOIDB_REG_VERIFY", quoteName: regBase(c.quote[0]), since }, 3);
    log.push(...(check?.lines || []));
    const submitted = check?.found
      ? `검증 접수 확인됨: ${check.row}. 검증이 끝나면 자동으로 등록됩니다. 결과는 쿠팡 '검증 진행상태'에서 확인하세요.`
      : "'파일 검증하기'를 눌렀습니다. 쿠팡 '검증 진행상태' 목록에서 이번 견적서를 자동으로 찾지는 못했으니(실제로는 접수됐을 수 있음) 쿠팡 화면의 '검증 진행상태'에서 한 번 확인해 주세요. 검증 버튼 누름 완료.";
    // 1.5.2: 이어서 쿠팡 WIMS(상품 등록 상태 확인) 화면을 열어 'WIMS 전체를 NOID-B로 전송'까지 자동으로 한다(공용 함수 wimsSendAll).
    const w = await wimsSendAll({ tabId, settleMs: 20000, say: text => say("working", `${submitted} 이어서 WIMS 전송: ${text}`) });
    await say("done", `${submitted} ${w.ok ? `WIMS ${w.count}건을 NOID-B로 전송했습니다(5번 등록 진행상황에 반영).` : `WIMS 전송은 못 했습니다(${w.error}). 나중에 5번에서 'WIMS 전체를 NOID-B로 전송'을 눌러 주세요.`}`);
  } catch (error) {
    if (tabId != null) await guide("").catch(() => undefined);
    await say("error", `자동 입력 중 오류: ${error?.message || error}`);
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

// 1.5.2 공용 함수: 쿠팡 'WIMS(상품 등록 상태 확인)' 화면을 열고 'WIMS 전체를 NOID-B로 전송'을 자동으로 실행한다.
// 묶음/단일 자동 입력의 마무리와 일일 업데이트 자동화(WIMS 상태 확인)가 같이 쓴다.
// tabId: 쿠팡 탭(없으면 새 탭), settleMs: 화면 연 뒤 쿠팡이 목록을 채울 때까지 기다리는 시간, say(text): 진행 문구.
// 반환: { ok, count?, error? }
const WIMS_URL = "https://supplier.coupang.com/qvt/wims";
const WIMS_NOIDB_URL = "https://noidb-os.vercel.app/?source=wims-extension#product-registration-status";
async function wimsSendAll({ tabId = null, settleMs = 20000, say = async () => undefined } = {}) {
  try {
    if (tabId == null || !(await chrome.tabs.get(tabId).catch(() => null))) tabId = (await chrome.tabs.create({ url: WIMS_URL, active: true })).id;
    else await chrome.tabs.update(tabId, { url: WIMS_URL, active: true });
    await regWaitTab(tabId);
    await say(`쿠팡 WIMS 화면에서 목록이 채워지기를 기다리는 중... (${Math.round(settleMs / 1000)}초)`);
    await regSleep(settleMs);
    // 목록(표)이 읽힐 때까지: 시작 요청이 받아들여질 때까지 재시도(화면 스크립트가 늦게 뜰 수 있음)
    const transferId = `wims_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const url = new URL(WIMS_NOIDB_URL); url.searchParams.set("transferId", transferId);
    let started = null;
    for (let i = 0; i < 20 && !started?.started; i++) {
      started = await chrome.tabs.sendMessage(tabId, { type: "NOIDB_WIMS_AUTORUN_START", transferId }).catch(() => null);
      if (!started?.started) await regSleep(1500);
    }
    if (!started?.started) return { ok: false, error: "쿠팡 WIMS 화면이 전송 시작에 응답하지 않았습니다(로그인이 풀렸거나 화면이 아직 안 열림)." };
    // NOID-B 탭은 백그라운드에서 연다. 쿠팡 탭은 앞에 둔다(수집이 끝날 때까지 쿠팡 창이 보이는 편이 안정적).
    await chrome.tabs.create({ url: url.toString(), active: false });
    for (const t0 = Date.now(); Date.now() - t0 < 30 * 60 * 1000;) {
      await regSleep(2500);
      const st = await chrome.tabs.sendMessage(tabId, { type: "NOIDB_WIMS_AUTORUN_STATUS" }).catch(() => null);
      if (!st) continue;
      if (st.done) return st.result || { ok: false, error: "결과를 읽지 못했습니다." };
      await say(`WIMS 수집 중... ${st.text || ""}`);
    }
    return { ok: false, error: "30분 안에 WIMS 수집이 끝나지 않았습니다." };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}
globalThis.wimsSendAll = wimsSendAll;
