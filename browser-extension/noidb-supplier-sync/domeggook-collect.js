// 1.8.0(2026-12-19) 도매꾹 판매자센터 화면 도우미. 확장 배경이 시키면 사람이 하는 순서 그대로 누른다.
// - NOIDB_DOME_REQUEST_XLS: 발주·발송 화면에서 '엑셀다운로드' → 안내창 '데이터 파일 생성 요청' → 요청 완료 확인 → 닫기
// - NOIDB_DOME_READ_LIST: 엑셀다운로드 관리(주문관리) 표에서 파일 줄(상태·다운받기 주소)을 읽어 돌려줌
(() => {
  "use strict";
  if (window.top !== window) return;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const text = el => (el?.innerText || el?.value || "").replace(/\s+/g, " ").trim();
  async function until(fn, ms, step = 250) {
    for (const t0 = Date.now(); Date.now() - t0 < ms;) { const v = fn(); if (v) return v; await sleep(step); }
    return null;
  }
  const layerDoc = () => { try { return document.querySelector("iframe[name=gLayerIframe]")?.contentDocument || null; } catch { return null; } };

  async function requestXls() {
    const link = await until(() => [...document.querySelectorAll("a")].find(a => text(a) === "엑셀다운로드"), 15000);
    if (!link) return { ok: false, error: "도매꾹 발주·발송 화면에 '엑셀다운로드' 칸이 없습니다(로그인이 풀렸는지 확인해 주세요)." };
    link.click();
    const submit = await until(() => layerDoc()?.getElementById("lXlsReqNoticeBtnSubmit"), 15000);
    if (!submit) return { ok: false, error: "'데이터 파일 생성 요청' 안내창이 열리지 않았습니다." };
    submit.click();
    const done = await until(() => /요청\s*완료/.test(text(layerDoc()?.body)), 20000);
    if (!done) return { ok: false, error: "엑셀 파일 생성 요청이 완료로 확인되지 않았습니다." };
    layerDoc()?.getElementById("lXlsReqNoticeBtnClose")?.click();
    return { ok: true };
  }

  // 발주·발송 화면에 보이는 주문번호만 읽는다(엑셀 요청 없이 변경 여부 확인용).
  async function peekOrders() {
    const ready = await until(() => /발주|발송|주문/.test(document.body?.innerText || "") && document.readyState === "complete", 20000);
    if (!ready) return { ok: false, error: "도매꾹 발주·발송 화면을 읽지 못했습니다." };
    await sleep(1500);
    const bodyText = document.body.innerText || "";
    if (/로그인/.test(bodyText) && !/발송처리/.test(bodyText)) return { ok: false, error: "도매꾹 로그인이 풀려 있습니다." };
    const nos = [...new Set((bodyText.match(/(?<![\d-])[6-9]\d{7}(?![\d-])/g) || []))];
    return { ok: true, orderNos: nos };
  }

  async function readList() {
    // 표는 화면을 연 뒤 따로 채워진다. 파일 줄이나 '없음' 안내가 나타날 때까지 기다린다.
    await until(() => document.querySelectorAll("table tr").length > 6 || document.querySelector("a[href*='scExcelList']"), 15000);
    await sleep(800);
    const rows = [];
    for (const tr of document.querySelectorAll("table tr")) {
      const t = text(tr);
      if (!/주문관리|발주발송|ORDER/.test(t) || !/\d{4}-\d{2}-\d{2}/.test(t)) continue;
      const a = [...tr.querySelectorAll("a")].find(x => /scExcelList/.test(x.getAttribute("href") || ""));
      rows.push({ text: t.slice(0, 200), done: /생성\s*완료/.test(t), href: a ? a.href : "" });
    }
    return { ok: true, rows };
  }


  // ---- 3단계: 송장 엑셀일괄입력 → 발송처리 (2026-12-19, 화면 구조는 실제 실행 결과를 보고 다듬는다) ----
  const visible = el => !!el && (el.offsetParent !== null || el.getClientRects().length > 0);
  const allDocs = () => {
    const docs = [document];
    for (const f of document.querySelectorAll("iframe")) { try { if (f.contentDocument?.body) docs.push(f.contentDocument); } catch { /* 다른 출처 */ } }
    return docs;
  };
  const buttonTexts = doc => [...doc.querySelectorAll("button,a,input[type=button],input[type=submit]")].filter(visible).map(text).filter(Boolean).slice(0, 40);
  function base64ToFile(win, base64, name) {
    const bin = atob(base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new win.File([bytes], name, { type: "application/vnd.ms-excel" });
  }
  async function uploadInvoiceFile({ base64, fileName }) {
    const link = await until(() => [...document.querySelectorAll("a")].find(a => /송장\s*엑셀일괄입력/.test(text(a))), 15000);
    if (!link) return { ok: false, error: "'송장 엑셀일괄입력' 칸을 찾지 못했습니다(로그인이 풀렸는지 확인해 주세요)." };
    link.click();
    let target = null;
    const found = await until(() => {
      for (const doc of allDocs()) { const input = doc.querySelector("input[type=file]"); if (input) { target = { doc, input }; return true; } }
      return false;
    }, 15000);
    if (!found) return { ok: false, error: "송장 파일 올리는 칸이 열리지 않았습니다.", buttons: buttonTexts(document) };
    const win = target.doc.defaultView || window;
    const dt = new win.DataTransfer();
    dt.items.add(base64ToFile(win, base64, fileName || "sellDelivery.xls"));
    target.input.files = dt.files;
    target.input.dispatchEvent(new win.Event("change", { bubbles: true }));
    await sleep(800);
    const submit = [...target.doc.querySelectorAll("button,a,input[type=button],input[type=submit]")].filter(visible).find(el => /등록|업로드|전송|저장|적용/.test(text(el)) && !/취소|닫기/.test(text(el)));
    if (!submit) return { ok: false, error: "송장 파일은 올렸지만 등록 버튼을 찾지 못했습니다.", buttons: buttonTexts(target.doc), pageText: text(target.doc.body).slice(0, 300) };
    submit.click();
    await sleep(4000);
    // 파일의 택배사 이름이 도매꾹 목록과 안 맞아 '직접입력'으로 들어오는 경우가 있어, 줄마다 '한진택배'를 직접 고르고 '송장정보수정처리'로 저장한다.
    let fixed = 0;
    for (const doc of allDocs()) {
      for (const select of doc.querySelectorAll("select")) {
        const option = [...select.options].find(o => text(o) === "한진택배");
        if (!option || select.value === option.value) continue;
        if (!/직접입력/.test(text(select.options[select.selectedIndex] || select))) continue;
        select.value = option.value;
        select.dispatchEvent(new (doc.defaultView || window).Event("change", { bubbles: true }));
        fixed++;
      }
    }
    let saved = "";
    if (fixed) {
      await sleep(800);
      for (const doc of allDocs()) {
        const save = [...doc.querySelectorAll("button,a,input[type=button]")].filter(visible).find(el => /송장정보수정처리/.test(text(el) || el.value || ""));
        if (save) { save.click(); saved = "송장정보수정처리"; break; }
      }
      await sleep(3000);
    }
    const resultText = (`택배사 보정 ${fixed}건 ${saved} | ` + allDocs().map(doc => text(doc.body)).join(" | ")).slice(0, 600);
    return { ok: true, clicked: text(submit), resultText };
  }
  async function shipOrders({ orderNos }) {
    await sleep(1500);
    const picked = [];
    for (const tr of document.querySelectorAll("tr")) {
      const t = text(tr);
      const no = (orderNos || []).find(n => t.includes(n));
      const box = no && tr.querySelector("input[type=checkbox]");
      if (box && visible(box)) { if (!box.checked) box.click(); picked.push(no); }
    }
    if (!picked.length) return { ok: false, error: "발송처리할 주문 줄을 목록에서 찾지 못했습니다.", buttons: buttonTexts(document) };
    const ship = [...document.querySelectorAll("a,button")].find(el => text(el) === "발송처리");
    if (!ship) return { ok: false, error: "'발송처리' 버튼을 찾지 못했습니다.", picked };
    // 화면 확인창(confirm)은 자동으로 '확인'으로 응답하게 한다.
    const guard = document.createElement("script");
    guard.textContent = "window.confirm=function(){return true};window.alert=function(){};";
    document.documentElement.appendChild(guard); guard.remove();
    ship.click();
    await sleep(2500);
    for (const doc of allDocs()) {
      const confirmButton = [...doc.querySelectorAll("button,a,input[type=button]")].filter(visible).find(el => /^(확인|발송|예)$/.test(text(el)) || /발송처리\s*(확인|하기)/.test(text(el)));
      if (confirmButton) { confirmButton.click(); await sleep(2500); break; }
    }
    return { ok: true, picked, resultText: allDocs().map(doc => text(doc.body)).join(" | ").slice(0, 500) };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "NOIDB_DOME_REQUEST_XLS") { requestXls().then(sendResponse, e => sendResponse({ ok: false, error: String(e?.message || e) })); return true; }
    if (message?.type === "NOIDB_DOME_PEEK") { peekOrders().then(sendResponse, e => sendResponse({ ok: false, error: String(e?.message || e) })); return true; }
    if (message?.type === "NOIDB_DOME_READ_LIST") { readList().then(sendResponse, e => sendResponse({ ok: false, error: String(e?.message || e) })); return true; }
    if (message?.type === "NOIDB_DOME_UPLOAD_INVOICE") { uploadInvoiceFile(message).then(sendResponse, e => sendResponse({ ok: false, error: String(e?.message || e) })); return true; }
    if (message?.type === "NOIDB_DOME_SHIP") { shipOrders(message).then(sendResponse, e => sendResponse({ ok: false, error: String(e?.message || e) })); return true; }
    return false;
  });
})();
